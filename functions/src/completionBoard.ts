// 完成度看板 V2：每班一份底，打開時只補讀有變動的學生。沒有排程；所有寫入都走同一個版本交易。
import { HttpsError } from 'firebase-functions/v2/https';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { onCall } from './callable';
import { completionCourse } from './features';
import { accountChangesReader, statsRoster, progressRows, rosterCacheRef, statsHash } from './statsRoster';
import { isTestClass } from '../../shared/answerIntegrity';
import { chapterCompletion, emptyProgress, orderedChapters, type Course, type Progress } from '../../shared/model';
import { completionBoardCourse } from '../../shared/completionBoard';
import {
  BOARD_SCHEMA,
  boardChapters,
  boardCodes,
  boardConditions,
  boardSummary,
  duplicateAccounts,
  packBoard,
  type BoardPayload,
  type BoardRow,
  type BoardStates,
} from '../../shared/completionBase';

/** 讀取界線之外再往前重疊，吸收伺服器時間與實際提交的落差。 */
export const BOARD_OVERLAP_MS = 2 * 60000;
export const BOARD_FULL_MS = 7 * 86400000;
const WARN_BYTES = 512 * 1024;
const MAX_CHANGES = 5000;
const MAX_ATTEMPTS = 3;
/** 確認帳號對應時往前多看的時間，吸收伺服器時間落差。 */
const ACCOUNT_CHECK_MS = 10000;
/** 純讀查詢（AI 工具）沿用原本的名冊上限；要存快取的看板用較小的預設值。 */
const READ_ONLY_ROSTER = 5000;
const sameRows = (a: BoardRow[], b: BoardRow[]) =>
  a.length === b.length && a.every((r, i) => r.k === b[i].k && r.u === b[i].u && r.s === b[i].s);
/** 前端呼叫 70 秒逾時；單班最多等 45 秒，不拖累其他班。 */
const DEADLINE_MS = 45000;
/** 已送出的存回交易無法收回，另外多等這段時間確認結果，不直接當成失敗。 */
const COMMIT_GRACE_MS = 10000;
/**
 * 存回結果不明：我方等待逾時，或 gRPC 的 CANCELLED(1)、DEADLINE_EXCEEDED(4)、INTERNAL(13，串流中斷)、UNAVAILABLE(14)。
 * 只有這些才需要讀底確認；權限不足等明確的拒絕一律照原樣拋出。
 */
const UNCERTAIN_COMMIT = new Set<unknown>([1, 4, 13, 14]);
const uncertainCommit = (e: unknown) =>
  (e as Error)?.message === 'deadline' || UNCERTAIN_COMMIT.has((e as { code?: unknown })?.code);
/** 讀底與名冊的上限；留時間給其他班完成計算與存回。 */
const PREPARE_MS = 25000;

export interface BoardBase extends BoardStates {
  schema: number;
  classId: string;
  fingerprint: string;
  rosterKey: string;
  /** 讀取界線：這個時間以前成功寫入的進度都已納入。 */
  watermark: Timestamp;
  computedAt: number;
  lastFullAt: number;
  revision: number;
}
export interface BoardResult {
  classId: string;
  /** ok 最新；stale 沿用上次結果；unavailable 沒有可用的結果。 */
  status: 'ok' | 'stale' | 'unavailable';
  mode?: 'full' | 'incremental';
  saved: boolean;
  updatedAt: number;
  base?: BoardStates;
  /** 有應完成項目的必做單元。 */
  eligible?: string[];
  rosterCount?: number;
  /** 存回時發現別人已先更新，需要重做。 */
  conflict?: boolean;
  error?: unknown;
  /** 這次採用的信箱與帳號對應，供回傳前確認沒有變動。 */
  accounts?: Record<string, string>;
}
/** 一次請求的全部班級。 */
export interface BoardRun {
  results: BoardResult[];
  /** 各班結果共同採用的課程。 */
  published: Course;
  /** false：重試後課程或名冊仍在變動，各班結果可能不是同一版，不可當成完整總計。 */
  consistent: boolean;
}
type Options = {
  write: boolean;
  rebuild?: boolean;
  /** 發出請求的教師；計算完成後會再確認一次權限。 */
  uid: string;
};
type RosterQuery = (courseId: string, c: any) => any;

export const boardRef = (db: Firestore, cid: string, cl: string) =>
  db.doc(`courses/${cid}/completionBoard/${encodeURIComponent(cl)}`);
const fingerprintOf = (published: Course, cl: string) => statsHash(boardConditions(published, cl));
/** 課程文件上的名冊版本；舊版名冊沒有逐課紀錄，另看同步時間。 */
const rosterVersionOf = (c: any, syncedAt: number) =>
  JSON.stringify([
    c.rosterVersion || 1,
    c.rosterUpdatedAt || 0,
    c.rosterVersion === 2 ? 0 : syncedAt,
  ]);
const syncedAtOf = (snap: { data(): any }) => Number(snap.data()?.lastRosterSyncedAt) || 0;

async function within<T>(work: Promise<T>, until: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('deadline')), Math.max(0, until - Date.now()));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 影響回應的全部課程內容與名冊版本；計算前後相同，各班才算同一版。 */
export const versionOf = (c: any, syncedAt: number) =>
  statsHash([completionCourse(c), rosterVersionOf(c, syncedAt)]);

/**
 * 計算指定班級並確認整份回應採用同一版課程與名冊。
 * 途中發布、轉班會全部重算，存回衝突只重算該班；最後重新確認教師權限，途中被移除就不回傳任何資料。
 */
export async function computeBoards(
  db: Firestore,
  rosterQuery: RosterQuery,
  cid: string,
  c: any,
  pick: (published: Course) => string[],
  options: Options,
  until = Date.now() + DEADLINE_MS,
): Promise<BoardRun> {
  const done = new Map<string, BoardResult>(),
    readSync = (course: any) =>
      course.rosterVersion === 2 ? undefined : db.doc('sync/status').get();
  /** 帳號在各班讀名冊之間換班級信箱時，各班可能採用不同時間的對應；找出需要重做的班。 */
  const movedAccounts = async (since: Timestamp) => {
    const from = Timestamp.fromMillis(since.toMillis() - ACCOUNT_CHECK_MS),
      snap = await db.collection('profiles').where('accountChangedAt', '>=', from).limit(MAX_CHANGES + 1).get(),
      latest = new Map(snap.docs.map((d) => [d.id, String(d.data().email || '')])),
      owner = new Map([...latest].map(([uid, email]) => [email, uid])),
      seen = new Map<string, string>(),
      out = new Set<string>();
    for (const [cl, r] of done)
      for (const [email, uid] of Object.entries(r.accounts || {})) {
        if ((owner.has(email) && !uid) || (uid && latest.has(uid) && latest.get(uid) !== email)) out.add(cl);
        const other = uid && seen.get(uid);
        if (other && other !== cl) out.add(cl).add(other);
        if (uid) seen.set(uid, cl);
      }
    return { classes: [...out], unknown: snap.size > MAX_CHANGES };
  };
  let course = c,
    sync = readSync(c),
    targets = pick(completionCourse(c));
  sync?.catch(() => undefined);
  let since = Timestamp.now();
  for (let attempt = 1; ; attempt++) {
    for (const r of await computeRound(db, rosterQuery, cid, course, targets, options, until, sync))
      done.set(r.classId, r);
    const fresh = (await db.doc(`courses/${cid}`).get()).data();
    if (!fresh?.published || !fresh.teacherIds?.includes(options.uid))
      throw new HttpsError('permission-denied', '未獲授權管理此課程');
    const moved = await movedAccounts(since);
    const freshSync = readSync(fresh);
    freshSync?.catch(() => undefined);
    const syncedAt = async (x: typeof sync) => (x ? syncedAtOf(await x) : 0),
      changed = versionOf(fresh, await syncedAt(freshSync)) !== versionOf(course, await syncedAt(sync)),
      all = pick(completionCourse(fresh)),
      conflicts = all.filter((cl) => done.get(cl)?.conflict || moved.classes.includes(cl));
    if ((!changed && !conflicts.length) || attempt >= MAX_ATTEMPTS || Date.now() >= until) {
      // 顯示範圍一律用計算時的課程；沒有算到的班級不列。
      const published = completionCourse(course);
      return {
        results: pick(published).flatMap((cl) => done.get(cl) || []),
        published,
        consistent: !changed && !moved.unknown && !moved.classes.length,
      };
    }
    if (changed) {
      done.clear();
      since = Timestamp.now();
    }
    targets = changed ? all : conflicts;
    course = fresh;
    sync = freshSync;
  }
}

/**
 * 各班分開計算一輪；一班失敗不影響其他班。write 為 false 時完全不寫入（供純讀的 AI 工具查詢）。
 * 正確性依序靠：先讀底並以該次讀取時間當新界線 → 再讀名冊 → 再查變動 → 交易確認版本與條件才存。
 */
async function computeRound(
  db: Firestore,
  rosterQuery: RosterQuery,
  cid: string,
  c: any,
  classIds: string[],
  options: Options,
  until: number,
  syncStatus: Promise<{ data(): any }> | undefined,
): Promise<BoardResult[]> {
  const published = completionCourse(c),
    accountChanges = accountChangesReader(db),
    prepareUntil = Math.min(until, Date.now() + PREPARE_MS);
  const known = new Map<string, BoardBase | undefined>();

  const prepare = async (cl: string) => {
    const started = Date.now(),
      snap = await boardRef(db, cid, cl).get(),
      raw = snap.data() as BoardBase | undefined,
      base = raw?.schema === BOARD_SCHEMA ? raw : undefined,
      fingerprint = fingerprintOf(published, cl);
    if (base?.fingerprint === fingerprint) known.set(cl, base);
    const roster = await statsRoster(
      db, rosterQuery, cid, c, cl, options.rebuild === true, options.write,
      { syncStatus, accountChanges, until: prepareUntil, limit: options.write ? undefined : READ_ONLY_ROSTER },
    );
    const full =
      options.rebuild === true ||
      !base ||
      base.fingerprint !== fingerprint ||
      base.rosterKey !== roster.rosterKey ||
      started - base.lastFullAt > BOARD_FULL_MS;
    return {
      cl, base, full, fingerprint, roster,
      revision: raw?.revision || 0,
      readAt: snap.readTime || Timestamp.fromMillis(started),
    };
  };
  type Prepared = Awaited<ReturnType<typeof prepare>>;

  const noChanges = () => ({ found: new Map<string, { at: number; progress: Progress }>(), at: undefined as number | undefined });
  /** 全課程只查一次：下界取各班界線中最早的；多讀到的資料比底新，重複套用不影響結果。 */
  const changesFor = async (list: Prepared[]) => {
    const { found: out } = noChanges();
    if (!list.length) return noChanges();
    const from = Math.min(...list.map((x) => x.base!.watermark.toMillis())) - BOARD_OVERLAP_MS;
    const snap = await db
      .collection(`courses/${cid}/progress`)
      .where('completionUpdatedAt', '>=', Timestamp.fromMillis(from))
      .select('units', 'activities', 'completionUpdatedAt')
      .limit(MAX_CHANGES + 1)
      .get();
    if (snap.size > MAX_CHANGES) throw new HttpsError('resource-exhausted', '進度變動超過上限');
    for (const d of snap.docs)
      out.set(d.id, {
        at: d.data().completionUpdatedAt.toMillis(),
        progress: d.data() as Progress,
      });
    return { found: out, at: snap.readTime.toMillis() as number | undefined };
  };

  const commit = (x: Prepared, next: Omit<BoardBase, 'revision'>) =>
    db.runTransaction(async (tx) => {
      const [course, stored, roster, sync] = await Promise.all([
        tx.get(db.doc(`courses/${cid}`)),
        tx.get(boardRef(db, cid, x.cl)),
        tx.get(rosterCacheRef(db, cid, x.cl)),
        syncStatus ? tx.get(db.doc('sync/status')) : undefined,
      ]);
      // 已經逾時並回報失敗的計算，不得再存回或推進界線。
      if (Date.now() >= until) throw Error('deadline');
      const now = course.data();
      // 途中被移除的教師不得存回。
      if (!now?.teacherIds?.includes(options.uid)) throw new HttpsError('permission-denied', '未獲授權管理此課程');
      const synced = sync ? syncedAtOf(sync) : 0,
        before = syncStatus ? syncedAtOf(await syncStatus) : 0;
      if (
        !now?.published?.classIds?.includes(x.cl) ||
        fingerprintOf(completionCourse(now), x.cl) !== x.fingerprint ||
        rosterVersionOf(now, synced) !== rosterVersionOf(c, before) ||
        (Number(roster.data()?.revision) || 0) !== x.roster.revision ||
        (stored.data()?.revision || 0) !== x.revision
      )
        return false;
      tx.set(boardRef(db, cid, x.cl), { ...next, revision: x.revision + 1 });
      return true;
    });

  type Computed = { result: BoardResult; next?: Omit<BoardBase, 'revision'> };
  const compute = async (x: Prepared, changes: Promise<Awaited<ReturnType<typeof changesFor>>>): Promise<Computed> => {
    const course = completionBoardCourse(published, x.cl),
      chapters = x.full ? boardChapters(published, x.cl) : x.base!.chapters,
      { found: changed, at: changedAt } = x.full ? noChanges() : await changes,
      old = new Map((x.full ? [] : x.base!.rows).map((r) => [r.k, r]));
    // 整班重算、首次登入或帳號對應改變的學生都直接讀進度，不依賴 completionUpdatedAt。
    const missing = new Map(
        x.roster.rows
          .filter((s) => s.uid && old.get(s.studentId)?.u !== s.uid && !changed.has(s.uid))
          .map((s) => [s.uid, s] as const),
      ),
      dataTime = { at: Infinity },
      read = await progressRows(db, cid, [...missing.values()], dataTime);
    const rows = x.roster.rows
      .map((s): BoardRow => {
        const before = old.get(s.studentId),
          progress = s.uid ? changed.get(s.uid)?.progress || read.get(s.uid) : emptyProgress();
        return before && before.u === s.uid && (!s.uid || !progress)
          ? { k: before.k, u: before.u, s: before.s }
          : { k: s.studentId, u: s.uid, s: boardCodes(course, chapters, progress) };
      })
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.u < b.u ? -1 : a.u > b.u ? 1 : 0));
    // 資料時間是實際查到進度的時間；較早查到的結果即使較晚回來，也不會看起來比較新。
    const now = changedAt ?? (Number.isFinite(dataTime.at) ? dataTime.at : x.readAt.toMillis());
    // 狀態沒變但又查到同一批進度時，推進界線才不會每次重讀；仍在重疊時間內就先不寫。
    const from = (x.base?.watermark.toMillis() || 0) - BOARD_OVERLAP_MS,
      to = x.readAt.toMillis() - BOARD_OVERLAP_MS;
    const advance = [...changed.values()].some(({ at }) => at >= from && at < to);
    const result: BoardResult = {
      classId: x.cl,
      status: 'ok',
      mode: x.full ? 'full' : 'incremental',
      saved: false,
      updatedAt: now,
      base: { chapters, rows },
      eligible: chapters.filter((name) => chapterCompletion(course, name, emptyProgress()).eligible),
      rosterCount: x.roster.rosterCount,
      accounts: x.roster.emailToUid,
    };
    if (!options.write || (!x.full && !advance && sameRows(rows, x.base!.rows))) {
      // 不寫入也要確認用的底還是最新：期間有人存回就重做，不回傳較舊的數字。
      const latest = Number((await boardRef(db, cid, x.cl).get()).data()?.revision) || 0;
      return { result: latest === x.revision ? result : conflicted(x.cl) };
    }
    const next = {
      schema: BOARD_SCHEMA,
      classId: x.cl,
      fingerprint: x.fingerprint,
      rosterKey: x.roster.rosterKey,
      watermark: x.readAt,
      computedAt: now,
      lastFullAt: x.full ? now : x.base!.lastFullAt,
      chapters,
      rows,
    };
    const bytes = Buffer.byteLength(JSON.stringify(next));
    if (bytes > WARN_BYTES) console.warn('completionBoard size', cid, x.cl, bytes);
    return { result, next };
  };
  /** 計算逾時就不會開始存回；已送出的存回多等一段時間，逾時或連線中斷才讀底確認是否存成。 */
  const finish = async (x: Prepared, changes: ReturnType<typeof changesFor>): Promise<BoardResult> => {
    const { result, next } = await within(compute(x, changes), until);
    if (!next) return result;
    if (Date.now() >= until) throw Error('deadline');
    let saved: boolean;
    try {
      saved = await within(commit(x, next), until + COMMIT_GRACE_MS);
    } catch (e) {
      if (!uncertainCommit(e)) throw e;
      const stored = (await boardRef(db, cid, x.cl).get()).data() as BoardBase | undefined;
      if (stored?.revision !== x.revision + 1 || stored.computedAt !== next.computedAt || !sameRows(stored.rows, next.rows)) throw e;
      saved = true;
    }
    return saved ? { ...result, saved } : conflicted(x.cl);
  };
  /** 期間有人先存回、發布或改名冊：這份結果作廢，由外層用最新的課程與底重做。 */
  const conflicted = (cl: string): BoardResult => ({ ...failed(cl, Error('conflict'), true), conflict: true });

  const failed = (cl: string, error: unknown, quiet = false): BoardResult => {
    if (!quiet) console.error('completionBoard failed', cid, cl, (error as Error)?.message);
    const base = known.get(cl);
    return base
      ? { classId: cl, status: 'stale', saved: false, updatedAt: base.computedAt, base, error }
      : { classId: cl, status: 'unavailable', saved: false, updatedAt: 0, error };
  };

  const prepared = await Promise.allSettled(classIds.map((cl) => within(prepare(cl), prepareUntil)));
  const changes = changesFor(
    prepared.flatMap((p) => (p.status === 'fulfilled' && !p.value.full ? [p.value] : [])),
  );
  changes.catch(() => undefined);
  return Promise.all(
    prepared.map(async (p, i) => {
      if (p.status === 'rejected') return failed(classIds[i], p.reason);
      try {
        return await finish(p.value, changes);
      } catch (e) {
        return failed(classIds[i], e);
      }
    }),
  );
}

export function createCompletionBoardHandlers(
  db: Firestore,
  access: (req: any, id: string, teacher?: boolean) => Promise<any>,
  rosterQuery: RosterQuery,
  options: any,
) {
  return {
    /**
     * 各班比較：預設回傳全部非 test 班與加總；指定 classId 只算該班（含 test 班）。
     * rebuild 只重算該班完成度，不補算其他統計。只回摘要，不含學生資料。
     */
    getCompletionBoard: onCall('getCompletionBoard', options, async (req): Promise<BoardPayload> => {
      const cid = String(req.data?.courseId || ''),
        { p, c } = await access(req, cid, true),
        classId = req.data?.classId,
        rebuild = req.data?.rebuild === true;
      if (!c.published) throw new HttpsError('failed-precondition', '請先發布課程再查看完成度');
      if (classId !== undefined && (typeof classId !== 'string' || !c.published.classIds.includes(classId)))
        throw new HttpsError('invalid-argument', '班級不存在');
      if (rebuild && !classId) throw new HttpsError('invalid-argument', '立即重算請指定班級');
      const run = await computeBoards(
        db, rosterQuery, cid, c,
        (published) => published.classIds.filter((cl) => (classId ? cl === classId : !isTestClass(cl))),
        { write: true, rebuild, uid: p.uid },
      );
      return packBoard({
        chapters: orderedChapters(run.published).map(({ name, chapter }) => ({ name, title: chapter.title || name })),
        classes: run.results.map((r) => ({
          classId: r.classId,
          status: r.status,
          updatedAt: r.updatedAt,
          summary: r.base ? boardSummary(run.published, r.classId, r.base) : null,
          duplicateAccounts: r.base ? duplicateAccounts(r.base.rows) : 0,
        })),
        incomplete: !run.consistent || run.results.some((r) => r.status !== 'ok'),
        testClasses: run.published.classIds.filter(isTestClass),
      }, !classId);
    }),
  };
}
