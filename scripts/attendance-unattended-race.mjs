// 排程點名「零簽到作廢」與「最後一刻簽到」同時發生的並行檢查（真的 Firestore 交易）。
//
// 用法（先 npm --prefix functions run build）：
//   npx firebase emulators:exec --only firestore --project demo-attendance-schedule "node scripts/attendance-unattended-race.mjs"
// 選項：--rounds 60（回合數，至少 12，才會涵蓋每一種時間差）
//
// 每一回合：排程開啟一場 → 3 位學生簽到與教師按結束同時送出（簽到延後 0–22 毫秒，逐回合錯開）→ 檢查：
//   1. 有人收到「簽到成功」，這場就不能被作廢，其餘記未到
//   2. 沒有人簽到成功，這場就一定作廢，而且沒有任何出席紀錄
//   3. 準時紀錄數＝收到「簽到成功」的人數
// 另外要求「有人成功」與「作廢」兩種結果都出現過，否則代表時間差沒有撞到，這次檢查不算數。
// 只連本機 demo- 專案；學生資料全部是合成的。不列入 npm run check。
import { createRequire } from 'node:module';

const project = process.env.GCLOUD_PROJECT || '';
if (!project.startsWith('demo-') || !/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  console.error('只允許本機 demo- 專案的 Firestore Emulator（請用上方的 emulators:exec 指令執行）');
  process.exit(2);
}
const at = process.argv.indexOf('--rounds');
const ROUNDS = Math.max(12, at > 0 ? Number(process.argv[at + 1]) || 60 : 60);
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { createAttendanceHandlers } = require('./lib/functions/src/attendance.js');
require('firebase-admin/app').initializeApp({ projectId: project });
const db = require('firebase-admin/firestore').getFirestore();

const COURSE = 'unattended-race';
const STUDENTS = 3;
const WEEK = 7 * 86400000;
const course = { features: { attendance: true }, rosterVersion: 2, published: { title: '合成課程', classIds: ['A'] } };
const teacher = { uid: 'teacher', teacher: true, name: '示範教師', email: 'teacher@example.edu' };
const student = (i) => ({ uid: `s${i}`, email: `s${i}@example.edu`, classId: 'A', name: `示範學生 ${i}`, studentId: `S${i}` });
const clean = async () => {
  await db.recursiveDelete(db.doc(`courses/${COURSE}`));
  const old = await db.collection('attendanceSchedules').where('courseId', '==', COURSE).get();
  await Promise.all(old.docs.map((d) => d.ref.delete()));
};
await clean();
await db.doc(`courses/${COURSE}`).set(course);
for (let i = 0; i < STUDENTS; i++)
  await db.doc(`enrollments/${COURSE}__s${i}@example.edu`).set({ ...student(i), courseId: COURSE, enabled: true });

let base = Date.parse('2026-12-21T02:00:00Z'); // 台北（一）10:00
let started = Date.now();
const now = () => base + Date.now() - started; // 時鐘照常走，每回合跳到下一週
const access = async (req) => ({ p: req.auth, c: { ...course, classIds: ['A'] } });
const [closer, signer] = [0, 1].map(() => createAttendanceHandlers(db, access, {}, { now })); // 兩個執行個體
const call = (h, name, data = {}, auth = teacher) => h[name].run({ data: { courseId: COURSE, ...data }, auth });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const failures = [];
const tally = { allSigned: 0, someSigned: 0, voided: 0, endRetries: 0 };
const replies = {};
const date = (t) => new Date(t).toISOString().slice(0, 10);
for (let round = 0; round < ROUNDS; round++) {
  // 一個排程最長一年，每 50 回合換一個
  if (round % 50 === 0) {
    const first = Date.parse('2026-12-21T00:00:00Z') + round * WEEK;
    await call(closer, 'attendanceScheduleSave', {
      classId: 'A', repeat: 'weekly', startDate: date(first), endDate: date(first + 49 * WEEK), weekday: 1, time: '10:10', durationSec: 60,
    });
  }
  base = Date.parse('2026-12-21T02:10:01Z') + round * WEEK;
  started = Date.now();
  await closer.attendanceRunSchedules.run({});
  const { code } = await call(closer, 'attendanceLive');
  const sid = (await db.doc(`courses/${COURSE}/attendanceState/current`).get()).data().openSessionId;
  const lag = (round % 12) * 2;
  const signIns = Array.from({ length: STUDENTS }, async (_, i) => {
    await sleep(lag + i * 6);
    try {
      return (await call(signer, 'attendanceCheckIn', { code, deviceId: `unattended-dev-${i}` }, student(i))).result;
    } catch (e) {
      return e.details?.reason || e.message;
    }
  });
  const end = (async () => {
    await sleep(10);
    for (let n = 1; ; n++)
      try {
        return await call(closer, 'attendanceControl', { action: 'end' });
      } catch (e) {
        if (/沒有進行中/.test(e.message)) return; // 已由其他請求結束
        tally.endRetries++; // 交易競爭：比照老師再按一次
        if (n > 5) throw e;
        await sleep(30);
      }
  })();
  const results = await Promise.all(signIns);
  await end;
  await call(closer, 'attendanceSessions', { classId: 'A' });

  const s = (await db.doc(`courses/${COURSE}/attendance/${sid}`).get()).data();
  const records = (await db.collection(`courses/${COURSE}/attendance/${sid}/records`).get()).docs.map((d) => d.data());
  const signed = results.filter((x) => x === 'ok').length;
  for (const x of results) replies[x] = (replies[x] || 0) + 1;
  tally[signed === STUDENTS ? 'allSigned' : signed ? 'someSigned' : 'voided']++;
  const fail = (what) => failures.push({ round, what, results, records: records.map((r) => r.status) });
  if (!s.scheduleId || s.status !== 'closed') fail(`不是已結束的排程點名（${s.status}）`);
  if (signed && s.deletedAt) fail('有人簽到成功，卻被作廢');
  if (!signed && !s.deletedAt) fail('零簽到，卻沒有作廢');
  if (records.filter((r) => r.status === 'present').length !== signed) fail('準時紀錄數與簽到成功人數不同');
  if (records.length !== (signed ? STUDENTS : 0)) fail('出席紀錄筆數不對');
}
const covered = tally.voided > 0 && tally.allSigned + tally.someSigned > 0;
const pass = !failures.length && covered;
console.log(JSON.stringify({ pass, covered, rounds: ROUNDS, tally, replies, failures }, null, 2));
await clean();
process.exit(pass ? 0 : 1);
