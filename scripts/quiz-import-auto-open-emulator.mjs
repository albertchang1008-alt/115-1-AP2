// 匯入考卷＋時間一到自動開放：端到端驗證（只在本機模擬器，全為合成資料）。執行：npm run quiz:import-auto-open
// 用調快的時鐘走完 60 分鐘；排定之後不再有任何教師操作，也不讀教師頁面。
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const realNow = Date.now.bind(Date);
let ahead = 0;
Date.now = () => realNow() + ahead;
const { call: rawCall, close, cRef, db, enroll, handlers, quizRef, seed, student, studentId, teacher } = await import('./lib/quiz-auto-open-env.mjs');
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { parseExamRows, TEMPLATE_HEADERS } = require('./lib/shared/examImport.js');

const MIN = 60_000;
const COUNT = 50;
const goto = (at) => { ahead += Math.max(0, at - Date.now()); };
let teacherLocked = false;
const call = (name, auth, data) => {
  assert.ok(!(teacherLocked && auth.uid === teacher.uid), '排定後不應再有教師操作：' + name);
  return rawCall(name, auth, data);
};
const tick = () => handlers.quizExpireDue.run({});
const stored = async (id) => (await quizRef(id).get()).data();

// 與老師上傳的檔案同一個入口：表頭＋50 題單選
const rows = [TEMPLATE_HEADERS, ...Array.from({ length: COUNT }, (_, i) =>
  [String(i + 1), '', `合成匯入題 ${i + 1}`, `甲${i + 1}`, `乙${i + 1}`, `丙${i + 1}`, `丁${i + 1}`, 'ABCD'[i % 4], `合成解析 ${i + 1}`])];
const { questions, errors } = parseExamRows(rows);
assert.deepEqual(errors, []);
assert.equal(questions.length, COUNT);

async function schedule(classId, keepOptionOrder) {
  teacherLocked = false;
  const examId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId, title: '合成匯入卷', score: 2, classIds: [classId], answerMode: 'platform',
    questions, keepQuestionOrder: true, keepOptionOrder });
  const s = await call('zuvioCreateSitting', teacher, { examId, label: '第1次', date: '2026-12-29', classIds: [classId], durationSeconds: 3600 });
  const opensAt = Date.now() + 30 * MIN;
  await call('quizControl', teacher, { sittingId: s.id, action: 'announce', ctl: 0, round: 0, opensAt });
  teacherLocked = true;
  return { id: s.id, examId, opensAt };
}
const right = (view, upto) => Object.fromEntries(view.questions.slice(0, upto).map((q) => {
  const n = Number(q.text.match(/\d+$/)[0]) - 1;
  return [q.id, q.options.find((o) => o.text === '甲乙丙丁'[n % 4] + (n + 1)).id];
}));
const get = (u, id) => call('quizGet', u, { sittingId: id });
const start = (u, id) => call('quizStart', u, { sittingId: id, round: 0 });

const cases = {
  async 'one student: opens on time, file order kept, unsubmitted answers are collected and graded after 60 minutes'() {
    const me = student('solo', 0);
    const { id, examId, opensAt } = await schedule('solo', true);
    goto(opensAt - 3000);
    await tick();
    assert.ok(!JSON.stringify(await get(me, id)).includes('合成匯入題'), '開放前不可看到題目');
    await assert.rejects(start(me, id), /尚未到開放時間/);
    goto(opensAt);
    const view = await start(me, id);
    assert.equal(view.deadline, opensAt + 60 * MIN);
    assert.deepEqual(view.questions.map((q) => q.text), questions.map((q) => q.text), '題目照檔案順序');
    assert.deepEqual(view.questions.map((q) => q.options.map((o) => o.text)), questions.map((q) => q.options), '選項照檔案順序');
    assert.ok(!JSON.stringify(view).includes('合成解析'));
    await tick();
    goto(opensAt + 59 * MIN);
    await tick();
    assert.equal((await stored(id)).state, 'open', '未到截止不可收卷');
    await call('quizSave', me, { sittingId: id, round: 0, seq: 1, answers: right(view, 40) });
    goto(opensAt + 60 * MIN + 1000);
    await assert.rejects(call('quizSave', me, { sittingId: id, round: 0, seq: 2, answers: right(view, 50), submit: true }), /作答時間已到/);
    await tick();
    assert.equal((await stored(id)).state, 'released');
    await call('quizMood', me, { sittingId: id, mood: 'green_flow' });
    const { result } = await get(me, id);
    assert.deepEqual([result.score, result.max, result.correct], [80, 100, 40]);
    const row = (await cRef.collection('zuvioExams').doc(examId).get()).data().sittings[0];
    assert.equal(row.platformState, 'released');
    assert.equal(row.startsAt, opensAt);
    assert.deepEqual([row.results.matched, row.results.average], [1, 80]);
  },
  async 'student added after the announcement can take it; shuffled options are still graded correctly'() {
    const { id, opensAt } = await schedule('join', false);
    await enroll('join', 1);
    goto(opensAt + 2000);
    const [a, b] = await Promise.all([start(student('join', 0), id), start(student('join', 1), id)]);
    assert.equal(b.questions.length, COUNT);
    assert.deepEqual(b.questions.map((q) => q.text), questions.map((q) => q.text));
    assert.ok(b.questions.some((q, i) => q.options[0].text !== questions[i].options[0]), '選項應打亂');
    assert.equal(a.deadline, b.deadline);
    await call('quizSave', student('join', 1), { sittingId: id, round: 0, seq: 1, answers: right(b, 50), submit: true });
    await tick();
    const roster = (await quizRef(id).collection('private').doc('roster').get()).data().ids;
    assert.ok(roster.includes(studentId('join', 1)));
    goto(opensAt + 60 * MIN + 1000);
    await tick();
    await call('quizMood', student('join', 1), { sittingId: id, mood: 'green_flow' });
    assert.equal((await get(student('join', 1), id)).result.score, 100);
  },
  async 'nobody presses start: scheduler opens, a late student keeps the same deadline, then it closes'() {
    const { id, opensAt } = await schedule('idle', true);
    goto(opensAt + 45_000);
    await tick();
    const quiz = await stored(id);
    assert.deepEqual([quiz.state, quiz.openedAt, quiz.deadline], ['open', opensAt, opensAt + 60 * MIN]);
    assert.equal((await db.doc('quizSignals/auto-open-fixture_idle').get()).data().state, 'open');
    goto(opensAt + 10 * MIN);
    assert.equal((await start(student('idle', 0), id)).deadline, opensAt + 60 * MIN);
    goto(opensAt + 60 * MIN + 1000);
    await tick();
    assert.equal((await stored(id)).state, 'released');
  },
};
let failed = 0;
try {
  await seed(['solo', 'join', 'idle'], () => 1);
  // 「只考試」的班級：沒有任何單元
  const course = (await cRef.get()).data();
  await cRef.update({ published: { ...course.published, classUnits: { solo: [], join: [], idle: [] } } });
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); console.log('PASS', name); } catch (error) { failed++; console.log('FAIL', name, '\n', error.stack); }
  }
} finally { teacherLocked = false; await close(); }
if (failed) process.exitCode = 1;
