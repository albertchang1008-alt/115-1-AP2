const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupPlatform, uuid } = require('./helpers/zuvio-memory.cjs');
const { cellView } = require('../lib/shared/examCenter.js');

const student = { uid: 'u1', teacher: false, studentId: 'T001', classId: '甲', email: 's1@ctcn.edu.tw' };
const questions = Array.from({ length: 45 }, (_, i) => ({
  passage: i < 5 ? '合成前文' : '', text: '合成題' + (i + 1), options: i < 5 ? ['對', '錯'] : ['甲', '乙', '丙', '丁'],
  answer: i % 2, explanation: '解析' + (i + 1),
}));
const input = (n, extra = {}) => ({
  examId: uuid(n), title: '匯入卷', score: 2, classIds: ['甲'], answerMode: 'platform', questions, keepQuestionOrder: true, keepOptionOrder: false, ...extra,
});
const bankKeys = (f, n) => [...f.db.data.keys()].filter((k) => k.startsWith('banks/C_csv-' + uuid(n)));
async function control(f, sittingId, action) {
  const { quiz } = await f.call('quizTeacherGet', f.T, { sittingId });
  return f.call('quizControl', f.T, { sittingId, action, ctl: quiz.ctl, round: quiz.round });
}

test('匯入成卷 → 開考 → 批改 → 報表與成績總表；不進題庫抽題', async () => {
  const f = setupPlatform();
  await f.call('zuvioCreateExam', f.T, input(1));
  const { view, summary, csv } = await f.call('zuvioGetExam', f.T, { examId: uuid(1) });
  assert.equal(view.items.length, 45);
  assert.equal(summary.source, 'import');
  assert.equal(csv, null);
  const pool = await f.call('zuvioPool', f.T, {});
  assert.ok(!pool.entries.some((e) => e.unitId.startsWith('csv-')));

  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: '第1次', date: '2026-12-29', classIds: ['甲'], durationSeconds: 3000 });
  await control(f, s.id, 'announce');
  await control(f, s.id, 'open');
  const paper = await f.call('quizStart', student, { sittingId: s.id, round: 0 });
  assert.deepEqual(paper.questions.map((q) => q.text), view.items.map((q) => q.text), '照檔案順序');
  assert.equal(paper.questions[0].text, '【前文】合成前文\n\n合成題1');
  for (const q of paper.questions.slice(0, 5)) assert.deepEqual(q.options.map((o) => o.text), ['對', '錯']);
  assert.ok(paper.questions.slice(5).some((q) => q.options[0].text !== '甲'), '選項有打亂');
  assert.ok(!JSON.stringify(paper).includes('解析1'), '作答中看不到解析');
  assert.ok(paper.questions.every((q) => !('answer' in q)), '作答中看不到正解');
  // 前 40 題答對、後 5 題答錯
  const answers = Object.fromEntries(view.items.map((q, i) => [q.questionId, i < 40 ? q.answer : 'c']));
  await f.call('quizSave', student, { sittingId: s.id, round: 0, seq: 1, answers, submit: true });
  await control(f, s.id, 'end');
  const done = await f.call('quizGet', student, { sittingId: s.id });
  assert.equal(done.result.score, 80);
  assert.equal(done.result.max, 90);
  const { report } = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [s.id] });
  assert.deepEqual(report.subunits.map((u) => u.title), ['匯入題目']);
  const center = await f.call('examCenterSummary', f.T, { classId: '甲' });
  assert.equal(cellView(center.summary, 'T001', s.id).kind, 'done');
  await assert.rejects(f.call('zuvioDeleteExam', f.T, { examId: uuid(1) }), /不能刪除/);
  assert.ok(bankKeys(f, 1).length, '有成績的考卷題目要留著');
});

test('固定選項順序與打亂題目順序各自生效', async () => {
  const f = setupPlatform();
  await f.call('zuvioCreateExam', f.T, input(2, { keepQuestionOrder: false, keepOptionOrder: true }));
  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(2), label: '第1次', date: '2026-12-29', classIds: ['甲'], durationSeconds: 3000 });
  await control(f, s.id, 'announce');
  await control(f, s.id, 'open');
  const paper = await f.call('quizStart', student, { sittingId: s.id, round: 0 });
  assert.notDeepEqual(paper.questions.map((q) => q.id), [...paper.questions.map((q) => q.id)].sort());
  assert.ok(paper.questions.every((q) => q.options.map((o) => o.id).join('') === 'abcd'.slice(0, q.options.length)));
});

test('重送不重複建立；不同內容不能覆蓋；刪除考卷連題目一起刪', async () => {
  const f = setupPlatform();
  await f.call('zuvioCreateExam', f.T, input(3));
  const before = bankKeys(f, 3).length;
  assert.equal(before, 5); // 3 份題目分段、清單、正解
  await f.call('zuvioCreateExam', f.T, input(3));
  assert.equal(bankKeys(f, 3).length, before);
  await assert.rejects(f.call('zuvioCreateExam', f.T, input(3, { questions: questions.slice(0, 3) })), /已被使用/);
  assert.equal(bankKeys(f, 3).length, before, '被拒絕時不留下題目');
  // 追加班級不受次單元可見性限制，仍須是已發布班級、不可混測試班
  assert.deepEqual((await f.call('zuvioAddExamClasses', f.T, { examId: uuid(3), addClassIds: ['丙'] })).added, ['丙']);
  await assert.rejects(f.call('zuvioAddExamClasses', f.T, { examId: uuid(3), addClassIds: ['test'] }));
  await f.call('zuvioDeleteExam', f.T, { examId: uuid(3) });
  assert.equal(bankKeys(f, 3).length, 0);
});

test('拒絕：學生、混用題庫題、Zuvio 模式、壞內容、非發布班級、題庫卷帶順序設定', async () => {
  const f = setupPlatform();
  await assert.rejects(f.call('zuvioCreateExam', student, input(4)));
  for (const extra of [{ items: [] }, { answerMode: 'zuvio' }, { questions: [] }, { questions: [{ ...questions[0], answer: 9 }] },
    { classIds: ['丁'] }, { classIds: ['甲', 'test'] }, { keepQuestionOrder: 'yes' }])
    await assert.rejects(f.call('zuvioCreateExam', f.T, input(4, extra)), JSON.stringify(Object.keys(extra)));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...input(4), questions: undefined, items: [{}] }), /只有匯入題目/);
  assert.equal(bankKeys(f, 4).length, 0);
});
