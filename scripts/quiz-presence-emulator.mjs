import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { initializeTestEnvironment, assertFails } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, limit, query, setDoc } from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT;
if (!projectId?.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  throw Error('Only run this test on a loopback Firestore emulator and demo project.');
}

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createZuvioHandlers } = require('./lib/functions/src/zuvioExams.js');
const { createAttendanceHandlers } = require('./lib/functions/src/attendance.js');
const { createPrescriptionHandlers } = require('./lib/functions/src/prescription.js');
const { recomputePresenceForAttendanceSession, recomputeSittingPresence } = require('./lib/functions/src/quizPresence.js');
const { cellView } = require('./lib/shared/examCenter.js');

const app = initializeApp({ projectId });
const db = getFirestore(app);

// Lightweight read/write counter wrapping Firestore admin calls
const counts = { reads: 0, writes: 0 };
const real = new WeakMap();
const methods = new Set(['doc', 'collection', 'collectionGroup', 'where', 'limit', 'orderBy', 'startAfter', 'batch', 'select']);
function countRead(result) {
  counts.reads += Array.isArray(result) ? result.length : typeof result?.size === 'number' ? Math.max(1, result.size) : 1;
  return result;
}
function track(object, writeBuffer) {
  const proxy = new Proxy(object, {
    get(target, key) {
      const method = Reflect.get(target, key, target);
      if (typeof method !== 'function') return method;
      return (...args) => {
        if (key === 'runTransaction') {
          let committed = 0;
          const [callback, ...rest] = args;
          return method.call(target, (tx) => {
            const pending = { writes: 0 };
            return Promise.resolve(callback(track(tx, pending))).then((result) => { committed = pending.writes; return result; });
          }, ...rest).then((result) => { counts.writes += committed; return result; });
        }
        const input = args.map((arg) => real.get(arg) || arg);
        const result = method.apply(target, input);
        if (methods.has(key)) return track(result, key === 'batch' ? { writes: 0 } : undefined);
        if (key === 'get' || key === 'getAll') return result.then(countRead);
        if (['set', 'create', 'update', 'delete'].includes(key)) {
          if (writeBuffer) { writeBuffer.writes++; return proxy; }
          return result.then((value) => { counts.writes++; return value; });
        }
        if (key === 'commit' && writeBuffer) return result.then((value) => { counts.writes += writeBuffer.writes; return value; });
        return result;
      };
    },
  });
  real.set(proxy, object);
  return proxy;
}

const measured = track(db);
const course = 'quiz-presence-fixture';
const classId = 'N527';
const unitId = 'sample-unit';
const bank = 'synthetic-v1';
const teacher = { uid: 'teacher-one', teacher: true, email: 'teacher@example.test', name: '合成教師' };
const student = (i) => ({
  uid: 'stu-' + i,
  email: `stu-${i}@example.test`,
  studentId: 'SIM' + String(i).padStart(3, '0'),
  name: '合成學生' + i,
  classId,
  teacher: false,
});
const access = async (req, courseId, teacherOnly) => {
  const c = (await measured.doc('courses/' + courseId).get()).data();
  if (!c || !req.auth) throw Error('denied');
  if (req.auth.teacher && c.teacherIds.includes(req.auth.uid)) {
    return { p: { ...req.auth, teacher: true }, c: { ...c, classIds: [...c.published.classIds] } };
  }
  if (teacherOnly) throw Error('denied');
  const member = (await measured.doc('enrollments/' + courseId + '__' + req.auth.email).get()).data();
  if (!member?.enabled) throw Error('denied');
  return { p: { ...member, uid: req.auth.uid, teacher: false }, c };
};

let clock = Date.now() - 2 * 60_000;
const now = () => clock;
const handlers = {
  ...createZuvioHandlers(measured, access, {}, { now }),
  ...createPrescriptionHandlers(measured, access, {}),
  ...createAttendanceHandlers(measured, access, {}, {
    now,
    onPresenceChange: (courseId, session) => recomputePresenceForAttendanceSession(measured, courseId, session, now()),
  }),
};
const call = (name, auth, data = {}) => handlers[name].run({ auth, data: { courseId: course, ...data } });

const env = await initializeTestEnvironment({
  projectId,
  firestore: { rules: fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
const token = (user) => ({ email: user.email, email_verified: true, firebase: { sign_in_provider: 'google.com' } });
const studentDb = env.authenticatedContext(student(54).uid, token(student(54))).firestore();
const teacherDb = env.authenticatedContext(teacher.uid, { teacher: true }).firestore();
const strangerDb = env.authenticatedContext('stranger-1', { email: 'stranger@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } }).firestore();

try {
  await env.clearFirestore();
  const qItems = Array.from({ length: 4 }, (_, i) => ({
    questionId: 'q-' + i, unitId, version: bank, optionOrder: ['a', 'b'],
  }));
  const answers = Object.fromEntries(qItems.map((it) => [it.questionId, 'a']));
  const batch = db.batch();
  batch.set(db.doc('courses/' + course), {
    teacherIds: [teacher.uid],
    rosterVersion: 2,
    features: { zuvioExams: true, zuvioMood: false, attendance: true, prescription: true },
    published: {
      id: course,
      title: '合成課程',
      classIds: [classId],
      classNames: { [classId]: '護527' },
      classUnits: { [classId]: [unitId] },
      units: [{ id: unitId, title: '合成分類', bankVersion: bank }],
      chapters: {},
    },
  });
  batch.set(db.doc(`banks/${course}_${unitId}_${bank}`), { courseId: course, unitId, version: bank, chunks: ['0'], count: 4 });
  batch.set(db.doc(`banks/${course}_${unitId}_${bank}/chunks/0`), {
    questions: qItems.map((it) => ({
      id: it.questionId, text: '合成題幹 ' + it.questionId,
      options: [{ id: 'a', text: '對' }, { id: 'b', text: '錯' }],
      explanation: '合成解析', answer: 'a',
    })),
  });
  batch.set(db.doc(`banks/${course}_${unitId}_${bank}/grading/answers`), { answers });
  for (let i = 0; i < 55; i++) {
    const s = student(i);
    batch.set(db.doc(`enrollments/${course}__${s.email}`), {
      courseId: course, classId, studentId: s.studentId, uid: s.uid, email: s.email, name: s.name, enabled: true,
    });
    batch.set(db.doc(`courses/${course}/studentIds/${s.studentId}`), { email: s.email });
  }
  await batch.commit();

  // 1) 開啟點名，前 48 人簽到，結束點名
  const att = await call('attendanceStart', teacher, { classIds: [classId], durationSec: 60 });
  await Promise.all(Array.from({ length: 48 }, (_, i) => call('attendanceCheckIn', student(i), { code: att.live.code })));
  clock += 60_000;
  await call('attendanceControl', teacher, { action: 'end' });

  // 2) 建立平台小考、55 人全體作答（0–53 滿分，54 號半對）、收卷
  const examId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId, title: '合成55人小考', answerMode: 'platform', score: 25, classIds: [classId], items: qItems });
  const sitting = await call('zuvioCreateSitting', teacher, { examId, label: '第1次', date: '2026-12-20', classIds: [classId], durationSeconds: 600 });
  const sittingId = sitting.id;
  let t = await call('quizTeacherGet', teacher, { sittingId });
  await call('quizControl', teacher, { sittingId, action: 'announce', ctl: t.quiz.ctl, round: t.quiz.round });
  t = await call('quizTeacherGet', teacher, { sittingId });
  await call('quizControl', teacher, { sittingId, action: 'open', ctl: t.quiz.ctl, round: t.quiz.round });

  await Promise.all(Array.from({ length: 55 }, async (_, i) => {
    const s = student(i);
    await call('quizStart', s, { sittingId, round: 0 });
    const a = i === 54 ? { 'q-0': 'a', 'q-1': 'a', 'q-2': 'b', 'q-3': 'b' } : answers;
    await call('quizSave', s, { sittingId, round: 0, seq: 1, answers: a, submit: true });
  }));
  t = await call('quizTeacherGet', teacher, { sittingId });
  await call('quizControl', teacher, { sittingId, action: 'end', ctl: t.quiz.ctl, round: t.quiz.round });

  // 3) 驗證 firestore.rules：presence/current 一律拒絕直讀直寫（含學生、教師、陌生人）
  const presenceDocPath = `courses/${course}/platformQuizzes/${sittingId}/presence/current`;
  await assertFails(getDoc(doc(studentDb, presenceDocPath)));
  await assertFails(getDoc(doc(teacherDb, presenceDocPath)));
  await assertFails(getDoc(doc(strangerDb, presenceDocPath)));
  await assertFails(setDoc(doc(studentDb, presenceDocPath), { status: 'matched' }));
  await assertFails(getDocs(query(collection(studentDb, `courses/${course}/platformQuizzes/${sittingId}/presence`), limit(10))));

  // 4) 驗證初次比對：7 人待確認（48..54）；待確認學生無法拿到分數
  const p1 = await call('quizPresenceGet', teacher, { sittingId });
  assert.equal(p1.summary.pendingCount, 7);
  assert.equal((await call('quizGet', student(54), { sittingId })).result, undefined);
  assert.equal((await call('quizGet', student(54), { sittingId })).presenceBlock, 'pending');
  assert.equal((await call('quizGet', student(0), { sittingId })).result.score, 100);
  await assert.rejects(call('prescriptionOpen', student(54), { sittingId }), /尚未簽到/);

  // 5) 實測 55 人單次 recompute 讀寫數
  const before = { ...counts };
  await recomputeSittingPresence(measured, course, sittingId, { trigger: 'teacher', now: Date.now() });
  const match55 = { reads: counts.reads - before.reads, writes: counts.writes - before.writes };
  console.log(JSON.stringify({ emulatorMatch55: match55 }));

  // 6) 重開點名 1 分鐘（設定時鐘 > closedAt），48..53 共 6 人補簽 → 結束後自動觸發複合索引查詢與重算
  const ctrl = (await db.doc(`courses/${course}/platformQuizzes/${sittingId}`).get()).data();
  clock = ctrl.closedAt + 60_000;
  await call('attendanceReopen', teacher, { sessionId: att.session.id, minutes: 1 });
  const live = await call('attendanceLive', teacher, {});
  await Promise.all(Array.from({ length: 6 }, (_, k) => call('attendanceCheckIn', student(48 + k), { code: live.code })));
  clock += 60_000;
  await call('attendanceControl', teacher, { action: 'end' });

  const p2 = await call('quizPresenceGet', teacher, { sittingId });
  assert.equal(p2.summary.pendingCount, 1);
  assert.equal(p2.presence.rows[student(54).studentId].result, 'pending');
  assert.equal(p2.presence.rows[student(48).studentId].result, 'late_signed');
  assert.equal((await call('quizGet', student(48), { sittingId })).result.score, 100);

  // 7) 標記 54 號〔不在場〕→ 報表排除但試題分析含 55 人、總表未到場、匯出含三欄
  await call('quizPresenceMark', teacher, { sittingId, studentIds: [student(54).studentId], mark: 'absent' });
  const rep1 = await call('zuvioReport', teacher, { examId, sittingIds: [sittingId], classId });
  assert.equal(rep1.report.students, 54);
  assert.equal(rep1.analysis.summary.students, 55);
  assert.equal(rep1.excludedByPresenceCount, 1);
  const sum1 = (await call('examCenterSummary', teacher, { classId })).summary;
  assert.deepEqual(cellView(sum1, student(54).studentId, sittingId), { kind: 'presence_absent', rawScore: 50, blank: false });
  const exp = await call('examCenterExport', teacher, { classId, sittings: [{ examId, sittingId }] });
  const r54 = exp.results.find((r) => r.studentId === student(54).studentId);
  assert.equal(r54.presenceAbsent, true);
  assert.equal(r54.rawScore, 50);
  assert.equal(r54.presenceNote, '教師現場點名未到');

  // 8) 取消不採計 → 自動備註清除、54 號不用補簽到就看到成績、報表恢復 55 人
  await call('quizPresenceMark', teacher, { sittingId, studentIds: [student(54).studentId], mark: 'present' });
  assert.equal((await call('quizGet', student(54), { sittingId })).result.score, 50);
  const rep2 = await call('zuvioReport', teacher, { examId, sittingIds: [sittingId], classId });
  assert.equal(rep2.report.students, 55);
  const p3 = await call('quizPresenceGet', teacher, { sittingId });
  assert.equal(p3.presence.rows[student(54).studentId].note, undefined);

  // 9) 驗證 auditLog 已寫入 2 筆 quizPresenceMark
  const auditSnap = await db.collection(`courses/${course}/auditLog`).where('type', '==', 'quizPresenceMark').get();
  assert.equal(auditSnap.size, 2);

  // 10) 驗證 quizPresenceDismiss
  await call('quizPresenceDismiss', teacher, { sittingId });
  const p4 = await call('quizPresenceGet', teacher, { sittingId });
  assert.equal(p4.presence.dismissed, true);

  console.log('PASS quiz-presence emulator checks: rules, 55-student match, reopen composite query, mark/cancel, auditLog, report, export, dismiss');
} finally {
  await env.cleanup();
  await db.terminate();
  await deleteApp(app);
}
