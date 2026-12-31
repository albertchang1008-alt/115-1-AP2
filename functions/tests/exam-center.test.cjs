const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupPlatform, uuid } = require('./helpers/zuvio-memory.cjs');
const { buildExportSheets, cellView } = require('../lib/shared/examCenter.js');
const { taipeiDate } = require('../lib/shared/attendance.js');

const pad = (i) => String(i).padStart(3, '0');
const S = (i) => ({ uid: 'u' + i, teacher: false, studentId: 'T' + pad(i), classId: '甲', email: `s${i}@ctcn.edu.tw` });

async function platformExam(f, n = 50, count = 3) {
  const pool = await f.call('zuvioPool', f.T, {});
  const items = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 2)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const examId = uuid(n);
  await f.call('zuvioCreateExam', f.T, { examId, title: '呼吸小考', score: 5, classIds: ['甲'], items, answerMode: 'platform' });
  const sittings = [];
  for (let i = 0; i < count; i++) sittings.push(await f.call('zuvioCreateSitting', f.T, {
    examId, label: '第' + (i + 1) + '次', date: '2026-12-0' + (i + 1), classIds: ['甲'], durationSeconds: 300,
  }));
  return { examId, sittings };
}

async function control(f, sittingId, action, extra = {}) {
  const before = Date.now();
  const res = await f.call('quizTeacherGet', f.T, { sittingId });
  const after = Date.now();
  assert.equal(typeof res.serverAt, 'number');
  assert.ok(res.serverAt >= before && res.serverAt <= after);
  const { quiz } = res;
  return f.call('quizControl', f.T, { sittingId, action, ctl: quiz.ctl, round: quiz.round, ...extra });
}

async function answerAll(f, who, sittingId, round, extra = {}) {
  const view = await f.call('quizStart', who, { sittingId, round, ...extra });
  const answers = Object.fromEntries(view.questions.map((q) => [q.id, q.options[0].id]));
  return f.call('quizSave', who, { sittingId, round, seq: 1, answers, submit: true, ...extra });
}

/** 正式場：除了 absent 名單以外，T001–T004 都交卷，然後結束並結算。 */
async function runSitting(f, sittingId, absent) {
  await control(f, sittingId, 'announce');
  await control(f, sittingId, 'open');
  for (const i of [1, 2, 3, 4]) if (!absent.includes(i)) await answerAll(f, S(i), sittingId, 0);
  await control(f, sittingId, 'end');
}

test('試務中心：結算寫入每班摘要；跨場一起開補考不佔班級訊號、收件匣與補考中', async () => {
  const f = setupPlatform();
  const { sittings: [s1, s2, s3, s4] } = await platformExam(f, 50, 4);
  await runSitting(f, s1.id, [2]);
  await runSitting(f, s2.id, [2]);
  await runSitting(f, s3.id, [3]);
  const summaryBefore = Date.now();
  const summaryRes = await f.call('examCenterSummary', f.T, { classId: '甲' });
  const summaryAfter = Date.now();
  assert.equal(typeof summaryRes.serverAt, 'number');
  assert.ok(summaryRes.serverAt >= summaryBefore && summaryRes.serverAt <= summaryAfter);
  const { summary } = summaryRes;
  assert.equal(Object.keys(summary.sittings).length, 3);
  assert.equal(cellView(summary, 'T002', s1.id).kind, 'absent');
  assert.equal(cellView(summary, 'T001', s1.id).kind, 'done');

  // 先開全班正式場 s4（佔班級訊號），補考仍可同時開
  await control(f, s4.id, 'announce');
  const res = await f.call('examCenterMakeup', f.T, {
    windowSeconds: 3600,
    groups: [{ sittingId: s1.id, studentIds: ['T002'] }, { sittingId: s2.id, studentIds: ['T002'] }, { sittingId: s3.id, studentIds: ['T003'] }],
  });
  assert.deepEqual(res.results.map((r) => r.ok), [true, true, true]);
  assert.equal(f.db.data.get('quizSignals/C_甲').sittingId, s4.id, '補考不改班級訊號');
  const inbox = f.db.data.get('courses/C/quizInbox/s2@ctcn.edu.tw');
  assert.deepEqual(Object.keys(inbox.items).sort(), [s1.id, s2.id].sort());
  assert.ok(inbox.items[s1.id].deadline > Date.now() + 3500 * 1000);
  const after = (await f.call('examCenterSummary', f.T, { classId: '甲' })).summary;
  assert.equal(cellView(after, 'T002', s1.id).kind, 'pending');
  assert.equal(cellView(after, 'T003', s3.id).kind, 'pending');
  // 已考過的人不能被指派；部分失敗只影響那一場
  const bad = await f.call('examCenterMakeup', f.T, { groups: [{ sittingId: s1.id, studentIds: ['T001'] }] });
  assert.equal(bad.results[0].ok, false);
});

test('補考：作答鎖一次一份、個人計時、全部交卷自動結算並記錄補考時間；單一視窗拒絕舊視窗', async () => {
  const f = setupPlatform();
  const { sittings: [s1, s2] } = await platformExam(f, 51, 2);
  await runSitting(f, s1.id, [2]);
  await runSitting(f, s2.id, [2]);
  await f.call('examCenterMakeup', f.T, { groups: [{ sittingId: s1.id, studentIds: ['T002'] }, { sittingId: s2.id, studentIds: ['T002'] }] });

  const A = { id: 'windowAAAA', since: 1000 }, B = { id: 'windowBBBB', since: 2000 };
  const started = await f.call('quizStart', S(2), { sittingId: s1.id, round: 1, window: A });
  const session = f.db.data.get(`courses/C/platformQuizzes/${s1.id}/sessions/T002`);
  assert.equal(started.deadline - session.startedAt, 300 * 1000, '個人計時＝開始時間＋作答時間');
  await assert.rejects(f.call('quizStart', S(2), { sittingId: s2.id, round: 1 }), /正在作答/);

  // 新視窗 B 接手後，舊視窗 A 的存檔被拒
  const answers = Object.fromEntries(started.questions.map((q) => [q.id, q.options[1].id]));
  await f.call('quizSave', S(2), { sittingId: s1.id, round: 1, seq: 1, answers, window: B });
  await assert.rejects(f.call('quizSave', S(2), { sittingId: s1.id, round: 1, seq: 2, answers, window: A }), /其他視窗/);
  await f.call('quizSave', S(2), { sittingId: s1.id, round: 1, seq: 2, answers, submit: true, window: B });

  // 只有 T002 補 s1，交卷後自動結算
  assert.equal(f.db.data.get(`courses/C/platformQuizzes/${s1.id}`).state, 'released');
  assert.equal(f.db.data.has('courses/C/quizLocks/T002'), false, '交卷釋放作答鎖');
  const inboxAfterS1 = f.db.data.get('courses/C/quizInbox/s2@ctcn.edu.tw');
  assert.equal(Boolean(inboxAfterS1?.items?.[s1.id]), false, '補考交卷後從個人收件匣移除');
  assert.equal(Boolean(inboxAfterS1?.items?.[s2.id]), true);
  const summaryBefore = Date.now();
  const summaryRes = await f.call('examCenterSummary', f.T, { classId: '甲' });
  const summaryAfter = Date.now();
  assert.equal(typeof summaryRes.serverAt, 'number');
  assert.ok(summaryRes.serverAt >= summaryBefore && summaryRes.serverAt <= summaryAfter);
  const { summary } = summaryRes;
  const cell = cellView(summary, 'T002', s1.id);
  assert.equal(cell.kind, 'makeup');
  assert.ok(cell.startedAt && cell.submittedAt >= cell.startedAt);
  assert.equal(cellView(summary, 'T002', s2.id).kind, 'pending');

  // 鎖釋放後可以開始第二份；教師中途結束應立即釋放作答鎖
  const second = await f.call('quizStart', S(2), { sittingId: s2.id, round: 1 });
  assert.equal(second.round, 1);
  assert.equal(f.db.data.has('courses/C/quizLocks/T002'), true);
  await control(f, s2.id, 'end');
  assert.equal(f.db.data.has('courses/C/quizLocks/T002'), false, '教師中途結束應釋放作答鎖');
});

test('班級匯出：一班多場、補考時間、缺考、四張表；重建摘要與結算結果一致', async () => {
  const f = setupPlatform();
  const { examId, sittings: [s1, s2] } = await platformExam(f, 52, 2);
  await runSitting(f, s1.id, [2]);
  await runSitting(f, s2.id, [3]);
  await f.call('examCenterMakeup', f.T, { groups: [{ sittingId: s1.id, studentIds: ['T002'] }] });
  await answerAll(f, S(2), s1.id, 1);
  const before = (await f.call('examCenterSummary', f.T, { classId: '甲' })).summary;
  const rebuilt = (await f.call('examCenterRebuild', f.T, { classId: '甲' })).summary;
  assert.deepEqual(rebuilt.cells, before.cells, '重建與結算寫入一致');
  assert.ok(Object.keys(rebuilt.students).includes('T001'));

  const payload = await f.call('examCenterExport', f.T, {
    classId: '甲', analysis: true, sittings: [{ examId, sittingId: s1.id }, { examId, sittingId: s2.id }],
  });
  const row = payload.results.find((r) => r.sittingId === s1.id && r.studentId === 'T002');
  assert.equal(row.makeup, 1);
  assert.ok(row.startedAt && row.submittedAt);
  const sheets = buildExportSheets(payload, ['summary', 'detail', 'answers', 'analysis'], Date.now());
  assert.deepEqual(sheets.map((s) => s.name), ['成績總表', '成績明細', '作答明細', '試題分析']);
  const summaryRow = sheets[0].rows.find((r) => r[3] === 'T003');
  assert.ok(summaryRow.includes('缺考'), 'T003 第二場缺考');
  const detail = sheets[1].rows.find((r) => r[3] === 'T002' && r[5] === s1.id);
  assert.equal(detail[13], '是');
  assert.ok(String(detail[15]).startsWith('20'), '補考開始時間');
  assert.ok(f.db.data.has([...f.db.data.keys()].find((k) => k.startsWith('courses/C/auditLog/'))), '匯出留紀錄');
  await assert.rejects(f.call('examCenterExport', f.S, { classId: '甲', sittings: [{ examId, sittingId: s1.id }] }));
});

test('補考輪教師提早結束：清掉收件匣與作答鎖；總表仍顯示缺考可再補', async () => {
  const f = setupPlatform();
  const { sittings: [s1] } = await platformExam(f, 53, 1);
  await runSitting(f, s1.id, [2, 3]);
  await f.call('examCenterMakeup', f.T, { groups: [{ sittingId: s1.id, studentIds: ['T002', 'T003'] }] });
  await f.call('quizStart', S(2), { sittingId: s1.id, round: 1 });
  assert.ok(f.db.data.has('courses/C/quizLocks/T002'));
  await control(f, s1.id, 'end');
  assert.equal(f.db.data.get(`courses/C/platformQuizzes/${s1.id}`).state, 'released');
  for (const i of [2, 3]) assert.deepEqual(Object.keys(f.db.data.get(`courses/C/quizInbox/s${i}@ctcn.edu.tw`).items), []);
  assert.equal(f.db.data.has('courses/C/quizLocks/T002'), false);
  const summaryBefore = Date.now();
  const summaryRes = await f.call('examCenterSummary', f.T, { classId: '甲' });
  const summaryAfter = Date.now();
  assert.equal(typeof summaryRes.serverAt, 'number');
  assert.ok(summaryRes.serverAt >= summaryBefore && summaryRes.serverAt <= summaryAfter);
  const { summary } = summaryRes;
  assert.equal(cellView(summary, 'T002', s1.id).kind, 'makeup', '已開始的人以最後存檔收卷');
  assert.equal(cellView(summary, 'T003', s1.id).kind, 'absent', '沒開始的人回到缺考，可再補');
});

test('重建總表：對照點名標出「當天缺席」（每一節都缺席才算）', async () => {
  const f = setupPlatform();
  f.db.data.get('courses/C').features.attendance = true;
  const { sittings: [s1] } = await platformExam(f, 54, 1);
  await runSitting(f, s1.id, [2, 3]);
  const day = taipeiDate(f.db.data.get(`courses/C/platformQuizzes/${s1.id}`).openedAt);
  for (const [sid, statuses] of [['R1', { T002: 'absent', T003: 'absent' }], ['R2', { T002: 'absent', T003: 'present' }]]) {
    f.db.data.set(`courses/C/attendance/${sid}`, { kind: 'roll', status: 'closed', date: day, classIds: ['甲'] });
    for (const [studentId, status] of Object.entries(statuses))
      f.db.data.set(`courses/C/attendance/${sid}/records/${studentId}@x`, { studentId, status, classId: '甲' });
  }
  f.db.data.set('courses/C/attendance/R3', { kind: 'roll', status: 'closed', date: day, classIds: ['甲'], deletedAt: 1 });
  f.db.data.set('courses/C/attendance/R3/records/T003@x', { studentId: 'T003', status: 'absent', classId: '甲' });
  const { summary } = await f.call('examCenterRebuild', f.T, { classId: '甲' });
  assert.deepEqual(summary.dayAbsent[day], ['T002']);
});
