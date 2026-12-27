import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { createHash } from 'node:crypto';
import type { IntegrityStudent } from '../../shared/answerIntegrity';
export const statsHash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const rosterCacheRef = (db: Firestore, cid: string, cl: string) =>
  db.doc(`courses/${cid}/statsPrivate/roster_${encodeURIComponent(cl)}`);
/** 帳號對應的查詢界線往前重疊，吸收伺服器時間與實際提交的落差。 */
const ACCOUNT_OVERLAP_MS = 2 * 60000;
/** 逐課名冊有自己的版本，不需每日重建；七天只是保險。舊版名冊沒有逐課版本，維持一天。 */
const CACHE_MS = { course: 7 * 86400000, legacy: 86400000 };
const MAX_ATTEMPTS = 3;
const millis = (t: any): number => (typeof t?.toMillis === 'function' ? t.toMillis() : Number(t) || 0);

/** 共用查詢往前多查的時間。推進界線時也要扣掉這段，否則同一批變動會一直被重讀。 */
const ACCOUNT_SHARED_MS = 60000;
/** 查某時間以後對應有變的帳號。各班界線通常只差幾秒，往前多查一分鐘即可共用；較早的班級另查一次。 */
export function accountChangesReader(db: Firestore) {
  const queries: { from: number; result: Promise<FirebaseFirestore.QuerySnapshot> }[] = [];
  return async (from: number) => {
    const shared = queries.find((q) => q.from <= from);
    if (shared) return { snap: await shared.result, reads: 0 };
    const start = from - ACCOUNT_SHARED_MS,
      result = db
        .collection('profiles')
        .where('accountChangedAt', '>=', Timestamp.fromMillis(start))
        .limit(2001)
        .get();
    queries.push({ from: start, result });
    const snap = await result;
    return { snap, reads: Math.max(1, snap.size) };
  };
}
/** 依信箱查帳號；30 個一組。同一信箱有多個帳號時（重建 Google 帳號），採最近對應的一個。 */
async function accountsByEmail(db: Firestore, emails: string[]) {
  const best = new Map<string, { uid: string; at: number }>();
  let reads = 0;
  for (let i = 0; i < emails.length; i += 30) {
    const ps = await db
      .collection('profiles')
      .where('email', 'in', emails.slice(i, i + 30))
      .limit(2001)
      .get();
    reads += Math.max(1, ps.size);
    if (ps.size > 2000) throw new HttpsError('resource-exhausted', '帳號對應過多');
    for (const p of ps.docs) {
      const { email, accountChangedAt } = p.data(),
        at = millis(accountChangedAt),
        old = best.get(email);
      if (!old || at > old.at || (at === old.at && p.id > old.uid)) best.set(email, { uid: p.id, at });
    }
  }
  return { byEmail: new Map([...best].map(([email, x]) => [email, x.uid])), reads };
}
/** 信箱查不到帳號時沿用名冊自帶的帳號；但該帳號已改用別的信箱就不沿用，以免算到別人的成績。 */
async function ownAccounts(db: Firestore, wanted: { email: string; own: string }[]) {
  const list = wanted.filter((x) => x.own),
    out = new Map<string, string>();
  const docs = list.length ? await db.getAll(...list.map((x) => db.doc('profiles/' + x.own))) : [];
  docs.forEach((d, i) => {
    const email = d.data()?.email;
    if (!email || email === list[i].email) out.set(list[i].email, list[i].own);
  });
  return { own: out, reads: docs.length };
}
const withAccount = (rows: IntegrityStudent[]) =>
  [
    ...new Map(rows.filter((s) => s.uid).map((s) => [s.uid, s] as const)).values(),
  ] as IntegrityStudent[];

export interface RosterOptions {
  /** 一次處理多班時共用同一次 sync/status 讀取（只有舊版名冊需要）。 */
  syncStatus?: Promise<{ data(): any }>;
  /** 一次處理多班時共用同一次帳號變動查詢（accountChangesReader）。 */
  accountChanges?: ReturnType<typeof accountChangesReader>;
  /** 過了這個時間就不再寫入。 */
  until?: number;
  /** 單班名冊筆數上限。 */
  limit?: number;
}
/**
 * 班級名冊與帳號對應。快取以名冊版本判斷是否有效；帳號對應另靠 profiles.accountChangedAt
 * 補讀，已對應的學生換帳號或換信箱也會更新。快取只在版本沒被別人改過時才寫入，較舊的結果不會蓋掉較新的。
 */
export async function statsRoster(
  db: Firestore,
  query: (id: string, c: any) => any,
  cid: string,
  c: any,
  cl: string,
  refresh = false,
  writeCache = true,
  options: RosterOptions = {},
  attempt = 1,
): Promise<{
  students: IntegrityStudent[];
  rows: IntegrityStudent[];
  emailToUid: Record<string, string>;
  rosterCount: number;
  enabledCount: number;
  reads: number;
  cache: boolean;
  rosterKey: string;
  /** 這份結果對應的快取版本；-1 表示沒有存成。 */
  revision: number;
}> {
  const { syncStatus, until = Infinity, limit = 2000 } = options,
    started = Date.now(),
    ref = rosterCacheRef(db, cid, cl),
    snap = await ref.get(),
    cached = snap.data(),
    revision = Number(cached?.revision) || 0,
    legacy = c.rosterVersion !== 2,
    sync = legacy ? await (syncStatus || db.doc('sync/status').get()) : undefined,
    // 界線取讀快取的時間，早於之後查帳號的時間。
    accountsAt = snap.readTime ? millis(snap.readTime) : started;
  let reads = 1 + (legacy && !syncStatus ? 1 : 0);
  const stamp = statsHash(
    legacy
      ? [c.rosterVersion || 1, c.rosterUpdatedAt || 0, sync!.data()?.lastRosterSyncedAt || 0]
      : [2, c.rosterUpdatedAt || 0],
  );

  /** 回傳 true 已存；false 表示期間有人先存。 */
  const save = (next: Record<string, unknown>) =>
    db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (Date.now() >= until) throw Error('deadline');
      if ((Number(current?.revision) || 0) !== revision) return false;
      tx.set(ref, { ...next, revision: revision + 1, updatedAt: Date.now() });
      return true;
    });
  /** 存不進去就用別人剛存的版本重來，不沿用自己較舊的對應。 */
  const again = async () => {
    const builtAt = Number((await ref.get()).data()?.builtAt) || 0;
    // 別人存的版本是在這次開始之後才讀名冊的，重算可直接沿用。
    return statsRoster(
      db, query, cid, c, cl, refresh && builtAt < started, writeCache, { ...options, accountChanges: undefined }, attempt + 1,
    );
  };

  if (
    !refresh &&
    cached?.stamp === stamp &&
    cached.expiresAt > Date.now() &&
    // 1.20.1 以前的快取沒有逐列信箱與帳號界線，重建一次即補上。
    Array.isArray(cached.emails) &&
    Number.isFinite(cached.accountsAt)
  ) {
    const old = (cached.rows || []) as IntegrityStudent[],
      emails = cached.emails as string[],
      own = (cached.ownUids || []) as string[],
      from = cached.accountsAt - ACCOUNT_OVERLAP_MS,
      { snap: changes, reads: changeReads } = await (options.accountChanges || accountChangesReader(db))(from);
    reads += changeReads;
    if (changes.size <= 2000) {
      const members = new Set(emails),
        lookup = new Set(emails.filter((email, i) => email && !old[i]?.uid));
      for (const d of changes.docs) {
        const email = d.data().email;
        if (members.has(email)) lookup.add(email);
        old.forEach((r, i) => {
          if (r.uid === d.id && emails[i] && emails[i] !== email) lookup.add(emails[i]);
        });
      }
      let rows = old,
        emailToUid = (cached.emailToUid || {}) as Record<string, string>;
      if (lookup.size) {
        const found = await accountsByEmail(db, [...lookup]),
          kept = await ownAccounts(db, emails.flatMap((email, i) => (lookup.has(email) && !found.byEmail.has(email) ? [{ email, own: own[i] || '' }] : [])));
        reads += found.reads + kept.reads;
        rows = old.map((r, i) =>
          lookup.has(emails[i]) ? { ...r, uid: found.byEmail.get(emails[i]) || kept.own.get(emails[i]) || '' } : r,
        );
        emailToUid = { ...emailToUid };
        rows.forEach((r, i) => {
          if (lookup.has(emails[i])) emailToUid[emails[i]] = r.uid;
        });
      }
      const changed = rows.some((r, i) => r.uid !== old[i].uid),
        // 界線推進後，下次查詢就看不到的變動才值得寫一次；還會再查到的先不寫。
        advance = changes.docs.some(
          (d) => millis(d.data().accountChangedAt) < accountsAt - ACCOUNT_OVERLAP_MS - ACCOUNT_SHARED_MS,
        );
      let saved = revision;
      if (writeCache && (changed || advance)) {
        const ok = await save({
          ...cached,
          rows,
          students: withAccount(rows),
          emailToUid,
          unresolvedCount: rows.filter((r) => !r.uid).length,
          accountsAt,
        });
        if (!ok && attempt < MAX_ATTEMPTS) return again();
        saved = ok ? revision + 1 : -1;
      }
      return {
        students: withAccount(rows),
        reads,
        cache: true,
        rosterCount: cached.rosterCount,
        enabledCount: cached.enabledCount,
        emailToUid,
        rows,
        rosterKey: rosterKey(rows, emails),
        revision: saved,
      };
    }
  }
  const list = await query(cid, c).where('classId', '==', cl).limit(limit + 1).get();
  if (list.size > limit) throw new HttpsError('resource-exhausted', '名冊超過統計上限');
  const members = list.docs
      .map((d: any) => d.data())
      .filter((r: any) => r.enabled === true && !r.test),
    emails = members.map((r: any) => String(r.email || '')) as string[],
    ownUids = members.map((r: any) => String(r.uid || '')) as string[],
    found = await accountsByEmail(db, [...new Set(emails.filter(Boolean))]),
    kept = await ownAccounts(db, emails.flatMap((email, i) => (email && !found.byEmail.has(email) ? [{ email, own: ownUids[i] }] : [])));
  reads += list.size + found.reads + kept.reads;
  const rows: IntegrityStudent[] = members.map((r: any, i: number) => ({
    // 沒有信箱的舊名冊列只能用自帶的帳號。
    uid: emails[i] ? found.byEmail.get(emails[i]) || kept.own.get(emails[i]) || '' : ownUids[i],
    name: String(r.name || r.studentId || '未命名'),
    studentId: String(r.studentId || ''),
    classId: cl,
  }));
  const students = withAccount(rows);
  const emailToUid = Object.fromEntries(
    rows.flatMap((r, i) => (emails[i] ? [[emails[i], r.uid]] : [])),
  ) as Record<string, string>;
  let saved = revision;
  if (writeCache) {
    const ok = await save({
      schema: 1,
      stamp,
      students,
      rows,
      emails,
      ownUids,
      emailToUid,
      unresolvedCount: rows.filter((r) => !r.uid).length,
      rosterCount: list.size,
      enabledCount: members.length,
      accountsAt,
      builtAt: started,
      expiresAt: Date.now() + (legacy ? CACHE_MS.legacy : CACHE_MS.course),
    });
    if (!ok && attempt < MAX_ATTEMPTS) return again();
    saved = ok ? revision + 1 : -1;
  }
  return {
    students,
    reads,
    cache: false,
    rosterCount: list.size,
    enabledCount: members.length,
    emailToUid,
    rows,
    rosterKey: rosterKey(rows, emails),
    revision: saved,
  };
}
/** 名冊身分（學號＋信箱）的指紋：新增、停用、轉班、換信箱都會改變，首次登入不會。 */
const rosterKey = (rows: IntegrityStudent[], emails: string[]) =>
  statsHash(rows.map((r, i) => JSON.stringify([r.studentId, emails[i] || ''])).sort());
/** time.at 會記下最早一次讀取的時間。 */
export async function progressRows(db: Firestore, cid: string, students: IntegrityStudent[], time?: { at: number }) {
  const out = new Map<string, any>();
  for (let i = 0; i < students.length; i += 50) {
    const g = students.slice(i, i + 50),
      ps = await Promise.all(g.map((s) => db.doc(`courses/${cid}/progress/${s.uid}`).get()));
    if (time) time.at = Math.min(time.at, ...ps.map((p) => p.readTime.toMillis()));
    ps.forEach((p, j) => out.set(g[j].uid, p.data() || { units: {}, activities: {} }));
  }
  return out;
}
