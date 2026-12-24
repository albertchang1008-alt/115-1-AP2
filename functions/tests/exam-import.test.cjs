const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupPlatform, uuid } = require('./helpers/zuvio-memory.cjs');
const { cellView } = require('../lib/shared/examCenter.js');

const student = { uid: 'u1', teacher: false, studentId: 'T001', classId: '甲', email: 's1@ctcn.edu.tw' };
const questions = Array.from({ length: 45 }, (_, i) => ({
  passage: i < 5 ? '合成情境' : '', ...(i < 5 ? { scene: i < 3 ? 0 : 1 } : {}), text: '合成題' + (i + 1), options: i < 5 ? ['對', '錯'] : ['甲', '乙', '丙', '丁'],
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
  assert.equal(paper.questions[0].text, '【情境】合成情境\n\n合成題1');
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

test('固定選項順序與打亂題目順序各自生效；情境題不參與打亂', async () => {
  const f = setupPlatform();
  await f.call('zuvioCreateExam', f.T, input(2, { keepQuestionOrder: false, keepOptionOrder: true }));
  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(2), label: '第1次', date: '2026-12-29', classIds: ['甲'], durationSeconds: 3000 });
  await control(f, s.id, 'announce');
  await control(f, s.id, 'open');
  const paper = await f.call('quizStart', student, { sittingId: s.id, round: 0 });
  assert.notDeepEqual(paper.questions.map((q) => q.id), [...paper.questions.map((q) => q.id)].sort());
  const ids = paper.questions.map((q) => q.id), sorted = [...ids].sort();
  assert.deepEqual(ids.slice(0, 5), sorted.slice(0, 5), '情境題留在原位');
  assert.equal(new Set(ids).size, 45);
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

const image = (scene, fill = 'AAAA') => ({ scene, data: '/9j/' + fill.repeat(50), width: 320, height: 200 });
test('情境圖片：開放前與別人拿不到，作答中與公布後看得到，刪卷一起刪', async () => {
  const f = setupPlatform();
  await assert.rejects(f.call('zuvioCreateExam', f.T, input(3, { images: [image(7)] })), /沒有對應的情境/);
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...input(3), questions: undefined, items: [], images: [image(0)] }), /匯入題目/);
  await f.call('zuvioCreateExam', f.T, input(3, { images: [image(0)] }));
  const { view } = await f.call('zuvioGetExam', f.T, { examId: uuid(3) });
  const { scene } = view.items[0];
  assert.deepEqual({ ...scene.image, id: '' }, { id: '', width: 320, height: 200 });
  assert.deepEqual(view.items[2].scene, scene, '同組共用');
  assert.deepEqual(view.items[3].scene, { group: 1 });
  assert.ok(!JSON.stringify(view).includes('/9j/'), '考卷內容不夾帶圖檔');
  assert.equal((await f.call('zuvioExamImage', f.T, { examId: uuid(3), image: scene.image.id })).data, image(0).data);
  await assert.rejects(f.call('zuvioExamImage', student, { examId: uuid(3), image: scene.image.id }));

  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(3), label: '第1次', date: '2026-12-29', classIds: ['甲'], durationSeconds: 3000 });
  const get = (who, id = scene.image.id) => f.call('quizImage', who, { sittingId: s.id, image: id });
  await control(f, s.id, 'announce');
  await assert.rejects(get(student), /不能看/);
  await control(f, s.id, 'open');
  await assert.rejects(get(student), /不能看/, '還沒按開始');
  const paper = await f.call('quizStart', student, { sittingId: s.id, round: 0 });
  assert.deepEqual(paper.questions[1].scene, scene);
  assert.equal((await get(student)).data, image(0).data);
  await assert.rejects(get(student, 'nope'), /不能看/);
  await assert.rejects(get({ uid: 'u2', teacher: false, studentId: 'T021', classId: '乙', email: 's21@ctcn.edu.tw' }));
  await f.call('quizSave', student, { sittingId: s.id, round: 0, seq: 1, answers: {}, submit: true });
  await assert.rejects(get(student), /不能看/, '交卷後、公布前');
  await control(f, s.id, 'end');
  assert.deepEqual((await f.call('quizGet', student, { sittingId: s.id })).result.questions[0].scene, scene);
  assert.equal((await get(student)).data, image(0).data);

  await f.call('zuvioCreateExam', f.T, input(4, { images: [image(0), image(1, 'BBBB')] }));
  assert.equal(bankKeys(f, 4).filter((k) => k.includes('/images/')).length, 2);
  await f.call('zuvioDeleteExam', f.T, { examId: uuid(4) });
  assert.deepEqual(bankKeys(f, 4), []);
});

test('重送同一份含圖考卷不會重複建立；換圖視為不同內容', async () => {
  const f = setupPlatform();
  await f.call('zuvioCreateExam', f.T, input(5, { images: [image(0)] }));
  await f.call('zuvioCreateExam', f.T, input(5, { images: [image(0)] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, input(5, { images: [image(0, 'CCCC')] })), /已被使用/);
});

test('夾在中間的情境題組固定位置，前後的題目互相打亂', async () => {
  const f = setupPlatform();
  const qs = questions.slice(0, 20).map((q, i) => ({ ...q, passage: i >= 8 && i < 11 ? '合成情境' : '', scene: i >= 8 && i < 11 ? 0 : undefined })).map(({ scene, ...q }) => (scene === undefined ? q : { ...q, scene }));
  await f.call('zuvioCreateExam', f.T, input(6, { questions: qs, keepQuestionOrder: false }));
  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(6), label: '第1次', date: '2026-12-29', classIds: ['甲'], durationSeconds: 3000 });
  await control(f, s.id, 'announce');
  await control(f, s.id, 'open');
  const seen = new Set();
  for (let i = 1; i <= 4; i++) {
    const who = { uid: 'u' + i, teacher: false, studentId: 'T00' + i, classId: '甲', email: `s${i}@ctcn.edu.tw` };
    const nos = (await f.call('quizStart', who, { sittingId: s.id, round: 0 })).questions.map((q) => Number(q.id.slice(-3)));
    assert.deepEqual(nos.slice(8, 11), [9, 10, 11]);
    assert.deepEqual([...nos].sort((a, b) => a - b), Array.from({ length: 20 }, (_, k) => k + 1));
    seen.add(nos.join());
  }
  assert.equal(seen.size, 4, '每位學生順序不同');
});
