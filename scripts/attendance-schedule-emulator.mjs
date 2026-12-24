// 排程點名的模擬器檢查：Firestore 規則全拒，以及真的 Firestore 交易在同時多次觸發時只開一次。
//
// 用法（先 npm --prefix functions run build）：
//   npx firebase emulators:exec --only firestore --project demo-attendance-schedule "node scripts/attendance-schedule-emulator.mjs"
// 只連本機 demo- 專案；學生資料全部是合成的。不列入 npm run check。
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || '';
if (!projectId.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  console.error('只允許本機 demo- 專案的 Firestore Emulator（請用上方的 emulators:exec 指令執行）');
  process.exit(2);
}
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { createAttendanceHandlers } = require('./lib/functions/src/attendance.js');
const { UNATTENDED_REASON } = require('./lib/shared/attendance.js');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
initializeApp({ projectId });
const db = getFirestore();

const COURSE = 'schedule-check';
const STUDENTS = 20;
const course = {
  features: { attendance: true }, rosterVersion: 2, teacherIds: ['teacher'], published: { title: '合成課程', classIds: ['A', 'B'] },
};
const teacher = { uid: 'teacher', teacher: true, name: '示範教師', email: 'teacher@example.edu' };
const student = (i) => ({ uid: `s${i}`, email: `s${i}@example.edu`, classId: 'A', name: `示範學生 ${i}`, studentId: `S${i}` });
await db.recursiveDelete(db.doc(`courses/${COURSE}`));
await db.recursiveDelete(db.collection('attendanceSchedules'));
await db.doc(`courses/${COURSE}`).set(course);
await Promise.all(Array.from({ length: STUDENTS }, (_, i) =>
  db.doc(`enrollments/${COURSE}__s${i}@example.edu`).set({ ...student(i), courseId: COURSE, enabled: true })));

/* 規則：教師與學生都不能直接讀寫，包含查詢。 */
const env = await initializeTestEnvironment({
  projectId, firestore: { rules: fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
await db.doc('attendanceSchedules/probe').set({ courseId: COURSE, classId: 'A' });
const google = { email_verified: true, firebase: { sign_in_provider: 'google.com' } };
for (const client of [
  env.authenticatedContext('teacher', { ...google, email: teacher.email, teacher: true }),
  env.authenticatedContext('s1', { ...google, email: student(1).email }),
  env.unauthenticatedContext(),
].map((x) => x.firestore())) {
  const probe = doc(client, 'attendanceSchedules/probe');
  await assertFails(getDoc(probe));
  await assertFails(getDocs(query(collection(client, 'attendanceSchedules'), where('courseId', '==', COURSE))));
  await assertFails(setDoc(probe, { nextAt: 1 }));
  await assertFails(deleteDoc(probe));
}
await db.doc('attendanceSchedules/probe').delete();

/* 同時觸發：多個執行個體的排程函式＋教師頁＋學生查詢。 */
let clock = Date.parse('2026-12-21T02:09:00Z'); // 台北（一）10:09
const access = async (req) => ({ p: req.auth, c: { ...course, classIds: ['A', 'B'] } });
const instances = Array.from({ length: 6 }, () => createAttendanceHandlers(db, access, {}, { now: () => clock }));
const call = (h, name, data = {}, auth = teacher) => h[name].run({ data: { courseId: COURSE, ...data }, auth });
const rolls = async () => (await db.collection(`courses/${COURSE}/attendance`).get()).docs.map((d) => d.data());
const { schedule } = await call(instances[0], 'attendanceScheduleSave', {
  classId: 'A', repeat: 'weekly', startDate: '2026-12-21', endDate: '2027-01-11', weekday: 1, time: '10:10', durationSec: 60,
});
const summary = [];
for (let week = 1; week <= 4; week++) {
  clock = Date.parse('2026-12-21T02:10:05Z') + (week - 1) * 7 * 86400000;
  const manual = week === 4; // 最後一回合：教師同時按「開始點名」
  const replies = await Promise.allSettled([
    ...instances.map((h) => h.attendanceRunSchedules.run({})),
    ...instances.map((h) => call(h, 'attendanceClassCards')),
    ...Array.from({ length: STUDENTS }, (_, i) => call(instances[i % 6], 'attendanceCurrent', {}, student(i))),
    ...(manual ? [call(instances[0], 'attendanceStart', { classIds: ['B'], durationSec: 60 })] : []),
  ]);
  const failed = replies.filter((r) => r.status === 'rejected').map((r) => String(r.reason?.message || r.reason));
  const open = (await rolls()).filter((s) => s.status === 'open');
  assert.equal(open.length, 1, `第 ${week} 回合只能有一場開啟中`);
  assert.equal((await rolls()).length, week, `第 ${week} 回合只新增一場`);
  if (!manual) {
    assert.deepEqual(failed, []);
    assert.equal(open[0].scheduleId, schedule.id);
    const saved = (await db.doc(`attendanceSchedules/${schedule.id}`).get()).data();
    assert.equal(saved.lastResult.sessionId, open[0].id);
    assert.equal(saved.nextAt, Date.parse('2026-12-28T02:10:00Z') + (week - 1) * 7 * 86400000);
  }
  if (week === 2) {
    const { code } = await call(instances[1], 'attendanceLive');
    await call(instances[1], 'attendanceCheckIn', { code }, student(1));
  }
  clock += 70000;
  // 同時由多處結束，結果也只能有一種
  await Promise.all(instances.map((h) => call(h, 'attendanceSessions', { classId: 'A' })));
  const ended = (await rolls()).find((s) => s.id === open[0].id);
  const records = (await db.collection(`courses/${COURSE}/attendance/${ended.id}/records`).get()).size;
  if (week === 2) assert.deepEqual([ended.counts, records, ended.deletedAt], [{ present: 1, absent: STUDENTS - 1 }, STUDENTS, undefined]);
  else if (ended.scheduleId) assert.deepEqual([ended.deletedReason, records], [UNATTENDED_REASON, 0]);
  summary.push({ week, triggers: replies.length, scheduled: !!ended.scheduleId, records, failed });
}
console.log(JSON.stringify({ pass: true, rules: 12, summary }, null, 2));
await env.cleanup();
await db.recursiveDelete(db.doc(`courses/${COURSE}`));
await db.recursiveDelete(db.collection('attendanceSchedules'));
process.exit(0);
