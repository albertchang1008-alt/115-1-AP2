// 完成度看板 V2：每班一份底，打開時只補讀有變動的學生。沒有排程；所有寫入都走同一個版本交易。
import { HttpsError } from 'firebase-functions/v2/https';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { onCall } from './callable';
import { completionCourse } from './features';
import { statsRoster, progressRows, statsHash } from './statsRoster';
import { isTestClass } from '../../shared/answerIntegrity';
import { chapterCompletion, emptyProgress, orderedChapters, type Course, type Progress } from '../../shared/model';
import { completionBoardCourse } from '../../shared/completionBoard';
import {
  BOARD_SCHEMA,
  boardChapters,
  boardCodes,
  boardConditions,
  boardSummary,
  boardTotal,
  duplicateAccounts,
  type BoardResponse,
  type BoardRow,
  type BoardStates,
} from '../../shared/completionBase';

/** 讀取界線之外再往前重疊，吸收伺服器時間與實際提交的落差。 */
export const BOARD_OVERLAP_MS = 2 * 60000;
export const BOARD_FULL_MS = 7 * 86400000;
const WARN_BYTES = 512 * 1024;
const MAX_CHANGES = 5000;
const MAX_ATTEMPTS = 3;
/** 前端呼叫 70 秒逾時；單班最多等 45 秒，不拖累其他班。 */
const DEADLINE_MS = 45000;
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
  /** 計算時採用的課程；存回衝突而重做時會比呼叫者手上的新。 */
  published: Course;
  /** 有應完成項目的必做單元。 */
  eligible?: string[];
  rosterCount?: number;
}
type Options = { write: boolean; rebuild?: boolean };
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

/**
 * 各班分開計算；一班失敗不影響其他班。write 為 false 時完全不寫入（供純讀的 AI 工具查詢）。
 * 正確性依序靠：先讀底並以該次讀取時間當新界線 → 再讀名冊 → 再查變動 → 交易確認版本與條件才存。
 */
export async function computeBoards(
  db: Firestore,
  rosterQuery: RosterQuery,
  cid: string,
  c: any,
  classIds: string[],
  options: Options,
  until = Date.now() + DEADLINE_MS,
  attempt = 1,
): Promise<BoardResult[]> {
  const published = completionCourse(c),
    syncStatus = db.doc('sync/status').get();
  syncStatus.catch(() => undefined);
  const known = new Map<string, BoardBase | undefined>();

  const prepare = async (cl: string) => {
    const started = Date.now(),
      snap = await boardRef(db, cid, cl).get(),
      raw = snap.data() as BoardBase | undefined,
      base = raw?.schema === BOARD_SCHEMA ? raw : undefined,
      fingerprint = fingerprintOf(published, cl);
    if (base?.fingerprint === fingerprint) known.set(cl, base);
    const roster = await statsRoster(
      db, rosterQuery, cid, c, cl, options.rebuild === true, options.write, syncStatus,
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

  /** 全課程只查一次：下界取各班界線中最早的；多讀到的資料比底新，重複套用不影響結果。 */
  const changesFor = async (list: Prepared[]) => {
    const out = new Map<string, { at: number; progress: Progress }>();
    if (!list.length) return out;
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
    return out;
  };

  const commit = (x: Prepared, next: Omit<BoardBase, 'revision'>) =>
    db.runTransaction(async (tx) => {
      const legacy = c.rosterVersion !== 2;
      const [course, stored, sync] = await Promise.all([
        tx.get(db.doc(`courses/${cid}`)),
        tx.get(boardRef(db, cid, x.cl)),
        legacy ? tx.get(db.doc('sync/status')) : syncStatus,
      ]);
      const now = course.data();
      if (
        !now?.published?.classIds?.includes(x.cl) ||
        fingerprintOf(completionCourse(now), x.cl) !== x.fingerprint ||
        rosterVersionOf(now, syncedAtOf(sync)) !== rosterVersionOf(c, syncedAtOf(await syncStatus)) ||
        (stored.data()?.revision || 0) !== x.revision
      )
        return false;
      tx.set(boardRef(db, cid, x.cl), { ...next, revision: x.revision + 1 });
      return true;
    });

  const finish = async (x: Prepared, changes: Promise<Awaited<ReturnType<typeof changesFor>>>): Promise<BoardResult> => {
    const course = completionBoardCourse(published, x.cl),
      chapters = x.full ? boardChapters(published, x.cl) : x.base!.chapters,
      changed = x.full ? new Map() as Awaited<typeof changes> : await changes,
      old = new Map((x.full ? [] : x.base!.rows).map((r) => [r.k, r]));
    // 整班重算、首次登入或帳號對應改變的學生都直接讀進度，不依賴 completionUpdatedAt。
    const missing = new Map(
        x.roster.rows
          .filter((s) => s.uid && old.get(s.studentId)?.u !== s.uid && !changed.has(s.uid))
          .map((s) => [s.uid, s] as const),
      ),
      read = await progressRows(db, cid, [...missing.values()]);
    const rows = x.roster.rows
      .map((s): BoardRow => {
        const before = old.get(s.studentId),
          progress = s.uid ? changed.get(s.uid)?.progress || read.get(s.uid) : emptyProgress();
        return before && before.u === s.uid && (!s.uid || !progress)
          ? { k: before.k, u: before.u, s: before.s }
          : { k: s.studentId, u: s.uid, s: boardCodes(course, chapters, progress) };
      })
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.u < b.u ? -1 : a.u > b.u ? 1 : 0));
    const now = Date.now();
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
      published,
      eligible: chapters.filter((name) => chapterCompletion(course, name, emptyProgress()).eligible),
      rosterCount: x.roster.rosterCount,
    };
    if (!options.write || (!x.full && !advance && JSON.stringify(rows) === JSON.stringify(x.base!.rows)))
      return result;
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
    if (await commit(x, next)) return { ...result, saved: true };
    // 期間有人先存回、發布或改名冊：這份結果作廢，用最新的課程與底重做。
    if (attempt >= MAX_ATTEMPTS || Date.now() >= until) throw Error('conflict');
    const fresh = (await db.doc(`courses/${cid}`).get()).data();
    if (!fresh?.published?.classIds?.includes(x.cl)) throw Error('class removed');
    return (await computeBoards(db, rosterQuery, cid, fresh, [x.cl], options, until, attempt + 1))[0];
  };

  const failed = (cl: string, error: unknown): BoardResult => {
    console.error('completionBoard failed', cid, cl, (error as Error)?.message);
    const base = known.get(cl);
    return base
      ? { classId: cl, status: 'stale', saved: false, updatedAt: base.computedAt, base, published }
      : { classId: cl, status: 'unavailable', saved: false, updatedAt: 0, published };
  };

  const prepareUntil = Math.min(until, Date.now() + PREPARE_MS);
  const prepared = await Promise.allSettled(classIds.map((cl) => within(prepare(cl), prepareUntil)));
  const changes = changesFor(
    prepared.flatMap((p) => (p.status === 'fulfilled' && !p.value.full ? [p.value] : [])),
  );
  changes.catch(() => undefined);
  return Promise.all(
    prepared.map(async (p, i) => {
      if (p.status === 'rejected') return failed(classIds[i], p.reason);
      try {
        return await within(finish(p.value, changes), until);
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
    getCompletionBoard: onCall('getCompletionBoard', options, async (req): Promise<BoardResponse> => {
      const cid = String(req.data?.courseId || ''),
        { c } = await access(req, cid, true),
        classId = req.data?.classId,
        rebuild = req.data?.rebuild === true;
      if (!c.published) throw new HttpsError('failed-precondition', '請先發布課程再查看完成度');
      const all = c.published.classIds as string[];
      if (classId !== undefined && (typeof classId !== 'string' || !all.includes(classId)))
        throw new HttpsError('invalid-argument', '班級不存在');
      if (rebuild && !classId) throw new HttpsError('invalid-argument', '立即重算請指定班級');
      const targets = classId ? [classId] : all.filter((cl) => !isTestClass(cl));
      const results = await computeBoards(db, rosterQuery, cid, c, targets, { write: true, rebuild });
      const classes = results.map((r) => {
        const summary = r.base ? boardSummary(r.published, r.classId, r.base) : null;
        return {
          classId: r.classId,
          status: r.status,
          updatedAt: r.updatedAt,
          summary,
          duplicateAccounts: r.base ? duplicateAccounts(r.base.rows) : 0,
        };
      });
      const summaries = classes.flatMap((x) => (x.summary ? [x.summary] : []));
      return {
        chapters: orderedChapters(results[0]?.published || completionCourse(c)).map(({ name, chapter }) => ({
          name,
          title: chapter.title || name,
        })),
        classes,
        total: classId || !summaries.length ? null : boardTotal(summaries),
        incomplete: classes.some((x) => x.status !== 'ok'),
        testClasses: all.filter(isTestClass),
      };
    }),
  };
}
