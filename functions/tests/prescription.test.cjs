const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setupPlatform, uuid } = require('./helpers/zuvio-memory.cjs');
const { createPrescriptionHandlers, rosterRows, rxStats } = require('../lib/functions/src/prescription.js');

const pad = (i) => String(i).padStart(3, '0');
const S = (i) => ({ uid: 'u' + i, teacher: false, studentId: 'T' + pad(i), classId: '甲', email: `s${i}@ctcn.edu.tw` });

function withRx(f) {
  const c = f.db.data.get('courses/C');
  c.features = { zuvioExams: true, prescription: true };
  // 題庫補提問鏈與原子卡：q1、q2 同一張卡，q3 缺卡建議，q4 無卡
  const chunk = f.db.data.get('banks/C_resp_v1/chunks/0');
  const trace = { q1: 'gas-exchange（AB p.1，primary）', q2: '[[gas-exchange]]', q3: 'card: MISSING（建議建卡 gas-exchange）', q4: '生理 CH06 p.3' };
  chunk.questions = chunk.questions.map((q) => ({ ...q, explanation: '解析' + q.id, socratic: { chain: '鏈' + q.id, trace: trace[q.id] || '', memory: q.id === 'q1' ? '氣體交換靠分壓差' : '' } }));
  const access = async (req, id, teacherOnly) => {
    if (!req.auth) throw Error('請先登入');
    const course = f.db.data.get('courses/' + id);
    if (req.auth.teacher && !course.teacherIds.includes(req.auth.uid)) throw Error('未獲授權管理此課程');
    if (teacherOnly && !req.auth.teacher) throw Error('課程未開放');
    const p = { ...req.auth };
    return { p, c: { ...structuredClone(course), classIds: course.published.classIds } };
  };
  const h = createPrescriptionHandlers(f.db, access, {});
  const rx = (name, auth, data) => h[name].run({ auth, data: { courseId: 'C', ...data } });
  return { rx };
}

async function control(f, sittingId, action, extra = {}) {
  const { quiz } = await f.call('quizTeacherGet', f.T, { sittingId });
  return f.call('quizControl', f.T, { sittingId, action, ctl: quiz.ctl, round: quiz.round, ...extra });
}

async function setupQuiz(n = 70) {
  const f = setupPlatform();
  const { rx } = withRx(f);
  const pool = await f.call('zuvioPool', f.T, {});
  const items = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 4)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'].slice(0, e.question.options.length) }));
  const examId = uuid(n);
  await f.call('zuvioCreateExam', f.T, { examId, title: '呼吸小考', score: 5, classIds: ['甲'], items, answerMode: 'platform' });
  const sitting = await f.call('zuvioCreateSitting', f.T, { examId, label: '第1次', date: '2026-12-01', classIds: ['甲'], durationSeconds: 300 });
  const answers = f.db.data.get('banks/C_resp_v1/grading/answers').answers;
  return { f, rx, sittingId: sitting.id, answers };
}

async function submit(f, who, sittingId, pick) {
  const view = await f.call('quizStart', who, { sittingId, round: 0 });
  const answers = Object.fromEntries(view.questions.map((q) => [q.id, pick(q)]));
  return f.call('quizSave', who, { sittingId, round: 0, seq: 1, answers, submit: true });
}

test('處方籤：結算前拒絕、結算後開立且冪等、全對不建、快照不隨題庫改版', async () => {
  const { f, rx, sittingId, answers } = await setupQuiz(70);
  await control(f, sittingId, 'announce');
  await control(f, sittingId, 'open');
  const wrongPick = (q) => q.options.find((o) => o.id !== answers[q.id]).id;
  await submit(f, S(1), sittingId, wrongPick); // 4 題全錯
  await submit(f, S(2), sittingId, (q) => answers[q.id]); // 全對
  await submit(f, S(3), sittingId, (q) => (q.id === 'q1' ? wrongPick(q) : answers[q.id])); // 錯 1 題
  await assert.rejects(rx('prescriptionOpen', S(1), { sittingId }), /結算/);
  await control(f, sittingId, 'end');
  assert.equal(f.db.data.get(`courses/C/platformQuizzes/${sittingId}`).state, 'released');

  const before = await rx('prescriptionList', S(3), {});
  assert.deepEqual(before.candidates.map((c) => c.sittingId), [sittingId]);
  assert.deepEqual(before.opened, []);

  const a = (await rx('prescriptionOpen', S(1), { sittingId })).prescription;
  assert.equal(a.wrongCount, 4);
  assert.equal(a.plan.type, 'normal');
  // q1、q2、q3 同一觀念（含缺卡建議），q4 無卡自成一組
  assert.deepEqual(a.plan.focus.map((g) => g.items.length).sort(), [1, 3]);
  const big = a.plan.focus.find((g) => g.items.length === 3);
  assert.equal(big.name, '氣體交換靠分壓差');
  const json = JSON.stringify(a);
  for (const leak of ['gas-exchange', 'missing', 'uid', 'version', '"key"']) assert.ok(!json.includes(leak), leak);
  assert.ok(a.plan.focus.every((g) => g.items.every((it) => it.chain.startsWith('鏈') && it.explanation.startsWith('解析'))));

  const again = (await rx('prescriptionOpen', S(1), { sittingId })).prescription;
  assert.equal(again.openedAt, a.openedAt);
  assert.deepEqual(await rx('prescriptionOpen', S(2), { sittingId }), { allCorrect: true });
  assert.equal(f.db.data.has(`courses/C/prescriptions/${sittingId}_T002`), false);
  const single = (await rx('prescriptionOpen', S(3), { sittingId })).prescription;
  assert.equal(single.plan.type, 'single');

  const chunk = f.db.data.get('banks/C_resp_v1/chunks/0');
  chunk.questions = chunk.questions.map((q) => ({ ...q, text: '改版題幹', explanation: '改版解析' }));
  const later = (await rx('prescriptionGet', S(1), { sittingId })).prescription;
  assert.deepEqual(later.plan, a.plan);

  const list = await rx('prescriptionList', S(1), {});
  assert.deepEqual(list.opened.map((o) => o.sittingId), [sittingId]);
  assert.deepEqual(list.candidates, []);
  await assert.rejects(rx('prescriptionOpen', S(4), { sittingId }), /作答紀錄/);
});

test('處方籤：複製、繳交驗證與冪等、教師表與批次、功能關閉', async () => {
  const { f, rx, sittingId, answers } = await setupQuiz(71);
  await control(f, sittingId, 'announce');
  await control(f, sittingId, 'open');
  const wrongPick = (q) => q.options.find((o) => o.id !== answers[q.id]).id;
  await submit(f, S(1), sittingId, wrongPick);
  await submit(f, S(2), sittingId, (q) => answers[q.id]);
  await submit(f, S(3), sittingId, wrongPick);
  await control(f, sittingId, 'end');
  await rx('prescriptionOpen', S(1), { sittingId });

  await assert.rejects(rx('prescriptionCopied', S(1), { sittingId, options: { form: '圖', depth: '基本', extras: [] } }), /選項/);
  await rx('prescriptionCopied', S(1), { sittingId, options: { form: '流程圖', depth: '基本', extras: ['selfCheck'] } });
  assert.equal(f.db.data.get(`courses/C/prescriptions/${sittingId}_T001`).status, 'copied');

  const body = { sittingId, handout: '講義內容', cause: '分壓差決定氣體擴散方向', requestId: 'req-00000001' };
  await assert.rejects(rx('prescriptionSubmit', S(1), { ...body, cause: '太短' }), /關鍵因果/);
  await assert.rejects(rx('prescriptionSubmit', S(1), { ...body, requestId: 'x' }), /請求代碼/);
  assert.equal((await rx('prescriptionSubmit', S(1), body)).submissions.length, 1);
  assert.equal((await rx('prescriptionSubmit', S(1), body)).submissions.length, 1, '同 requestId 不重複計次');
  assert.equal((await rx('prescriptionSubmit', S(1), { ...body, requestId: 'req-00000002' })).submissions.length, 2);
  await rx('prescriptionCopied', S(1), { sittingId, options: { form: '流程圖', depth: '基本', extras: [] } });
  assert.equal(f.db.data.get(`courses/C/prescriptions/${sittingId}_T001`).status, 'submitted', '複製不降級');
  await assert.rejects(rx('prescriptionSubmit', S(3), body), /尚未開立/);

  await assert.rejects(rx('prescriptionTeacherList', S(1), { sittingId }), /教師|未開放/);
  const t = await rx('prescriptionTeacherList', f.T, { sittingId });
  const by = Object.fromEntries(t.rows.map((r) => [r.studentId, r]));
  assert.equal(by.T001.status, 'submitted');
  assert.equal(by.T001.submitCount, 2);
  assert.equal(by.T002.status, 'allCorrect');
  assert.equal(by.T003.status, 'notOpened');
  assert.equal(by.T003.wrongCount, 4);
  assert.equal(by.T004.status, 'absent');
  assert.equal(t.stats.due, 2);
  assert.equal(t.stats.submitted, 1);
  assert.equal(t.stats.rate, 0.5);

  const teacherGet = (await rx('prescriptionGet', f.T, { sittingId, studentId: 'T001' })).prescription;
  assert.equal(teacherGet.handout, '講義內容');
  await assert.rejects(rx('prescriptionGet', f.T, { sittingId, studentId: 'T003' }), /還沒有開啟/);
  await assert.rejects(rx('prescriptionTeacherBatchGet', f.T, { sittingId, studentIds: Array.from({ length: 21 }, (_, i) => 'T' + pad(i + 1)) }), /1～20/);
  const batch = await rx('prescriptionTeacherBatchGet', f.T, { sittingId, studentIds: ['T001', 'T003'] });
  assert.deepEqual(batch.prescriptions.map((p) => p.studentId), ['T001']);
  assert.deepEqual(batch.missing, ['T003']);

  // 轉班後仍可讀自己的舊處方
  const moved = { ...S(1), classId: '乙' };
  assert.equal((await rx('prescriptionGet', moved, { sittingId })).prescription.status, 'submitted');
  await assert.rejects(rx('prescriptionOpen', { ...S(3), classId: '乙' }, { sittingId }), /班級/);
  // 冒用學號但 uid 不同
  await assert.rejects(rx('prescriptionGet', { ...S(1), uid: 'evil' }, { sittingId }), /不是你的/);

  f.db.data.get('courses/C').features.prescription = false;
  await assert.rejects(rx('prescriptionOpen', S(3), { sittingId }), /尚未開放/);
  await assert.rejects(rx('prescriptionTeacherList', f.T, { sittingId }), /尚未開放/);
});

test('教師表狀態與分母（純函式）', () => {
  const answer = new Map([['q1', 'a'], ['q2', 'b']]);
  const sessions = new Map([
    ['A', { state: 'submitted', round: 0, answers: { q1: 'a', q2: 'b' } }],
    ['B', { state: 'submitted', round: 0, answers: { q1: 'a' } }],
    ['C', { state: 'submitted', round: 1, answers: {} }],
  ]);
  const rows = rosterRows({ A: {}, B: {}, C: {}, D: {}, E: {} }, sessions, new Map(), { releasedRound: 0, round: 1, makeupIds: ['E'] }, answer);
  const st = Object.fromEntries(rows.map((r) => [r.studentId, r.status]));
  assert.deepEqual(st, { A: 'allCorrect', B: 'notOpened', C: 'makeup', D: 'absent', E: 'makeup' });
  assert.deepEqual(rxStats(rows), { roster: 5, due: 1, opened: 0, submitted: 0, rate: 0 });
  assert.equal(rxStats(rows.filter((r) => r.studentId === 'A')).rate, null);
});

// ---------------- 12/21 Codex 必改回歸（只用假資料） ----------------
const { fetchInBatches, RxBatchTooLarge } = require('../lib/shared/prescription.js');

function fakeRx(f, sittingId, studentId, extra = {}) {
  const doc = {
    sittingId, examId: 'E', round: 0, studentId, uid: 'u-' + studentId, classId: '甲', title: '假小考', label: '', openedAt: 1000,
    itemCount: 2, wrongCount: 1, codeFlag: false, status: 'submitted', handout: '假講義', cause: '假的關鍵因果十個字以上', submissions: [1],
    plan: { type: 'single', tooLong: false, units: [], focus: [], list: [], reference: [] }, ...extra,
  };
  f.db.data.set(`courses/C/prescriptions/${sittingId}_${studentId}`, doc);
  return doc;
}
function bare() {
  const f = setupPlatform();
  const { rx } = withRx(f);
  return { f, rx };
}

test('必改 1：A→B→A 延遲重送不覆蓋、同 ID 改內容不生效、累計次數超過 50 仍正確', async () => {
  const { f, rx } = bare();
  const sid = uuid(900);
  fakeRx(f, sid, 'T001', { uid: 'u1', status: 'opened', submissions: [], handout: '', cause: '' });
  const send = (id, handout) => rx('prescriptionSubmit', S(1), { sittingId: sid, handout, cause: '分壓差決定氣體擴散的方向', requestId: id });
  const a1 = await send('req-AAAAAAAA', 'A2');
  assert.equal(a1.duplicate, false);
  assert.equal((await send('req-AAAAAAAA', 'A2')).duplicate, true, 'A/A');
  await send('req-BBBBBBBB', 'B'.repeat(20000));
  const replay = await send('req-AAAAAAAA', 'A2');
  assert.equal(replay.duplicate, true);
  assert.equal(replay.submitCount, 2);
  assert.equal(replay.handout.length, 20000, '回目前保存的 B');
  const doc = f.db.data.get(`courses/C/prescriptions/${sid}_T001`);
  assert.equal(doc.handout.length, 20000);
  assert.equal(doc.submitCount, 2);
  const sameIdNew = await send('req-BBBBBBBB', '改過的內容');
  assert.equal(sameIdNew.duplicate, true, '同 ID 改內容視為重送，不覆蓋');
  assert.equal(f.db.data.get(`courses/C/prescriptions/${sid}_T001`).handout.length, 20000);
  for (let i = 0; i < 51; i++) await send('req-N' + String(i).padStart(7, '0'), '第' + i + '版');
  const end = f.db.data.get(`courses/C/prescriptions/${sid}_T001`);
  assert.equal(end.submitCount, 53);
  assert.equal(end.submissions.length, 50);
  assert.equal(end.submitIds.length, 50);
  const v = (await rx('prescriptionGet', S(1), { sittingId: sid })).prescription;
  assert.equal(v.submitCount, 53);
});

test('必改 2：已開立清單依游標分頁不漏不重，同時間戳跨頁也在', async () => {
  const { f, rx } = bare();
  for (let i = 0; i < 201; i++) fakeRx(f, uuid(1000 + i), 'T001', { uid: 'u1', openedAt: 201 + i });
  for (let i = 0; i < 3; i++) fakeRx(f, uuid(1300 + i), 'T001', { uid: 'u1', openedAt: 150 });
  const seen = [];
  let cursor;
  for (let page = 0; page < 30; page++) {
    const r = await rx('prescriptionList', S(1), { kind: 'opened', limit: 20, ...(cursor ? { cursor } : {}) });
    assert.ok(r.opened.length <= 20);
    seen.push(...r.opened.map((o) => o.openedAt + '|' + o.sittingId));
    cursor = r.next.opened;
    if (!cursor) break;
  }
  assert.equal(seen.length, 204);
  assert.equal(new Set(seen).size, 204);
  assert.ok(seen[0].startsWith('401|'), '最新在最前');
  assert.equal(seen.filter((x) => x.startsWith('150|')).length, 3);
  await assert.rejects(rx('prescriptionList', S(1), { kind: 'opened', limit: 21 }), /每頁筆數/);
  await assert.rejects(rx('prescriptionList', S(1), { cursor: { at: 1, id: 'x' } }), /指定清單種類/);
});

test('必改 2：候選清單 101 場分頁找得到最新一場；無摘要時以凍結卷判全對不列', async () => {
  const { f, rx } = bare();
  const paper = {
    title: '假', score: 50, explanations: { x1: '解析一', x2: '解析二' },
    items: [{ questionId: 'x1', unitId: 'resp', version: 'v1', optionOrder: ['a', 'b'], text: '題一', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'a' },
      { questionId: 'x2', unitId: 'resp', version: 'v1', optionOrder: ['a', 'b'], text: '題二', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'b' }],
  };
  const quiz = (i, answers) => {
    const id = uuid(2000 + i), base = `courses/C/platformQuizzes/${id}`;
    f.db.data.set(base, { courseId: 'C', examId: 'E', classId: '甲', title: '第' + i + '場', label: '', itemCount: 2, state: 'released', round: 0,
      releasedRound: 0, releasedAt: 10_000 + i, releasedAtByRound: { 0: 10_000 + i }, makeupIds: [], extensions: {} });
    f.db.data.set(base + '/private/paper', paper);
    if (answers) f.db.data.set(base + '/sessions/T001', { studentId: 'T001', uid: 'u1', classId: '甲', round: 0, state: 'submitted', moodRequired: false,
      order: [{ id: 'x1', options: ['a', 'b'] }, { id: 'x2', options: ['a', 'b'] }], answers, seq: 1 });
    return id;
  };
  for (let i = 0; i < 99; i++) quiz(i);               // 沒作答的 99 場
  const allRight = quiz(99, { x1: 'a', x2: 'b' });    // 全對、無摘要
  const latest = quiz(100, { x1: 'a', x2: 'a' });     // 最新、錯 1 題
  const got = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const r = await rx('prescriptionList', S(1), { kind: 'candidates', limit: 20, ...(cursor ? { cursor } : {}) });
    got.push(...r.candidates.map((c) => c.sittingId));
    cursor = r.next.candidates;
    if (!cursor) break;
  }
  assert.deepEqual(got, [latest]);
  assert.ok(!got.includes(allRight));
  // 首頁（不分種類、第一頁）也找得到最新一場
  const home = await rx('prescriptionList', S(1), { limit: 10 });
  assert.deepEqual(home.candidates.map((c) => c.sittingId), [latest]);
  // 已開立的場次不再列為候選
  await rx('prescriptionOpen', S(1), { sittingId: latest });
  const after = await rx('prescriptionList', S(1), { kind: 'candidates', limit: 20 });
  assert.ok(!after.candidates.some((c) => c.sittingId === latest));
});

test('必改 3：批次超過大小回可判別錯誤，前端對半拆到單人；144 人、剛好上限與單人超界', async () => {
  const f = setupPlatform();
  withRx(f);
  const sid = uuid(3000);
  const mk = (limit) => {
    const { createPrescriptionHandlers: make } = require('../lib/functions/src/prescription.js');
    const course = () => f.db.data.get('courses/C');
    const access = async (req) => ({ p: { ...req.auth }, c: { ...structuredClone(course()), classIds: course().published.classIds } });
    const h = make(f.db, access, {}, { batchBytes: limit });
    return (ids) => h.prescriptionTeacherBatchGet.run({ auth: f.T, data: { courseId: 'C', sittingId: sid, studentIds: ids } });
  };
  f.db.data.set(`courses/C/platformQuizzes/${sid}`, { classId: '甲', title: '假', itemCount: 2, releasedRound: 0, releasedAt: 1 });
  const ids = Array.from({ length: 144 }, (_, i) => 'T' + pad(i + 1));
  ids.forEach((id) => fakeRx(f, sid, id, { uid: 'u' + id }));
  const ok = await fetchInBatches(ids, mk(8 * 1024 * 1024));
  assert.equal(ok.prescriptions.length, 144);
  assert.equal(new Set(ok.prescriptions.map((p) => p.studentId)).size, 144);
  assert.equal(ok.calls, 8);

  const one = await mk(8 * 1024 * 1024)(['T001']);
  const exact = Buffer.byteLength(JSON.stringify(one), 'utf8');
  assert.equal((await mk(exact)(['T001'])).prescriptions.length, 1, '剛好上限可回');
  await assert.rejects(mk(exact - 1)(['T001']), /RX_BATCH_TOO_LARGE/, '超界回可判別錯誤');

  const small = ids.slice(0, 20);
  const split = await fetchInBatches(small, mk(exact * 6));
  assert.equal(split.prescriptions.length, 20);
  assert.equal(new Set(split.prescriptions.map((p) => p.studentId)).size, 20);
  assert.ok(split.calls > 1, '有拆批');

  fakeRx(f, sid, 'T005', { uid: 'uT005', handout: '大'.repeat(20000) });
  await assert.rejects(fetchInBatches(small, mk(exact * 6)), (e) => e instanceof RxBatchTooLarge && e.studentId === 'T005');
});

test('教師表分母只算開場名冊，名冊外作答另列', () => {
  const answer = new Map([['q1', 'a']]);
  const sessions = new Map([['A', { state: 'submitted', round: 0, answers: { q1: 'b' } }], ['Z', { state: 'submitted', round: 0, answers: { q1: 'b' } }]]);
  const rows = rosterRows({ A: {} }, sessions, new Map(), { releasedRound: 0, round: 0, makeupIds: [] }, answer);
  assert.deepEqual(rows.map((r) => r.studentId), ['A']);
  assert.deepEqual(rxStats(rows), { roster: 1, due: 1, opened: 0, submitted: 0, rate: 0 });
});
