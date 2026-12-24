import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { createHash } from 'node:crypto';
import type { IntegrityStudent } from '../../shared/answerIntegrity';
export const statsHash = (v: unknown) =>
  createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const rosterCacheRef = (db: Firestore, cid: string, cl: string) =>
  db.doc(`courses/${cid}/statsPrivate/roster_${encodeURIComponent(cl)}`);
/** 依信箱查帳號；30 個一組。 */
async function accountsByEmail(db: Firestore, emails: string[]) {
  const byEmail = new Map<string, string>();
  let reads = 0;
  for (let i = 0; i < emails.length; i += 30) {
    const ps = await db
      .collection('profiles')
      .where('email', 'in', emails.slice(i, i + 30))
      .limit(2001)
      .get();
    reads += ps.size;
    if (ps.size > 2000) throw new HttpsError('resource-exhausted', '帳號對應過多');
    for (const p of ps.docs) byEmail.set(p.data().email, p.id);
  }
  return { byEmail, reads };
}
const withAccount = (rows: IntegrityStudent[]) =>
  [
    ...new Map(rows.filter((s) => s.uid).map((s) => [s.uid, s] as const)).values(),
  ] as IntegrityStudent[];
export async function statsRoster(
  db: Firestore,
  query: (id: string, c: any) => any,
  cid: string,
  c: any,
  cl: string,
  refresh = false,
  writeCache = true,
  /** 一次處理多班時共用同一次 sync/status 讀取。 */
  syncStatus?: Promise<{ data(): any }>,
) {
  const ref = rosterCacheRef(db, cid, cl),
    cache = await ref.get(),
    sync = await (syncStatus || db.doc('sync/status').get()),
    baseReads = syncStatus ? 1 : 2;
  const stamp = statsHash([
    c.rosterVersion || 1,
    c.rosterUpdatedAt || 0,
    sync.data()?.lastRosterSyncedAt || 0,
  ]);
  const cached = cache.data();
  if (
    !refresh &&
    cached?.stamp === stamp &&
    cached.expiresAt > Date.now() &&
    // 1.20.1 以前的快取沒有逐列信箱，重建一次即補上。
    Array.isArray(cached.emails)
  ) {
    let rows = (cached.rows || []) as IntegrityStudent[],
      emailToUid = (cached.emailToUid || {}) as Record<string, string>,
      reads = baseReads;
    const emails = cached.emails as string[],
      pending = [...new Set(emails.filter((email, i) => email && !rows[i]?.uid))];
    if (pending.length) {
      // 只補查還沒對應到帳號的學生，不因一人未登入就重讀全班名冊與帳號。
      const found = await accountsByEmail(db, pending);
      reads += Math.max(Math.ceil(pending.length / 30), found.reads);
      if (found.byEmail.size) {
        rows = rows.map((r, i) => (r.uid ? r : { ...r, uid: found.byEmail.get(emails[i]) || '' }));
        emailToUid = { ...emailToUid, ...Object.fromEntries(found.byEmail) };
        if (writeCache)
          await ref.set({
            ...cached,
            rows,
            students: withAccount(rows),
            emailToUid,
            unresolvedCount: rows.filter((r) => !r.uid).length,
            updatedAt: Date.now(),
          });
      }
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
    };
  }
  const snap = await query(cid, c).where('classId', '==', cl).limit(2001).get();
  if (snap.size > 2000) throw new HttpsError('resource-exhausted', '名冊超過統計上限');
  const members = snap.docs
      .map((d: any) => d.data())
      .filter((r: any) => r.enabled === true && !r.test),
    emails = members.map((r: any) => String(r.email || '')) as string[],
    found = await accountsByEmail(db, [...new Set(emails.filter(Boolean))]),
    byEmail = found.byEmail,
    reads = baseReads + snap.size + found.reads;
  const rows: IntegrityStudent[] = members.map((r: any) => ({
    uid: byEmail.get(r.email) || r.uid || '',
    name: String(r.name || r.studentId || '未命名'),
    studentId: String(r.studentId || ''),
    classId: cl,
  }));
  const students = withAccount(rows);
  const emailToUid = Object.fromEntries(
    members
      .filter((r: any) => r.email)
      .map((r: any) => [r.email, byEmail.get(r.email) || r.uid || '']),
  );
  if (writeCache)
    await ref.set({
      schema: 1,
      stamp,
      students,
      rows,
      emails,
      emailToUid,
      unresolvedCount: members.filter((r: any) => !(byEmail.get(r.email) || r.uid)).length,
      rosterCount: snap.size,
      enabledCount: members.length,
      expiresAt: Date.now() + 86400000,
      updatedAt: Date.now(),
    });
  return {
    students,
    reads,
    cache: false,
    rosterCount: snap.size,
    enabledCount: members.length,
    emailToUid,
    rows,
    rosterKey: rosterKey(rows, emails),
  };
}
/** 名冊身分（學號＋信箱）的指紋：新增、停用、轉班、換信箱都會改變，首次登入不會。 */
const rosterKey = (rows: IntegrityStudent[], emails: string[]) =>
  statsHash(rows.map((r, i) => JSON.stringify([r.studentId, emails[i] || ''])).sort());
export async function progressRows(db: Firestore, cid: string, students: IntegrityStudent[]) {
  const out = new Map<string, any>();
  for (let i = 0; i < students.length; i += 50) {
    const g = students.slice(i, i + 50),
      ps = await Promise.all(g.map((s) => db.doc(`courses/${cid}/progress/${s.uid}`).get()));
    ps.forEach((p, j) => out.set(g[j].uid, p.data() || { units: {}, activities: {} }));
  }
  return out;
}
