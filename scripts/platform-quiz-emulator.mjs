import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, limit, onSnapshot, query, setDoc } from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT;
if (!projectId?.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
  throw Error('Only run this test on a loopback Firestore emulator and demo project.');
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createZuvioHandlers } = require('./lib/functions/src/zuvioExams.js');
const { parseZuvioMatrix } = require('./lib/shared/zuvio.js');
const { fakeZuvioExport } = require('./lib/shared/zuvioSample.js');
const app = initializeApp({ projectId });
const db = getFirestore(app);
const counts = { reads: 0, writes: 0 };
const real = new WeakMap();
const methods = new Set(['doc', 'collection', 'collectionGroup', 'where', 'limit', 'orderBy', 'startAfter', 'batch']);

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
          if (writeBuffer) {
            writeBuffer.writes++;
            return proxy;
          }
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
const access = async (req, courseId, teacherOnly) => {
  const c = (await measured.doc('courses/' + courseId).get()).data();
  if (!c || !req.auth) throw Error('denied');
  if (req.auth.uid.startsWith('teacher') && c.teacherIds.includes(req.auth.uid))
    return { p: { teacher: true, uid: req.auth.uid }, c };
  if (teacherOnly) throw Error('denied');
  const member = (await measured.doc('enrollments/' + courseId + '__' + req.auth.email).get()).data();
  if (!member?.enabled) throw Error('denied');
  return { p: { ...member, uid: req.auth.uid, teacher: false }, c };
};
let clockNow = Date.now();
const handlers = createZuvioHandlers(measured, access, {}, { now: () => clockNow });
const course = 'platform-quiz-fixture';
const part = 'one';
const foreign = 'two';
const third = 'three';
const unit = 'sample-unit';
const bank = 'synthetic-version';
const teacher = { uid: 'teacher-one' };
const teacher2 = { uid: 'teacher-two' };
const student = (i, classId = part) => ({ uid: classId + '-fixture-' + i, email: classId + '-fixture-' + i + '@example.test' });
const studentId = (i) => 'SIM' + String(i).padStart(3, '0');
const call = (name, auth, data = {}) => handlers[name].run({ auth, data: { courseId: course, ...data } });
const cRef = db.doc('courses/' + course);
const controlRef = (id) => cRef.collection('platformQuizzes').doc(id);
const examRef = (id) => cRef.collection('zuvioExams').doc(id);
const getTeacher = (id) => call('quizTeacherGet', teacher, { sittingId: id });
const action = (id, quiz, action, extra = {}, auth = teacher) =>
  call('quizControl', auth, { sittingId: id, action, ctl: quiz.ctl, round: quiz.round, ...extra });
const examId = randomUUID();
const title = '合成小考';
const qItems = Array.from({ length: 20 }, (_, i) => ({ questionId: 'sample-' + i, unitId: unit, version: bank, optionOrder: ['a', 'b'] }));
const answers = Object.fromEntries(qItems.map((item) => [item.questionId, 'a']));
const seed = [
  [cRef, { teacherIds: [teacher.uid, teacher2.uid], rosterVersion: 2, features: { zuvioExams: true, zuvioMood: true },
    published: { classIds: [part, foreign, third, 'test'], units: [{ id: unit, title: '合成分類', bankVersion: bank }] } }],
  [db.doc('banks/' + [course, unit, bank].join('_')), { unitId: unit, version: bank, chunks: ['0'] }],
  [db.doc('banks/' + [course, unit, bank].join('_') + '/chunks/0'), { questions: qItems.map((it, i) => ({
    id: it.questionId, text: '合成題幹 ' + i,
    options: [{ id: 'a', text: '合成選項甲' }, { id: 'b', text: i === 0 ? '以上皆是' : '合成選項乙' }],
    explanation: '合成解析', answer: 'a',
  })) }],
  [db.doc('banks/' + [course, unit, bank].join('_') + '/grading/answers'), { answers }],
  ...Array.from({ length: 54 }, (_, i) => [db.doc('enrollments/' + course + '__' + student(i).email),
    { courseId: course, classId: part, studentId: studentId(i), uid: student(i).uid, email: student(i).email, name: '合成學生 ' + i, enabled: true }]),
  [db.doc('enrollments/' + course + '__' + student(0, foreign).email),
    { courseId: course, classId: foreign, studentId: 'SIM-foreign', uid: student(0, foreign).uid, email: student(0, foreign).email, name: '合成其他班級', enabled: true }],
  [db.doc('enrollments/' + course + '__' + student(0, third).email),
    { courseId: course, classId: third, studentId: 'SIM-third', uid: student(0, third).uid, email: student(0, third).email, name: '合成第三班級', enabled: true }],
  [db.doc('enrollments/' + course + '__' + student(0, 'test').email),
    { courseId: course, classId: 'test', studentId: 'SIM-test', uid: student(0, 'test').uid, email: student(0, 'test').email, name: '合成測試班學生', enabled: true }],
];
const env = await initializeTestEnvironment({
  projectId, firestore: { rules: fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
const token = (user) => ({ email: user.email, email_verified: true, firebase: { sign_in_provider: 'google.com' } });
const studentDb = env.authenticatedContext(student(0).uid, token(student(0))).firestore();
const otherDb = env.authenticatedContext(student(0, foreign).uid, token(student(0, foreign))).firestore();
const teacherDb = env.authenticatedContext(teacher.uid, { teacher: true }).firestore();
const strangerDb = env.authenticatedContext('teacher-other', { teacher: true }).firestore();
const signalPath = 'quizSignals/' + course + '_' + part;
const snapshots = [];
let stop;
async function createSitting(label) {
  return call('zuvioCreateSitting', teacher, { examId, label, date: '2026-11-25', classIds: [part], durationSeconds: 600 });
}
async function open(sitting) {
  const announced = await getTeacher(sitting.id);
  await action(sitting.id, announced.quiz, 'announce');
  const beforeOpen = await getTeacher(sitting.id);
  await action(sitting.id, beforeOpen.quiz, 'open');
}
function checkNoAnswers(view) {
  assert.equal(view.result, undefined);
  assert.ok(view.questions?.every((question) => !('answer' in question) && !('explanation' in question)));
}
async function burst(label, callOne) {
  const launched = performance.now();
  const sendTimes = [];
  const duration = [];
  const results = await Promise.allSettled(Array.from({ length: 54 }, async (_, i) => {
    const start = performance.now();
    sendTimes.push(start - launched);
    try { return await callOne(i); }
    finally { duration.push(performance.now() - start); }
  }));
  duration.sort((a, b) => a - b);
  const failures = results.filter((res) => res.status === 'rejected');
  console.log(JSON.stringify({ burst: label, count: 54, launchWindowMs: Math.round(Math.max(...sendTimes)),
    p95Ms: Math.round(duration[Math.ceil(duration.length * .95) - 1]), p99Ms: Math.round(duration[Math.ceil(duration.length * .99) - 1]),
    failures: failures.length }));
  if (failures.length) throw failures[0].reason;
  return results.map((row) => row.value);
}
try {
  await env.clearFirestore();
  const batch = db.batch();
  for (const [ref, row] of seed) batch.set(ref, row);
  await batch.commit();
  const args = { examId, title, answerMode: 'platform', score: 4, classIds: [part, foreign], items: qItems };
  assert.equal((await call('zuvioCreateExam', teacher, args)).csv, null);
  assert.equal((await call('zuvioCreateExam', teacher, args)).csv, null);
  await assert.rejects(call('zuvioCreateExam', teacher, { ...args, answerMode: 'zuvio' }));
  await assert.rejects(call('zuvioCreateExam', teacher, { ...args, examId: randomUUID(), classIds: [part, 'test'] }));
  const managed = await createSitting('同時作答');
  const id = managed.id;
  const monitorPath = controlRef(id).path + '/monitor/summary';
  const eventPath = controlRef(id).path + '/events';
  assert.equal((await assertSucceeds(getDoc(doc(studentDb, signalPath)))).exists(), false);
  stop = onSnapshot(doc(studentDb, signalPath), (snapshot) => snapshots.push(snapshot.data()?.state || 'missing'),
    (error) => snapshots.push(error.code));
  const countsBefore = { ...counts };
  const prepared = await getTeacher(id);
  const announcements = await Promise.allSettled([action(id, prepared.quiz, 'announce'), action(id, prepared.quiz, 'announce', {}, teacher2)]);
  assert.equal(announcements.filter((result) => result.status === 'fulfilled').length, 1);
  await assertSucceeds(getDoc(doc(studentDb, signalPath)));
  await assertFails(getDoc(doc(otherDb, signalPath)));
  await assertFails(getDoc(doc(studentDb, monitorPath)));
  await assertFails(getDoc(doc(strangerDb, monitorPath)));
  await assertSucceeds(getDoc(doc(teacherDb, monitorPath)));
  await assertFails(getDocs(query(collection(studentDb, eventPath), limit(80))));
  await assertSucceeds(getDocs(query(collection(teacherDb, eventPath), limit(80))));
  await assertSucceeds(getDocs(query(collection(teacherDb, eventPath), limit(500))));
  await assertFails(getDocs(query(collection(teacherDb, eventPath), limit(501))));
  await assertFails(setDoc(doc(studentDb, signalPath), { state: 'open' }));
  await assert.rejects(call('quizGet', student(0, foreign), { sittingId: id }), /未開放/);
  await assert.rejects(call('quizStart', student(0), { sittingId: id, round: 0 }));
  const announced = await getTeacher(id);
  assert.equal(announced.quiz.state, 'announced');
  await action(id, announced.quiz, 'open');
  await assert.rejects(call('zuvioDeleteResults', teacher, { examId, sittingId: id }));
  await assert.rejects(call('zuvioOpenMood', teacher, { examId, sittingId: id, durationMinutes: 10 }));
  const starts = await burst('start', (i) => call('quizStart', student(i), { sittingId: id, round: 0 }));
  assert.equal(new Set(starts.map((row) => row.deadline)).size, 1);
  assert.ok(new Set(starts.map((row) => row.questions.map((q) => q.id).join())).size > 1);
  starts.forEach((view) => {
    checkNoAnswers(view);
    assert.deepEqual(view.questions.find((q) => q.id === 'sample-0').options.map((o) => o.id), ['a', 'b']);
  });
  assert.deepEqual((await call('quizStart', student(0), { sittingId: id, round: 0 })).questions, starts[0].questions);
  let stage = await getTeacher(id);
  await action(id, stage.quiz, 'extendStudent', { studentId: studentId(0), seconds: 120 });
  assert.equal((await call('quizGet', student(0), { sittingId: id })).deadline, starts[0].deadline + 120000);
  assert.equal((await call('quizGet', student(1), { sittingId: id })).deadline, starts[1].deadline);
  let saveCount = 0;
  for (let seq = 1; seq <= 30; seq++) {
    await Promise.all(Array.from({ length: 54 }, async (_, i) => {
      const view = await call('quizSave', student(i), { sittingId: id, round: 0, seq, answers });
      assert.equal(view.savedSeq, seq);
      assert.equal(view.result, undefined);
      saveCount++;
    }));
  }
  assert.equal(saveCount, 1620);
  assert.equal((await call('quizSave', student(0), { sittingId: id, round: 0, seq: 29, answers: {} })).savedSeq, 30);
  await assert.rejects(call('quizSave', student(0), { sittingId: id, round: 0, seq: 31, answers: { 'sample-0': 'c' } }), /不屬於/);
  const visits = Array.from({ length: 54 }, () => randomUUID());
  for (let episode = 1; episode <= 3; episode++) {
    for (const kind of ['leave', 'return']) {
      await Promise.all(Array.from({ length: 54 }, (_, i) => call('quizLeave', student(i), {
        sittingId: id, round: 0, visit: visits[i], episode, kind, ...(kind === 'return' ? { seconds: 3 } : {}),
      })));
    }
  }
  await call('quizLeave', student(0), { sittingId: id, round: 0, visit: visits[0], episode: 1, kind: 'leave' });
  assert.equal((await controlRef(id).collection('events').get()).size, 324);
  const submissions = await burst('submit', (i) => call('quizSave', student(i), {
    sittingId: id, round: 0, seq: 31, answers, submit: true,
  }));
  assert.ok(submissions.every((view) => view.moodRequired && !view.result));
  const snapshot = (await controlRef(id).collection('monitor').doc('summary').get()).data();
  assert.equal(Object.values(snapshot.students).filter((row) => row.startedRound === 0 && row.submittedRound === 0).length, 54);
  stage = await getTeacher(id);
  const race = await Promise.allSettled([action(id, stage.quiz, 'end'), action(id, stage.quiz, 'extend', { seconds: 60 }, teacher2)]);
  assert.equal(race.filter((result) => result.status === 'fulfilled').length, 1);
  stage = await getTeacher(id);
  if (stage.quiz.state === 'open') await action(id, stage.quiz, 'end');
  const complete = await getTeacher(id);
  assert.equal(complete.quiz.state, 'released');
  assert.equal(complete.scores.length, 54);
  // #73：結束並公布後，教師仍讀得到本場全部切出紀錄（學生讀不到的規則測試見上方）
  assert.equal(complete.events.length, 324);
  assert.ok(complete.events.every((row, i, all) => i === 0 || all[i - 1].at <= row.at));
  assert.equal(complete.scores.find((row) => row.studentId === studentId(0)).extendedSeconds, 120);
  assert.ok(complete.scores.every((row) => row.score === 80));
  assert.equal((await call('quizGet', student(0), { sittingId: id })).result, undefined);
  await call('quizMood', student(0), { sittingId: id, mood: 'green_flow' });
  const released = await call('quizGet', student(0), { sittingId: id });
  assert.equal(released.result.score, 80);
  assert.equal(released.result.questions[0].id, starts[0].questions[0].id);
  assert.equal(released.result.questions[0].answer, 'a');
  const result = await call('zuvioReport', teacher, { examId, sittingIds: [id], classId: part });
  assert.equal(result.platformStats.maxScore, 80);
  assert.deepEqual(result.platformStats.bins.map(({ count }) => count), [0, 0, 0, 0, 0, 0, 0, 54]);
  assert.equal(result.platformStats.bins.at(-1).label, '70–80');
  assert.equal(result.platformStats.median, 80);
  const csv = await call('zuvioExportCsv', teacher, { examId, sittingIds: [id], classId: part, kind: 'itemAnalysis' });
  assert.ok(csv.csv);
  await assert.rejects(call('zuvioReport', teacher, { examId, sittingIds: [id], classId: foreign }));
  assert.ok(snapshots.includes('announced') && snapshots.includes('open') && snapshots.includes('released'));
  console.log(JSON.stringify({ scope: 'one 54-person sitting plus negative paths, checks and a report',
    adminReads: counts.reads - countsBefore.reads, adminWrites: counts.writes - countsBefore.writes,
    saveCalls: saveCount, leaveEvents: 324, resultRows: complete.scores.length, reconciliationDifferences: 0,
    studentSignalStates: [...new Set(snapshots)], directRulesReadsExcluded: true }));

  const repeat = await createSitting('同場補考');
  await open(repeat);
  await call('quizStart', student(0), { sittingId: repeat.id, round: 0 });
  await call('quizStart', student(1), { sittingId: repeat.id, round: 0 });
  await call('quizSave', student(0), { sittingId: repeat.id, round: 0, seq: 1, answers, submit: true });
  let current = await getTeacher(repeat.id);
  await controlRef(repeat.id).update({ deadline: Date.now() - 500, finalDeadline: Date.now() - 500 });
  await assert.rejects(call('quizSave', student(1), { sittingId: repeat.id, round: 0, seq: 1, answers }));
  await handlers.quizExpireDue.run({});
  current = await getTeacher(repeat.id);
  assert.equal(current.quiz.state, 'released');
  assert.equal(current.scores.length, 2);
  assert.equal(current.scores.find((row) => row.studentId === studentId(1)).score, 0);
  const auto = await call('quizGet', student(1), { sittingId: repeat.id });
  assert.equal(auto.moodRequired, true);
  assert.equal(auto.result, undefined);
  assert.equal((await call('quizRecentMood', student(1))).sittingId, repeat.id);
  const round0 = await examRef(examId).get();
  await assert.rejects(action(repeat.id, current.quiz, 'makeup', { studentIds: [studentId(0)] }), /未開始/);
  await action(repeat.id, current.quiz, 'makeup', { studentIds: [studentId(2)] });
  assert.equal((await call('quizRecentMood', student(1))).sittingId, repeat.id);
  await call('quizMood', student(1), { sittingId: repeat.id, mood: 'green_flow' });
  assert.equal((await call('quizRecentMood', student(1))).sittingId, null);
  await assert.rejects(call('quizStart', student(3), { sittingId: repeat.id, round: 1 }));
  await assert.rejects(call('quizSave', student(0), { sittingId: repeat.id, round: 0, seq: 2, answers, submit: true }), /輪次/);
  const makeup = await call('quizStart', student(2), { sittingId: repeat.id, round: 1 });
  assert.equal(makeup.round, 1);
  current = await getTeacher(repeat.id);
  assert.equal(current.quiz.deadline - current.quiz.openedAt, 7200 * 1000);
  const makeupSession = (await controlRef(repeat.id).collection('sessions').doc(studentId(2)).get()).data();
  assert.equal(makeup.deadline - makeupSession.startedAt, 600 * 1000);
  await call('quizSave', student(2), { sittingId: repeat.id, round: 1, seq: 1, answers, submit: true });
  await action(repeat.id, current.quiz, 'end');
  const round1 = await examRef(examId).get();
  const first = round0.data().sittings.find((row) => row.id === repeat.id).results;
  const second = round1.data().sittings.find((row) => row.id === repeat.id).results;
  assert.notEqual(first.gen, second.gen);
  assert.equal(first.revision + 1, second.revision);
  const after = await getTeacher(repeat.id);
  assert.equal(after.scores.length, 3);
  assert.equal(after.scores.find((row) => row.studentId === studentId(2)).makeup, 1);
  assert.equal(after.scores.find((row) => row.studentId === studentId(0)).score, 80);
  console.log('PASS board permissions, dose of concurrent control, timeout, one-round mood, stale save and makeup generation');

  // 第二段 Emulator 驗證：追加班級（保留建立冪等）、同卷三班批次建場（原子回滾＋重送冪等）、撤回公告訊號、刪除競態與隔離、測試班隔離與封存報表
  const added = await call('zuvioAddExamClasses', teacher, { examId, addClassIds: [third] });
  assert.deepEqual(added.classIds, [part, foreign, third]);
  await assert.rejects(call('zuvioAddExamClasses', teacher, { examId, addClassIds: ['test'] }), /分開/);
  assert.equal((await call('zuvioCreateExam', teacher, args)).examId, examId, '擴大適用班級後原建立重送仍冪等');

  const issueBatchTok = async (targetExamId) => (await call('zuvioIssueBatchToken', teacher, { examId: targetExamId })).requestId;
  const badBatchReq = await issueBatchTok(examId);
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, {
    examId, requestId: badBatchReq,
    items: [
      { classId: part, label: '失敗場A', date: '2026-12-07', durationSeconds: 600 },
      { classId: 'nonexistent', label: '失敗場B', date: '2026-12-07', durationSeconds: 600 },
    ],
  }));
  assert.equal((await call('zuvioGetExam', teacher, { examId })).summary.sittings.length, 2, '批次失敗不得留下部分場次');

  const batchReqId = await issueBatchTok(examId);
  const batchInput = {
    examId, requestId: batchReqId,
    items: [
      { classId: part, label: '三班甲', date: '2026-12-07', durationSeconds: 600 },
      { classId: foreign, label: '三班乙', date: '2026-12-08', durationSeconds: 990 },
      { classId: third, label: '三班丙', date: '2026-12-09', durationSeconds: 450 },
    ],
  };
  const batch1 = await call('zuvioCreateSittingBatch', teacher, batchInput);
  assert.equal(batch1.sittings.length, 3);
  assert.ok(batch1.sittings.every((s) => s.platformState === 'prepared'));
  const batchRetry = await call('zuvioCreateSittingBatch', teacher, batchInput);
  assert.equal(batchRetry.idempotent, true);
  assert.deepEqual(batchRetry.sittings.map((s) => s.id), batch1.sittings.map((s) => s.id));

  // 各班獨立公告、撤回只清該班訊號、刪除只影響該場次
  const [bOne, bTwo, bThree] = batch1.sittings;
  await action(bOne.id, (await getTeacher(bOne.id)).quiz, 'announce');
  await action(bTwo.id, (await getTeacher(bTwo.id)).quiz, 'announce');
  assert.equal((await assertSucceeds(getDoc(doc(studentDb, signalPath)))).data().sittingId, bOne.id);
  await action(bOne.id, (await getTeacher(bOne.id)).quiz, 'withdraw');
  assert.equal((await assertSucceeds(getDoc(doc(studentDb, signalPath)))).exists(), false);
  await assert.rejects(call('quizGet', student(0), { sittingId: bOne.id }), /撤回/);
  assert.equal((await assertSucceeds(getDoc(doc(otherDb, 'quizSignals/' + course + '_' + foreign)))).data().sittingId, bTwo.id);

  // 已公告場次不可直接刪；撤回後可刪，且「刪除 vs 公告」競態只一方勝出
  await assert.rejects(call('zuvioDeleteSitting', teacher, { examId, sittingId: bTwo.id }), /撤回/);
  await action(bTwo.id, (await getTeacher(bTwo.id)).quiz, 'withdraw');
  const raceDel = await Promise.allSettled([
    call('zuvioDeleteSitting', teacher, { examId, sittingId: bOne.id }),
    action(bOne.id, (await getTeacher(bOne.id)).quiz, 'announce'),
  ]);
  assert.equal(raceDel.filter((r) => r.status === 'fulfilled').length, 1);
  if (raceDel[1].status === 'fulfilled') {
    await action(bOne.id, (await getTeacher(bOne.id)).quiz, 'withdraw');
    await call('zuvioDeleteSitting', teacher, { examId, sittingId: bOne.id });
  }
  await call('zuvioDeleteSitting', teacher, { examId, sittingId: bTwo.id });
  await call('zuvioDeleteSitting', teacher, { examId, sittingId: bThree.id });
  // 歷史兩場 (id, repeat) 及成績依然完整
  const afterCleanup = await call('zuvioGetExam', teacher, { examId });
  assert.deepEqual(afterCleanup.summary.sittings.map((s) => s.id), [id, repeat.id]);
  assert.equal((await call('zuvioReport', teacher, { examId, sittingIds: [id], classId: part })).report.students, 54);

  // 測試班獨立開考，不與正式班混用
  const testExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: testExamId, title: '測試班誤建卷', answerMode: 'platform', score: 4, classIds: ['test'], items: qItems });
  const testReqId = await issueBatchTok(testExamId);
  const testBatchInput = {
    examId: testExamId, requestId: testReqId,
    items: [{ classId: 'test', label: 'test 場次', date: '2026-12-07', durationSeconds: 300 }],
  };
  await call('zuvioCreateSittingBatch', teacher, testBatchInput);
  const usageBeforeDel = (await call('zuvioPool', teacher, {})).usage[qItems[0].questionId].n;
  await call('zuvioDeleteExam', teacher, { examId: testExamId });
  await assert.rejects(call('zuvioGetExam', teacher, { examId: testExamId }), /找不到考卷/);
  assert.equal((await examRef(testExamId).collection('batchRequests').get()).size, 0);
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, testBatchInput), /找不到考卷/);
  assert.equal((await examRef(testExamId).get()).exists, false);
  assert.equal((await call('zuvioPool', teacher, {})).usage[qItems[0].questionId].n, usageBeforeDel - 1);

  // 阻擋 3 Emulator：三班批次刪單場後，原 requestId 重送拒絕，其餘兩場保留
  const ghostExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: ghostExamId, title: '批次單刪回歸卷', answerMode: 'platform', score: 4, classIds: [part, foreign, third], items: qItems });
  const ghostReqId = await issueBatchTok(ghostExamId);
  const ghostBatchInput = {
    examId: ghostExamId, requestId: ghostReqId,
    items: [
      { classId: part, label: '甲', date: '2026-12-08', durationSeconds: 600 },
      { classId: foreign, label: '乙', date: '2026-12-08', durationSeconds: 600 },
      { classId: third, label: '丙', date: '2026-12-08', durationSeconds: 600 },
    ],
  };
  const ghostCreated = await call('zuvioCreateSittingBatch', teacher, ghostBatchInput);
  assert.equal((await call('zuvioCreateSittingBatch', teacher, ghostBatchInput)).idempotent, true);
  await call('zuvioDeleteSitting', teacher, { examId: ghostExamId, sittingId: ghostCreated.sittings[0].id });
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, ghostBatchInput), /這批場次已被刪除或考卷已不存在/);
  assert.equal((await call('zuvioGetExam', teacher, { examId: ghostExamId })).summary.sittings.length, 2);
  await call('zuvioDeleteExam', teacher, { examId: ghostExamId });

  // 阻擋 2 Emulator：Zuvio 匯入預覽保護刪場與刪卷、可注入時鐘過期後一併移除、併發不留幽靈預覽
  const zuvioExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: zuvioExamId, title: '預覽保護Zuvio卷', answerMode: 'zuvio', score: 4, classIds: [part], items: qItems });
  const zs1 = await call('zuvioCreateSitting', teacher, { examId: zuvioExamId, label: 'Z1', date: '2026-12-08', classIds: [part] });
  const zView = (await call('zuvioGetExam', teacher, { examId: zuvioExamId })).view;
  const zParsed = parseZuvioMatrix(fakeZuvioExport(zView, [{ studentId: studentId(0), name: '合成0' }], () => 0));
  const zPv = await call('zuvioImportResults', teacher, { examId: zuvioExamId, sittingId: zs1.id, parsed: zParsed });
  assert.ok(zPv.previewId);
  await assert.rejects(call('zuvioDeleteSitting', teacher, { examId: zuvioExamId, sittingId: zs1.id }), /預覽/);
  await assert.rejects(call('zuvioDeleteExam', teacher, { examId: zuvioExamId }), /預覽/);
  clockNow += 16 * 60 * 1000;
  await call('zuvioDeleteSitting', teacher, { examId: zuvioExamId, sittingId: zs1.id });
  assert.equal((await examRef(zuvioExamId).collection('previews').doc(zPv.previewId).get()).exists, false);
  const zs2 = await call('zuvioCreateSitting', teacher, { examId: zuvioExamId, label: 'Z2', date: '2026-12-08', classIds: [part] });
  const zRace = await Promise.allSettled([
    call('zuvioImportResults', teacher, { examId: zuvioExamId, sittingId: zs2.id, parsed: zParsed }),
    call('zuvioDeleteSitting', teacher, { examId: zuvioExamId, sittingId: zs2.id }),
  ]);
  assert.equal(zRace.filter((r) => r.status === 'fulfilled').length, 1);
  if (zRace[0].status === 'fulfilled') {
    clockNow += 16 * 60 * 1000;
    await call('zuvioDeleteExam', teacher, { examId: zuvioExamId });
    await assert.rejects(call('zuvioImportResults', teacher, { examId: zuvioExamId, sittingId: zs2.id, parsed: zParsed, confirm: true, previewId: zRace[0].value.previewId }), /找不到考卷/);
  } else {
    await call('zuvioDeleteExam', teacher, { examId: zuvioExamId });
  }

  // 收據上限回歸：反覆建刪 35 次，batchRequests 不超過 30 筆且失效 requestId 不可重建
  const capExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: capExamId, title: '收據上限測試卷', answerMode: 'platform', score: 4, classIds: [part], items: qItems });
  let firstCapReqId = '';
  let lastCapReqId = '';
  for (let i = 0; i < 35; i++) {
    clockNow += 1000;
    const reqId = await issueBatchTok(capExamId);
    if (i === 0) firstCapReqId = reqId;
    lastCapReqId = reqId;
    const created = await call('zuvioCreateSittingBatch', teacher, {
      examId: capExamId, requestId: reqId,
      items: [{ classId: part, label: `循環${i}`, date: '2026-12-08', durationSeconds: 600 }],
    });
    await call('zuvioDeleteSitting', teacher, { examId: capExamId, sittingId: created.sittings[0].id });
  }
  const capBatchSnap = await examRef(capExamId).collection('batchRequests').get();
  assert.ok(capBatchSnap.size <= 30, `expected batchRequests <= 30, got ${capBatchSnap.size}`);
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: firstCapReqId,
    items: [{ classId: part, label: '循環0', date: '2026-12-08', durationSeconds: 600 }],
  }), /過期或失效/);
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: lastCapReqId,
    items: [{ classId: part, label: '循環34', date: '2026-12-08', durationSeconds: 600 }],
  }), /這批場次已被刪除或考卷已不存在/);
  // 7 天 TTL：有效期內可重送，超過 7 天清理前後皆拒收
  const ttlReqId = await issueBatchTok(capExamId);
  const ttlBatch = {
    examId: capExamId, requestId: ttlReqId,
    items: [{ classId: part, label: '期限場', date: '2026-12-08', durationSeconds: 600 }],
  };
  await call('zuvioCreateSittingBatch', teacher, ttlBatch);
  clockNow += 6 * 24 * 60 * 60 * 1000;
  assert.equal((await call('zuvioCreateSittingBatch', teacher, ttlBatch)).idempotent, true);
  clockNow += 2 * 24 * 60 * 60 * 1000;
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, ttlBatch), /過期或失效/);
  await call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: await issueBatchTok(capExamId),
    items: [{ classId: part, label: '觸發清理', date: '2026-12-08', durationSeconds: 600 }],
  });
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, ttlBatch), /過期或失效/);
  assert.equal((await call('zuvioGetExam', teacher, { examId: capExamId })).summary.sittings.length, 2);

  // 退休清單滿額溢出（仍在七天效期內）：validTok 退出最後一層紀錄後仍被拒絕且零寫入，並測延後首次建場清理
  const validTok = await issueBatchTok(capExamId);
  const validDel = await call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: validTok,
    items: [{ classId: part, label: '有效期內淘汰場', date: '2026-12-08', durationSeconds: 600 }],
  });
  await call('zuvioDeleteSitting', teacher, { examId: capExamId, sittingId: validDel.sittings[0].id });
  const retiredRef = examRef(capExamId).collection('batchMeta').doc('retired');
  const retiredSnap = await retiredRef.get();
  const prevEntries = retiredSnap.exists ? (retiredSnap.data()?.entries || []) : [];
  const filler = Array.from({ length: 1000 }, (_, idx) => ({ key: `emu_filler_${idx}`, seq: 1000 + idx }));
  await retiredRef.set({ cutoffSeq: retiredSnap.data()?.cutoffSeq || 0, entries: [...prevEntries, ...filler], updatedAt: clockNow });
  await db.doc(`courses/${course}/zuvioMeta/batchKey`).set({ seq: 2100 }, { merge: true });
  for (let i = 0; i < 31; i++) {
    clockNow += 1000;
    const c = await call('zuvioCreateSittingBatch', teacher, {
      examId: capExamId, requestId: await issueBatchTok(capExamId),
      items: [{ classId: part, label: `水位移_${i}`, date: '2026-12-08', durationSeconds: 600 }],
    });
    await call('zuvioDeleteSitting', teacher, { examId: capExamId, sittingId: c.sittings[0].id });
  }
  const retiredAfter = (await retiredRef.get()).data();
  assert.equal(retiredAfter.entries.length, 1000);
  const validSeq = Number(validTok.split('.')[1]);
  assert.ok(retiredAfter.cutoffSeq >= validSeq);
  const sittingsBefore = (await call('zuvioGetExam', teacher, { examId: capExamId })).summary.sittings.length;
  const ctrlsBefore = (await db.collection(`courses/${course}/platformQuizzes`).get()).size;
  const usageBefore = (await call('zuvioPool', teacher, {})).usage[qItems[0].questionId].n;
  await assert.rejects(call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: validTok,
    items: [{ classId: part, label: '有效期內淘汰場', date: '2026-12-08', durationSeconds: 600 }],
  }), /過期或失效/);
  assert.equal((await call('zuvioGetExam', teacher, { examId: capExamId })).summary.sittings.length, sittingsBefore);
  assert.equal((await db.collection(`courses/${course}/platformQuizzes`).get()).size, ctrlsBefore);
  assert.equal((await call('zuvioPool', teacher, {})).usage[qItems[0].questionId].n, usageBefore);

  // 延後首次建場：第 0 天簽發，第 6 天首次建場，第 7 天到期即依 expiresAt 清理
  const delayedTok = await issueBatchTok(capExamId);
  clockNow += 6 * 24 * 60 * 60 * 1000;
  await call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: delayedTok,
    items: [{ classId: part, label: '延後首次', date: '2026-12-08', durationSeconds: 600 }],
  });
  clockNow += 1 * 24 * 60 * 60 * 1000;
  await call('zuvioCreateSittingBatch', teacher, {
    examId: capExamId, requestId: await issueBatchTok(capExamId),
    items: [{ classId: part, label: '到期清理', date: '2026-12-08', durationSeconds: 600 }],
  });
  const remReceipts = (await examRef(capExamId).collection('batchRequests').get()).docs.map((d) => d.data().requestId);
  assert.equal(remReceipts.includes(delayedTok), false);
  await call('zuvioDeleteExam', teacher, { examId: capExamId });

  // 封存與還原＋舊報表可讀
  await call('zuvioArchiveExam', teacher, { examId, archived: true });
  assert.equal((await call('zuvioListExams', teacher, {})).length, 0);
  assert.equal((await call('zuvioListExams', teacher, { includeArchived: true })).length, 1);
  assert.equal((await call('zuvioReport', teacher, { examId, sittingIds: [id], classId: part })).report.students, 54);
  await call('zuvioArchiveExam', teacher, { examId, archived: false });
  assert.equal((await call('zuvioListExams', teacher, {})).length, 1);

  // 交易內使用證據保護：moodResponses 存在且 moodState 切走後，刪場與刪卷皆須在交易內拒絕
  const moodExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: moodExamId, title: '情緒交易保護卷', answerMode: 'zuvio', score: 4, classIds: [part], items: qItems });
  const ms1 = await call('zuvioCreateSitting', teacher, { examId: moodExamId, label: 'M1', date: '2026-12-08', classIds: [part] });
  await examRef(moodExamId).collection('moods').doc(ms1.id).collection('responses').doc('u-mood-0').set({
    uid: 'u-mood-0', studentId: studentId(0), classId: part, mood: 'calm', submittedAt: clockNow,
  });
  await assert.rejects(call('zuvioDeleteSitting', teacher, { examId: moodExamId, sittingId: ms1.id }), /已有作答或情緒紀錄/);
  await assert.rejects(call('zuvioDeleteExam', teacher, { examId: moodExamId }), /已有情緒簽到紀錄/);

  // 報表寫考前快取與刪單場／刪整卷併發：刪除勝出時不留孤立 prep 快取
  for (const mode of ['deleteSitting', 'deleteExam']) {
    const prepExamId = randomUUID();
    await call('zuvioCreateExam', teacher, { examId: prepExamId, title: `快取併發_${mode}`, answerMode: 'zuvio', score: 4, classIds: [part], items: qItems });
    const sp = await call('zuvioCreateSitting', teacher, { examId: prepExamId, label: 'P1', date: '2026-12-08', classIds: [part], startsAt: clockNow - 1000 });
    await Promise.allSettled([
      call('zuvioReport', teacher, { examId: prepExamId, sittingIds: [sp.id], classId: part, threshold: 80 }),
      mode === 'deleteSitting'
        ? call('zuvioDeleteSitting', teacher, { examId: prepExamId, sittingId: sp.id })
        : call('zuvioDeleteExam', teacher, { examId: prepExamId }),
    ]);
    const exSnap = await examRef(prepExamId).get();
    const sittingStillThere = exSnap.exists && (exSnap.data()?.sittings || []).some((s) => s.id === sp.id);
    if (!sittingStillThere) {
      assert.equal((await examRef(prepExamId).collection('prep').doc(sp.id).get()).exists, false, `${mode}: 刪除後不應殘留 prep 快取`);
    }
  }
  console.log('PASS phase-2 emulator checks: 3-class batch, add classes, withdraw, delete race, test isolation, archive restore');

  // 第三段 Emulator 驗證（1.18.0 試務中心＋單一視窗）：
  // 1) 同班 3 場同時開補考＋補考期間開全班正式場；一人補多份（自選順序、作答鎖、個人計時、斷線重整續答、單一視窗拒絕舊視窗）；
  // 2) 全部交卷自動結算並移出收件匣；教師中途結束釋放作答鎖；開放時段到期與 quizExpireDue 自動收卷；
  // 3) firestore.rules：quizInbox/{email} 與 presence/{uid} 僅本人可讀，他人與寫入一律拒。
  const ecExamId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: ecExamId, title: '試務中心補考回歸卷', answerMode: 'platform', score: 5, classIds: [part], items: qItems });
  const ecSittings = [];
  for (let idx = 0; idx < 4; idx++) {
    ecSittings.push(await call('zuvioCreateSitting', teacher, {
      examId: ecExamId, label: `EC場${idx + 1}`, date: `2026-12-1${idx + 1}`, classIds: [part], durationSeconds: 600,
    }));
  }
  const [ec1, ec2, ec3, ecFormal] = ecSittings;
  // 前 3 場正式考結算：SIM010 缺考 ec1/ec2/ec3，SIM011 缺考 ec1/ec3，SIM012 缺考 ec3；其餘全班（以 SIM000–SIM005 代表已考）作答交卷
  for (const s of [ec1, ec2, ec3]) {
    await open(s);
    for (let i = 0; i <= 5; i++) {
      await call('quizStart', student(i), { sittingId: s.id, round: 0 });
      await call('quizSave', student(i), { sittingId: s.id, round: 0, seq: 1, answers, submit: true });
    }
    await action(s.id, (await getTeacher(s.id)).quiz, 'end');
  }
  // 同時開啟 3 場補考
  const mkRes = await call('examCenterMakeup', teacher, {
    windowSeconds: 3600,
    groups: [
      { sittingId: ec1.id, studentIds: [studentId(10), studentId(11)] },
      { sittingId: ec2.id, studentIds: [studentId(10)] },
      { sittingId: ec3.id, studentIds: [studentId(10), studentId(11), studentId(12)] },
    ],
  });
  assert.deepEqual(mkRes.results.map((r) => r.ok), [true, true, true]);
  // 補考期間同時開全班第 4 場正式場（不互相阻擋）
  await open(ecFormal);
  assert.equal((await assertSucceeds(getDoc(doc(studentDb, signalPath)))).data().sittingId, ecFormal.id);

  // firestore.rules 檢查：quizInbox/{email} 與 presence/{uid} 僅本人可讀，他人與寫入皆拒
  const inboxPath0 = `courses/${course}/quizInbox/${student(0).email}`;
  const inboxPath10 = `courses/${course}/quizInbox/${student(10).email}`;
  const student10Db = env.authenticatedContext(student(10).uid, token(student(10))).firestore();
  await assertSucceeds(getDoc(doc(student10Db, inboxPath10)));
  await assertFails(getDoc(doc(studentDb, inboxPath10)));
  await assertFails(getDoc(doc(teacherDb, inboxPath10)));
  await assertFails(setDoc(doc(student10Db, inboxPath10), { items: {} }));
  await assertFails(getDocs(query(collection(student10Db, `courses/${course}/quizInbox`), limit(10))));
  await db.doc(`presence/${student(10).uid}`).set({ windowId: 'winInit1234', since: 1000, courseId: course });
  await assertSucceeds(getDoc(doc(student10Db, `presence/${student(10).uid}`)));
  await assertFails(getDoc(doc(studentDb, `presence/${student(10).uid}`)));
  await assertFails(getDoc(doc(teacherDb, `presence/${student(10).uid}`)));
  await assertFails(setDoc(doc(student10Db, `presence/${student(10).uid}`), { windowId: 'hack12345', since: 9999 }));
  await assertFails(getDocs(query(collection(student10Db, 'presence'), limit(10))));

  // 一人補多份（SIM010 自選先補 ec2），作答鎖阻擋同時開 ec1，斷線重整續答＋單一視窗比對
  const winOld = { id: 'winOldAAAA', since: 1000 };
  const winNew = { id: 'winNewBBBB', since: 2000 };
  const startEc2 = await call('quizStart', student(10), { sittingId: ec2.id, round: 1, window: winOld });
  await assert.rejects(call('quizStart', student(10), { sittingId: ec1.id, round: 1, window: winOld }), /正在作答/);
  const partialAns = { [startEc2.questions[0].id]: startEc2.questions[0].options[0].id };
  await call('quizSave', student(10), { sittingId: ec2.id, round: 1, seq: 1, answers: partialAns, window: winOld });
  // 模擬斷線重整續答並切換新視窗 winNew
  const resumeEc2 = await call('quizStart', student(10), { sittingId: ec2.id, round: 1, window: winNew });
  assert.deepEqual(resumeEc2.questions.map((q) => q.id), startEc2.questions.map((q) => q.id));
  assert.deepEqual(resumeEc2.session.answers, partialAns);
  await assert.rejects(call('quizSave', student(10), { sittingId: ec2.id, round: 1, seq: 2, answers, window: winOld }), /其他視窗/);
  await call('quizSave', student(10), { sittingId: ec2.id, round: 1, seq: 2, answers, submit: true, window: winNew });
  // SIM010 是 ec2 唯一補考者，交卷後自動結算並移出個人收件匣、釋放作答鎖
  assert.equal((await getTeacher(ec2.id)).quiz.state, 'released');
  assert.equal((await db.doc(`courses/${course}/quizLocks/${studentId(10)}`).get()).exists, false);
  const inboxAfterEc2 = (await db.doc(inboxPath10).get()).data();
  assert.equal(Boolean(inboxAfterEc2?.items?.[ec2.id]), false);
  assert.equal(Boolean(inboxAfterEc2?.items?.[ec1.id]), true);

  // 鎖釋放後 SIM010 開 ec1；教師中途結束 ec1 應立即釋放 SIM010 的作答鎖，使其能立即開 ec3
  const startEc1 = await call('quizStart', student(10), { sittingId: ec1.id, round: 1, window: winNew });
  const ec1Session = (await controlRef(ec1.id).collection('sessions').doc(studentId(10)).get()).data();
  assert.equal(startEc1.deadline - ec1Session.startedAt, 600 * 1000);
  await action(ec1.id, (await getTeacher(ec1.id)).quiz, 'end');
  assert.equal((await getTeacher(ec1.id)).quiz.state, 'released');
  assert.equal((await db.doc(`courses/${course}/quizLocks/${studentId(10)}`).get()).exists, false, '教師中途結束應釋放作答鎖');

  // SIM010 與 SIM011 測試開放時段到期＋quizExpireDue 自動收卷（SIM012 未開始者逾期被拒）
  await call('quizStart', student(10), { sittingId: ec3.id, round: 1, window: winNew });
  await call('quizStart', student(11), { sittingId: ec3.id, round: 1 });
  await controlRef(ec3.id).update({ deadline: Date.now() - 1000 });
  await assert.rejects(call('quizStart', student(12), { sittingId: ec3.id, round: 1 }), /停止接受作答/);
  await controlRef(ec3.id).update({ finalDeadline: Date.now() - 500 });
  await handlers.quizExpireDue.run({});
  assert.equal((await getTeacher(ec3.id)).quiz.state, 'released');
  assert.equal((await db.doc(`courses/${course}/quizLocks/${studentId(10)}`).get()).exists, false, '到期自動收卷應釋放作答鎖');
  assert.equal((await db.doc(`courses/${course}/quizLocks/${studentId(11)}`).get()).exists, false);
  // 結尾清理 ecFormal（避免影響後續狀態）
  await action(ecFormal.id, (await getTeacher(ecFormal.id)).quiz, 'end');
  console.log('PASS phase-3 emulator checks: 1.18.0 multi-makeup, formal-during-makeup, locks, personal timing, resume, singleWindow, expireDue, rules');
} finally {
  stop?.();
  await env.cleanup();
  await db.terminate();
  await deleteApp(app);
}
