const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createZuvioHandlers } = require('../lib/functions/src/zuvioExams.js');
const { parseZuvioMatrix } = require('../lib/shared/zuvio.js');
const { fakeZuvioExport } = require('../lib/shared/zuvioSample.js');

// ---------- 記憶體 Firestore（支援本功能用到的操作） ----------
function memoryDb() {
  const data = new Map();
  const clone = (x) => (x == null ? x : structuredClone(x));
  let ops = { reads: 0, writes: 0 };
  let queue = Promise.resolve();
  const snap = (p) => ({ exists: data.has(p), id: p.split('/').at(-1), ref: ref(p), data: () => clone(data.get(p)) });
  function ref(p) {
    return {
      path: p, id: p.split('/').at(-1),
      get: async () => { ops.reads++; return snap(p); },
      set: async (v) => { ops.writes++; data.set(p, clone(v)); },
      update: async (v) => { ops.writes++; data.set(p, { ...data.get(p), ...clone(v) }); },
      delete: async () => { ops.writes++; data.delete(p); },
      collection: (n) => collection(p + '/' + n),
    };
  }
  function collection(p, filters = [], order = null, lim = Infinity) {
    const q = {
      path: p,
      doc: (id = randomUUID()) => ref(p + '/' + id),
      where: (f, op, v) => collection(p, [...filters, [f, op, v]], order, lim),
      orderBy: (f, dir = 'asc') => collection(p, filters, [f, dir], lim),
      limit: (n) => collection(p, filters, order, n),
      async get() {
        let docs = [...data.keys()].filter((k) => k.startsWith(p + '/') && k.split('/').length === p.split('/').length + 1).map(snap);
        docs = docs.filter((d) => filters.every(([f, op, v]) =>
          op === '==' ? d.data()[f] === v : op === 'in' ? Array.isArray(v) && v.includes(d.data()[f]) : false));
        if (order) docs.sort((a, b) => (a.data()[order[0]] > b.data()[order[0]] ? 1 : -1) * (order[1] === 'desc' ? -1 : 1));
        docs = docs.slice(0, lim);
        ops.reads += Math.max(1, docs.length);
        return { docs, empty: !docs.length, size: docs.length };
      },
    };
    return q;
  }
  const db = {
    data, ops: () => ops, resetOps: () => (ops = { reads: 0, writes: 0 }),
    doc: ref, collection: (p) => collection(p),
    batch() {
      const w = [];
      return {
        set: (r, v) => w.push(() => data.set(r.path, clone(v))),
        delete: (r) => w.push(() => data.delete(r.path)),
        commit: async () => { ops.writes += w.length; w.forEach((f) => f()); },
      };
    },
    runTransaction(fn) {
      const run = queue.then(async () => {
        const w = [];
        const r = await fn({
          get: (x) => x.get(),
          getAll: (...refs) => Promise.all(refs.map((x) => x.get())),
          create: (r, v) => { if (data.has(r.path)) throw Error('already exists'); w.push(() => data.set(r.path, clone(v))); },
          set: (r, v, opt) => w.push(() => data.set(r.path, opt?.merge ? { ...(data.get(r.path) || {}), ...clone(v) } : clone(v))),
          update: (r, v) => w.push(() => data.set(r.path, { ...data.get(r.path), ...clone(v) })),
          delete: (r) => w.push(() => data.delete(r.path)),
        });
        ops.writes += w.length;
        w.forEach((f) => f());
        return r;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
  return db;
}

// ---------- 合成課程：W8 示範題分成 3 個次單元 ----------
const W8 = readFileSync(path.join(__dirname, '../../tests/fixtures/zuvio/W8-import.csv'), 'utf8').replace(/^﻿/, '').split('\r\n')
  .map((l) => l.split(',')).filter((r) => r[0] === 'a');
function setup(clock) {
  const db = memoryDb();
  const units = [
    { id: 'resp', title: '呼吸', group: '呼吸系統', bankVersion: 'v1', activities: [] },
    { id: 'kidney', title: '腎臟', group: '泌尿系統', bankVersion: 'v1', activities: [] },
    { id: 'hidden', title: '隱藏', group: '泌尿系統', bankVersion: 'v1', visibility: 'hidden', activities: [] },
  ];
  const qs = W8.slice(0, 12).map((r, i) => ({
    id: 'q' + (i + 1), text: r[1], options: r.slice(4, 8).filter(Boolean).map((t, k) => ({ id: 'abcd'[k], text: t })), answer: 'abcd'[Number(r[3]) - 1],
  }));
  const parts = { resp: qs.slice(0, 6), kidney: qs.slice(6, 11), hidden: qs.slice(11) };
  for (const u of units) {
    const list = parts[u.id];
    db.data.set(`banks/C_${u.id}_v1`, { courseId: 'C', unitId: u.id, version: 'v1', chunks: ['0'], count: list.length });
    db.data.set(`banks/C_${u.id}_v1/chunks/0`, { questions: list.map(({ answer, ...q }) => ({ ...q, answer })) });
    db.data.set(`banks/C_${u.id}_v1/grading/answers`, { answers: Object.fromEntries(list.map((q) => [q.id, q.answer])) });
  }
  db.data.set('courses/C', {
    teacherIds: ['t'], rosterVersion: 2, features: { zuvioExams: true },
    assessmentSources: { pretest: ['q6'], posttest: [] },
    published: { id: 'C', units, classIds: ['甲', '乙'], chapters: {} },
  });
  for (let i = 1; i <= 40; i++) {
    const s = 'T' + String(i).padStart(3, '0'), email = `s${i}@ctcn.edu.tw`;
    db.data.set(`courses/C/studentIds/${s}`, { email });
    db.data.set(`enrollments/C__${email}`, { courseId: 'C', studentId: s, classId: i <= 20 ? '甲' : '乙', enabled: i !== 5, email });
  }
  const access = async (req, id, teacherOnly) => {
    if (!req.auth) throw Error('請先登入');
    const c = db.data.get('courses/' + id);
    if (!c) throw Error('課程不存在');
    if (req.auth.teacher && !c.teacherIds.includes(req.auth.uid)) throw Error('未獲授權管理此課程');
    if (teacherOnly && !req.auth.teacher) throw Error('課程未開放');
    return { p: req.auth, c: structuredClone(c) };
  };
  const h = createZuvioHandlers(db, access, {}, clock ? { now: clock } : {});
  const T = { uid: 't', teacher: true }, S = { uid: 's', teacher: false }, OTHER = { uid: 'x', teacher: true };
  const call = (name, auth, data) => h[name].run({ auth, data: { courseId: 'C', ...data } });
  return { db, h, call, T, S, OTHER };
}
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function makeExam(f, n = 1, extra = {}) {
  const pool = await f.call('zuvioPool', f.T, {});
  const items = pool.entries.slice(0, 4).map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: [...e.question.options.map((o) => o.id)].reverse() }));
  return { pool, items, res: await f.call('zuvioCreateExam', f.T, { examId: uuid(n), title: '期中小考', score: 5, classIds: ['甲', '乙'], items, ...extra }) };
}

test('權限：學生、未登入、他課教師、旗標關閉全部拒絕', async () => {
  const f = setup();
  await assert.rejects(f.call('zuvioPool', f.S, {}));
  await assert.rejects(f.h.zuvioPool.run({ data: { courseId: 'C' } }));
  await assert.rejects(f.call('zuvioPool', f.OTHER, {}));
  f.db.data.get('courses/C').features.zuvioExams = false;
  await assert.rejects(f.call('zuvioPool', f.T, {}), /尚未開放此功能/);
});

test('題庫：排除隱藏分類、保留題；回傳正解與班級可見性', async () => {
  const f = setup();
  const p = await f.call('zuvioPool', f.T, {});
  assert.ok(!p.entries.some((e) => e.unitId === 'hidden'));
  assert.ok(!p.entries.some((e) => e.question.id === 'q6'), '保留題');
  assert.equal(p.excluded.reserved, 1);
  assert.ok(p.entries.every((e) => e.question.answer));
  assert.deepEqual(p.unitClasses.resp, ['甲', '乙']);
});

test('建立考卷：CSV 與重新下載逐位元相同；冪等重送；各種偽造被拒', async () => {
  const f = setup();
  const { items, res } = await makeExam(f);
  assert.ok(res.csv.startsWith('﻿題型'));
  const again = await f.call('zuvioCreateExam', f.T, { examId: uuid(1), title: '期中小考', score: 5, classIds: ['甲', '乙'], items });
  assert.equal(again.csv, res.csv, '冪等');
  const got = await f.call('zuvioGetExam', f.T, { examId: uuid(1) });
  assert.equal(got.csv, res.csv);
  const base = { examId: uuid(2), title: 'X', score: 5, classIds: ['甲'], items };
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, score: 4.5 }), /整數/);
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, title: '=HYPERLINK()' }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, classIds: ['丙'] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, examId: 'abc' }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, items: [{ ...items[0], version: 'v0' }] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, items: [{ ...items[0], optionOrder: ['a', 'a', 'b', 'c'] }] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, items: [items[0], items[0]] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, items: [{ ...items[0], questionId: 'q6', unitId: 'resp' }] }), /保留題|不存在/);
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, items: [{ questionId: 'q12', unitId: 'hidden', version: 'v1', optionOrder: ['a', 'b', 'c', 'd'] }] }));
  await assert.rejects(f.call('zuvioCreateExam', f.T, { ...base, extra: 1 }), /不允許/);
});

test('場次：班級限制；出過次數以場次計', async () => {
  const f = setup();
  const { items } = await makeExam(f);
  await assert.rejects(f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: 'A', date: '2026-11-10', classIds: ['丙'] }));
  await f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: '甲 第1次', date: '2026-11-10', classIds: ['甲'] });
  await f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: '乙 第1次', date: '2026-11-11', classIds: ['乙'] });
  const p = await f.call('zuvioPool', f.T, {});
  assert.equal(p.usage[items[0].questionId].n, 2);
});

async function importFlow(f, sittingLabel, classIds, answerFn, opts) {
  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: sittingLabel, date: '2026-11-10', classIds });
  const { view } = await f.call('zuvioGetExam', f.T, { examId: uuid(1) });
  const students = Array.from({ length: 24 }, (_, i) => ({ studentId: 'T' + String(i + 1).padStart(3, '0'), name: '學生' + (i + 1) }));
  students.push({ studentId: 'Z999', name: '外人' });
  const parsed = parseZuvioMatrix(fakeZuvioExport(view, students, answerFn, opts));
  const pv = await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed });
  return { s, view, parsed, pv };
}

test('匯入：預覽不寫成績；確認後報表正確；姓名不入庫；名冊計數', async () => {
  const f = setup();
  await makeExam(f);
  const { s, view, parsed, pv } = await importFlow(f, '甲 第1次', ['甲'], (si, ii) => (si % 2 ? 0 : 3), { garble: { item: 1, option: 2 } });
  assert.deepEqual(pv.blocking, []);
  assert.equal(pv.garbled, 1);
  assert.equal(pv.counts.notInRoster, 1);
  assert.equal(pv.counts.disabled, 1);
  assert.equal(pv.counts.wrongClass, 4, 'T021–T024 是乙班');
  assert.equal(pv.matched, 19);
  assert.ok(![...f.db.data.keys()].some((k) => k.includes('/results/')), '預覽零寫入');
  await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed, confirm: true, previewId: pv.previewId });
  const dump = JSON.stringify([...f.db.data.entries()]);
  assert.ok(!dump.includes('學生1'), '姓名不得寫入資料庫');
  assert.ok(!dump.includes('Z999'), '不在名冊的學號不得留存');
  const { report } = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [s.id] });
  assert.equal(report.students, 19);
  const q0 = view.items[0];
  const pos = q0.optionOrder.indexOf(q0.answer);
  const expect = [...Array(24).keys()].filter((i) => i + 1 !== 5 && i < 20).filter((si) => (si % 2 ? 0 : 3) === pos).length;
  assert.equal(report.questions[0].ok, expect);
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed, confirm: true, previewId: pv.previewId }), /失效/);
});

test('錯卷阻擋、竄改 payload、過期與重匯整份替換、刪除成績', async () => {
  const f = setup();
  await makeExam(f);
  const wrong = await importFlow(f, '甲', ['甲'], () => 0, { titleOverride: '別的考卷' });
  assert.ok(wrong.pv.blocking.length);
  assert.equal(wrong.pv.previewId, '');
  const ok = await importFlow(f, '甲2', ['甲'], () => 0);
  const tampered = structuredClone(ok.parsed);
  tampered.blocks[0].responses[0].answerText = tampered.blocks[0].options[1].text;
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: ok.s.id, parsed: tampered, confirm: true, previewId: ok.pv.previewId }), /變更/);
  await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: ok.s.id, parsed: ok.parsed, confirm: true, previewId: ok.pv.previewId });
  // 重匯人數變少：舊結果不殘留
  const fewer = structuredClone(ok.parsed);
  fewer.blocks.forEach((b) => (b.responses = b.responses.slice(0, 5)));
  const pv2 = await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: ok.s.id, parsed: fewer });
  await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: ok.s.id, parsed: fewer, confirm: true, previewId: pv2.previewId });
  const left = [...f.db.data.keys()].filter((k) => k.includes('/results/'));
  assert.equal(left.length, 4, 'T001–T005 去掉停用的 T005');
  const r = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [ok.s.id] });
  assert.equal(r.report.students, 4);
  await f.call('zuvioDeleteResults', f.T, { examId: uuid(1), sittingId: ok.s.id });
  assert.equal([...f.db.data.keys()].filter((k) => k.includes('/results/')).length, 0);
  const r2 = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [ok.s.id] });
  assert.equal(r2.report.students, 0);
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: ok.s.id, parsed: fewer, confirm: true, previewId: pv2.previewId }), /失效/);
});

test('兩場比較與保留題後來外流防護', async () => {
  const f = setup();
  const { items } = await makeExam(f);
  const a = await importFlow(f, '第1次', ['甲'], () => 0);
  await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: a.s.id, parsed: a.parsed, confirm: true, previewId: a.pv.previewId });
  const right = (ii) => a.view.items[ii].optionOrder.indexOf(a.view.items[ii].answer);
  const b = await importFlow(f, '重考', ['甲'], (si, ii) => right(ii));
  await f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: b.s.id, parsed: b.parsed, confirm: true, previewId: b.pv.previewId });
  const r = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [a.s.id, b.s.id] });
  assert.equal(r.compare.length, items.length);
  assert.ok(r.compare.every((c) => c.rightToWrong === 0));
  // 某題後來被列為保留題：明細遮蔽、不能重新下載、報表不顯示題幹
  f.db.data.get('courses/C').assessmentSources.posttest = [items[0].questionId];
  const got = await f.call('zuvioGetExam', f.T, { examId: uuid(1) });
  assert.equal(got.csv, null);
  assert.ok(!JSON.stringify(got.view).includes(a.view.items[0].text));
  const rep = await f.call('zuvioReport', f.T, { examId: uuid(1), sittingIds: [a.s.id] });
  assert.ok(!JSON.stringify(rep.report).includes(a.view.items[0].text));
});

test('輸入界限：超量學生、超大 payload、非法鍵', async () => {
  const f = setup();
  await makeExam(f);
  const s = await f.call('zuvioCreateSitting', f.T, { examId: uuid(1), label: 'X', date: '2026-11-10', classIds: ['甲'] });
  const big = { title: 'x', summaryIds: [], problems: [], blocks: [{ n: 1, stem: 'x', score: '5', correctNo: 1, options: [], responses: Array.from({ length: 301 }, (_, i) => ({ studentId: 'T' + i, answerText: '', row: i })) }] };
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed: big }), /上限/);
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed: { ...big, blocks: [], junk: 1 } }), /不允許/);
  const evil = { title: 'x', summaryIds: [], problems: [], blocks: [{ n: 1, stem: 'x', score: '5', correctNo: 1, options: [], responses: [{ studentId: '__proto__', answerText: '', row: 1 }] }] };
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed: evil }), /學號/);
  await assert.rejects(f.call('zuvioImportResults', f.T, { examId: uuid(1), sittingId: s.id, parsed: { ...big, title: 'x'.repeat(1_100_000) } }), /1 MB/);
});

function setupPlatform(clock) {
  const f = setup(clock);
  const c = f.db.data.get('courses/C');
  c.published.classIds = ['甲', '乙', '丙', 'test'];
  c.published.classNames = { 甲: '甲班', 乙: '乙班', 丙: '丙班', test: '測試班' };
  c.published.classUnits = {
    甲: ['resp', 'kidney'],
    乙: ['resp', 'kidney'],
    丙: ['resp'], // 丙班看不到 kidney
    test: ['resp', 'kidney'],
  };
  for (let i = 1; i <= 5; i++) {
    const sid = 'P' + String(i).padStart(3, '0');
    const email = `p${i}@ctcn.edu.tw`;
    f.db.data.set(`courses/C/studentIds/${sid}`, { email });
    f.db.data.set(`enrollments/C__${email}`, { courseId: 'C', studentId: sid, classId: '丙', enabled: true, email, name: '丙生' + i });
  }
  return f;
}

test('第二段：同卷三班批次建場、失敗原子回滾、冪等重送與使用統計', async () => {
  const f = setupPlatform();
  const pool = await f.call('zuvioPool', f.T, {});
  const respItems = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 3)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const exId = uuid(10);
  await f.call('zuvioCreateExam', f.T, { examId: exId, title: '三班小考', score: 5, classIds: ['甲', '乙', '丙'], items: respItems, answerMode: 'platform' });

  // 含未發布班級或無效限時時，整批失敗且不留部分場次或控制文件
  const tok = async (eid) => (await f.call('zuvioIssueBatchToken', f.T, { examId: eid })).requestId;
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exId,
    requestId: await tok(exId),
    items: [
      { classId: '甲', label: '甲 第1次', date: '2026-12-07', durationSeconds: 600 },
      { classId: '丁', label: '丁 第1次', date: '2026-12-07', durationSeconds: 600 },
    ],
  }));
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exId,
    requestId: await tok(exId),
    items: [
      { classId: '甲', label: '甲 第1次', date: '2026-12-07', durationSeconds: 600 },
      { classId: '乙', label: '乙 第1次', date: '2026-12-07', durationSeconds: 0 },
    ],
  }));
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: exId })).summary.sittings.length, 0);
  assert.equal([...f.db.data.keys()].filter((k) => k.includes('/platformQuizzes/')).length, 0);

  // 一次建三班，各班獨立 ID 與覆寫限時，皆停在 prepared；重送同 requestId 不重複
  const batchReq = {
    examId: exId,
    requestId: await tok(exId),
    items: [
      { classId: '甲', label: '甲 第1次', date: '2026-12-07', durationSeconds: 600 },
      { classId: '乙', label: '乙 第1次', date: '2026-12-08', durationSeconds: 990 },
      { classId: '丙', label: '丙 第1次', date: '2026-12-09', durationSeconds: 450 },
    ],
  };
  const first = await f.call('zuvioCreateSittingBatch', f.T, batchReq);
  assert.equal(first.sittings.length, 3);
  assert.equal(new Set(first.sittings.map((s) => s.id)).size, 3);
  assert.ok(first.sittings.every((s) => s.platformState === 'prepared'));
  const retry = await f.call('zuvioCreateSittingBatch', f.T, batchReq);
  assert.equal(retry.idempotent, true);
  assert.deepEqual(retry.sittings.map((s) => s.id), first.sittings.map((s) => s.id));
  const poolAfter = await f.call('zuvioPool', f.T, {});
  assert.equal(poolAfter.usage[respItems[0].questionId].n, 3);
});

test('第二段：追加可使用班級驗證次單元權限與測試班隔離，並保留原建立冪等契約', async () => {
  const f = setupPlatform();
  const pool = await f.call('zuvioPool', f.T, {});
  const kidneyItem = pool.entries.find((e) => e.unitId === 'kidney');
  const respItem = pool.entries.find((e) => e.unitId === 'resp');
  const items = [kidneyItem, respItem].map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const exId = uuid(20);
  await f.call('zuvioCreateExam', f.T, { examId: exId, title: '腎臟加呼吸', score: 5, classIds: ['甲'], items, answerMode: 'platform' });

  // 丙班看不到 kidney，錯誤應指出班級與次單元名稱
  await assert.rejects(f.call('zuvioAddExamClasses', f.T, { examId: exId, addClassIds: ['丙'] }), /丙班.*腎臟/);
  // 不可把測試班混入正式班平台考卷
  await assert.rejects(f.call('zuvioAddExamClasses', f.T, { examId: exId, addClassIds: ['test'] }), /分開/);

  // 乙班看得到所有次單元 -> 成功追加；既有建立請求重送仍冪等
  const added = await f.call('zuvioAddExamClasses', f.T, { examId: exId, addClassIds: ['乙'] });
  assert.deepEqual(added.classIds, ['甲', '乙']);
  const retryCreate = await f.call('zuvioCreateExam', f.T, { examId: exId, title: '腎臟加呼吸', score: 5, classIds: ['甲'], items, answerMode: 'platform' });
  assert.equal(retryCreate.examId, exId);
  const got = await f.call('zuvioGetExam', f.T, { examId: exId });
  assert.deepEqual(got.classIds, ['甲', '乙']);
});

test('第二段：刪除未使用場次與考卷、撤回公告、並發競態與封存還原', async () => {
  const f = setupPlatform();
  const pool = await f.call('zuvioPool', f.T, {});
  const respItems = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 2)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const exId = uuid(30);
  await f.call('zuvioCreateExam', f.T, { examId: exId, title: '清理測試卷', score: 5, classIds: ['甲', '乙'], items: respItems, answerMode: 'platform' });
  const { sittings } = await f.call('zuvioCreateSittingBatch', f.T, {
    examId: exId,
    requestId: (await f.call('zuvioIssueBatchToken', f.T, { examId: exId })).requestId,
    items: [
      { classId: '甲', label: '甲 場', date: '2026-12-07', durationSeconds: 600 },
      { classId: '乙', label: '乙 場', date: '2026-12-07', durationSeconds: 600 },
    ],
  });
  const [sA, sB] = sittings;

  // 公告甲場與乙場後，甲場撤回公告只清甲場訊號，乙場訊號與資料保留
  const tA = await f.call('quizTeacherGet', f.T, { sittingId: sA.id });
  const tB = await f.call('quizTeacherGet', f.T, { sittingId: sB.id });
  await f.call('quizControl', f.T, { sittingId: sA.id, action: 'announce', ctl: tA.quiz.ctl, round: 0 });
  await f.call('quizControl', f.T, { sittingId: sB.id, action: 'announce', ctl: tB.quiz.ctl, round: 0 });
  assert.ok(f.db.data.has('quizSignals/C_甲'));
  assert.ok(f.db.data.has('quizSignals/C_乙'));

  // 已公告時不得直接刪除場次或考卷
  await assert.rejects(f.call('zuvioDeleteSitting', f.T, { examId: exId, sittingId: sA.id }), /撤回/);
  await assert.rejects(f.call('zuvioDeleteExam', f.T, { examId: exId }), /撤回/);

  // 撤回甲場公告 -> 清掉甲場訊號，乙場訊號仍存在；此時可刪除甲場且乙場不受影響
  const tA2 = await f.call('quizTeacherGet', f.T, { sittingId: sA.id });
  await f.call('quizControl', f.T, { sittingId: sA.id, action: 'withdraw', ctl: tA2.quiz.ctl, round: 0 });
  assert.equal(f.db.data.has('quizSignals/C_甲'), false);
  assert.equal(f.db.data.get('quizSignals/C_乙').sittingId, sB.id);

  await f.call('zuvioDeleteSitting', f.T, { examId: exId, sittingId: sA.id });
  const afterDelA = await f.call('zuvioGetExam', f.T, { examId: exId });
  assert.deepEqual(afterDelA.summary.sittings.map((s) => s.id), [sB.id]);
  assert.equal((await f.call('zuvioPool', f.T, {})).usage[respItems[0].questionId].n, 1);

  // 甲場已無進行中訊號：測「公告」與「刪除」同時發生，只有一方可成功
  const sA2 = await f.call('zuvioCreateSitting', f.T, { examId: exId, label: '甲 第2場', date: '2026-12-08', classIds: ['甲'], durationSeconds: 600 });
  const tA2b = await f.call('quizTeacherGet', f.T, { sittingId: sA2.id });
  const race = await Promise.allSettled([
    f.call('zuvioDeleteSitting', f.T, { examId: exId, sittingId: sA2.id }),
    f.call('quizControl', f.T, { sittingId: sA2.id, action: 'announce', ctl: tA2b.quiz.ctl, round: 0 }),
  ]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  // 清理甲場（若公告勝出，先撤回再刪）
  if (race[1].status === 'fulfilled') {
    const tA2c = await f.call('quizTeacherGet', f.T, { sittingId: sA2.id });
    await f.call('quizControl', f.T, { sittingId: sA2.id, action: 'withdraw', ctl: tA2c.quiz.ctl, round: 0 });
    await f.call('zuvioDeleteSitting', f.T, { examId: exId, sittingId: sA2.id });
  }

  // 封存、篩選與還原（乙場先撤回再封存與還原，仍可開啟列表與報表）
  const tBcur = await f.call('quizTeacherGet', f.T, { sittingId: sB.id });
  await f.call('quizControl', f.T, { sittingId: sB.id, action: 'withdraw', ctl: tBcur.quiz.ctl, round: 0 });
  await f.call('zuvioArchiveExam', f.T, { examId: exId, archived: true });
  assert.equal((await f.call('zuvioListExams', f.T, {})).length, 0);
  assert.equal((await f.call('zuvioListExams', f.T, { includeArchived: true })).length, 1);
  await f.call('zuvioArchiveExam', f.T, { examId: exId, archived: false });
  assert.equal((await f.call('zuvioListExams', f.T, {})).length, 1);

  // 空卷或僅含未使用場次的誤建卷可整份刪除，使用次數歸零
  const emptyExamId = uuid(32);
  await f.call('zuvioCreateExam', f.T, { examId: emptyExamId, title: '誤建卷', score: 5, classIds: ['甲'], items: respItems, answerMode: 'platform' });
  await f.call('zuvioCreateSitting', f.T, { examId: emptyExamId, label: '誤建場', date: '2026-12-08', classIds: ['甲'], durationSeconds: 600 });
  const usageBeforeDel = (await f.call('zuvioPool', f.T, {})).usage[respItems[0].questionId].n;
  await f.call('zuvioDeleteExam', f.T, { examId: emptyExamId });
  await assert.rejects(f.call('zuvioGetExam', f.T, { examId: emptyExamId }), /找不到考卷/);
  const usageAfterDel = (await f.call('zuvioPool', f.T, {})).usage[respItems[0].questionId].n;
  assert.equal(usageAfterDel, usageBeforeDel - 1);
});

test('阻擋 2：Zuvio 匯入預覽未過期擋刪場／刪卷；可注入時鐘過期後隨同刪除；併發與刪後確認回清楚錯誤', async () => {
  let fakeNow = 1_700_000_000_000;
  const f = setup(() => fakeNow);
  await makeExam(f, 40);
  const s1 = await f.call('zuvioCreateSitting', f.T, { examId: uuid(40), label: '甲第1場', date: '2026-12-08', classIds: ['甲'] });
  const { view } = await f.call('zuvioGetExam', f.T, { examId: uuid(40) });
  const students = Array.from({ length: 5 }, (_, i) => ({ studentId: 'T' + String(i + 1).padStart(3, '0'), name: '生' + i }));
  const parsed = parseZuvioMatrix(fakeZuvioExport(view, students, () => 0));

  // 建立有效預覽 -> 刪單場與刪整卷皆應被阻擋
  const pv = await f.call('zuvioImportResults', f.T, { examId: uuid(40), sittingId: s1.id, parsed });
  assert.ok(pv.previewId);
  await assert.rejects(f.call('zuvioDeleteSitting', f.T, { examId: uuid(40), sittingId: s1.id }), /預覽/);
  await assert.rejects(f.call('zuvioDeleteExam', f.T, { examId: uuid(40) }), /預覽/);
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: uuid(40) })).summary.sittings.length, 1);
  assert.ok(f.db.data.has(`courses/C/zuvioExams/${uuid(40)}/previews/${pv.previewId}`));

  // 時鐘推進至過期後（> 15 分鐘）-> 刪場成功，過期預覽一併移除
  fakeNow += 16 * 60 * 1000;
  await f.call('zuvioDeleteSitting', f.T, { examId: uuid(40), sittingId: s1.id });
  assert.equal(f.db.data.has(`courses/C/zuvioExams/${uuid(40)}/previews/${pv.previewId}`), false);
  await assert.rejects(
    f.call('zuvioImportResults', f.T, { examId: uuid(40), sittingId: s1.id, parsed, confirm: true, previewId: pv.previewId }),
    /找不到場次/,
  );

  // 新建場次與過期預覽測刪整卷：過期預覽隨卷刪除；刪後確認回「找不到考卷」
  const s2 = await f.call('zuvioCreateSitting', f.T, { examId: uuid(40), label: '甲第2場', date: '2026-12-08', classIds: ['甲'] });
  const pv2 = await f.call('zuvioImportResults', f.T, { examId: uuid(40), sittingId: s2.id, parsed });
  fakeNow += 16 * 60 * 1000;
  await f.call('zuvioDeleteExam', f.T, { examId: uuid(40) });
  assert.equal(f.db.data.has(`courses/C/zuvioExams/${uuid(40)}/previews/${pv2.previewId}`), false);
  await assert.rejects(
    f.call('zuvioImportResults', f.T, { examId: uuid(40), sittingId: s2.id, parsed, confirm: true, previewId: pv2.previewId }),
    /找不到考卷/,
  );

  // 預覽建立與刪場併發：不會留下指向已刪場次的預覽
  await makeExam(f, 41);
  const s3 = await f.call('zuvioCreateSitting', f.T, { examId: uuid(41), label: '併發場', date: '2026-12-08', classIds: ['甲'] });
  const race = await Promise.allSettled([
    f.call('zuvioImportResults', f.T, { examId: uuid(41), sittingId: s3.id, parsed }),
    f.call('zuvioDeleteSitting', f.T, { examId: uuid(41), sittingId: s3.id }),
  ]);
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  const exAfter = (await f.call('zuvioGetExam', f.T, { examId: uuid(41) })).summary;
  const previewsAfter = [...f.db.data.keys()].filter((k) => k.startsWith(`courses/C/zuvioExams/${uuid(41)}/previews/`));
  if (exAfter.sittings.length === 0) assert.equal(previewsAfter.length, 0, '場次已刪不該留預覽');
  else assert.equal(previewsAfter.length, 1, '預覽勝出則場次應保留');
});

test('阻擋 3：刪場或刪整卷後批次重送不得回傳失效場次，batchRequests 隨卷清除', async () => {
  const f = setupPlatform();
  const pool = await f.call('zuvioPool', f.T, {});
  const respItems = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 2)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const exA = uuid(50);
  await f.call('zuvioCreateExam', f.T, { examId: exA, title: '批次防幽靈A', score: 5, classIds: ['甲', '乙', '丙'], items: respItems, answerMode: 'platform' });
  const reqIdA = (await f.call('zuvioIssueBatchToken', f.T, { examId: exA })).requestId;
  const batchA = {
    examId: exA, requestId: reqIdA,
    items: [
      { classId: '甲', label: '甲場', date: '2026-12-08', durationSeconds: 600 },
      { classId: '乙', label: '乙場', date: '2026-12-08', durationSeconds: 600 },
      { classId: '丙', label: '丙場', date: '2026-12-08', durationSeconds: 600 },
    ],
  };
  const createdA = await f.call('zuvioCreateSittingBatch', f.T, batchA);
  assert.equal(createdA.sittings.length, 3);
  // 刪除其中一場後用同 requestId 重送 -> 拒絕，其餘兩場不受影響
  await f.call('zuvioDeleteSitting', f.T, { examId: exA, sittingId: createdA.sittings[0].id });
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, batchA), /這批場次已被刪除或考卷已不存在/);
  assert.deepEqual((await f.call('zuvioGetExam', f.T, { examId: exA })).summary.sittings.map((s) => s.id),
    [createdA.sittings[1].id, createdA.sittings[2].id]);
  // 用同 requestId 不同內容重送 -> 拒絕識別碼已被使用
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    ...batchA, items: batchA.items.map((x) => ({ ...x, label: x.label + '2' })),
  }), /識別碼已被使用/);

  // 刪整卷 -> batchRequests 清除，同 requestId 重送回錯誤且無新文件
  const exB = uuid(52);
  await f.call('zuvioCreateExam', f.T, { examId: exB, title: '批次防幽靈B', score: 5, classIds: ['甲', '乙', '丙'], items: respItems, answerMode: 'platform' });
  const reqIdB = (await f.call('zuvioIssueBatchToken', f.T, { examId: exB })).requestId;
  const batchB = { ...batchA, examId: exB, requestId: reqIdB };
  await f.call('zuvioCreateSittingBatch', f.T, batchB);
  assert.equal([...f.db.data.keys()].filter((k) => k.startsWith(`courses/C/zuvioExams/${exB}/batchRequests/`)).length, 1);
  await f.call('zuvioDeleteExam', f.T, { examId: exB });
  assert.equal([...f.db.data.keys()].filter((k) => k.startsWith(`courses/C/zuvioExams/${exB}/batchRequests/`)).length, 0);
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, batchB), /找不到考卷/);
  assert.equal([...f.db.data.keys()].filter((k) => k.includes(exB)).length, 0);
});

test('反覆建刪收據上限與交易內情緒使用證據保護', async () => {
  let fakeNow = 1_760_000_000_000;
  const f = setupPlatform(() => fakeNow);
  const pool = await f.call('zuvioPool', f.T, {});
  const respItems = pool.entries.filter((e) => e.unitId === 'resp').slice(0, 2)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: ['a', 'b', 'c', 'd'] }));
  const exCap = uuid(60);
  await f.call('zuvioCreateExam', f.T, { examId: exCap, title: '收據上限卷', score: 5, classIds: ['甲'], items: respItems, answerMode: 'platform' });
  const tokCap = async () => (await f.call('zuvioIssueBatchToken', f.T, { examId: exCap })).requestId;
  // 未簽章的舊式 UUID 必須被拒
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: uuid(99),
    items: [{ classId: '甲', label: '未簽章', date: '2026-12-08', durationSeconds: 600 }],
  }), /憑證無效/);
  let firstReqId = '';
  let lastReqId = '';
  for (let i = 0; i < 35; i++) {
    fakeNow += 1000;
    const reqId = await tokCap();
    if (i === 0) firstReqId = reqId;
    lastReqId = reqId;
    const created = await f.call('zuvioCreateSittingBatch', f.T, {
      examId: exCap, requestId: reqId,
      items: [{ classId: '甲', label: `循環${i}`, date: '2026-12-08', durationSeconds: 600 }],
    });
    await f.call('zuvioDeleteSitting', f.T, { examId: exCap, sittingId: created.sittings[0].id });
  }
  const receipts = [...f.db.data.keys()].filter((k) => k.startsWith(`courses/C/zuvioExams/${exCap}/batchRequests/`));
  assert.ok(receipts.length <= 30, `expected <= 30 receipts, got ${receipts.length}`);
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: firstReqId,
    items: [{ classId: '甲', label: '循環0', date: '2026-12-08', durationSeconds: 600 }],
  }), /過期或失效/);
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: lastReqId,
    items: [{ classId: '甲', label: '這批場次已被刪除或考卷已不存在' ? '循環34' : '循環34', date: '2026-12-08', durationSeconds: 600 }],
  }), /這批場次已被刪除或考卷已不存在/);
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: exCap })).summary.sittings.length, 0);

  // 7 天 TTL：有效期內（+6天）可正常重送；超過 7 天（+8天）清理前後皆拒收且不重建場次
  const ttlReqId = await tokCap();
  const ttlBatch = {
    examId: exCap, requestId: ttlReqId,
    items: [{ classId: '甲', label: '期限場', date: '2026-12-08', durationSeconds: 600 }],
  };
  await f.call('zuvioCreateSittingBatch', f.T, ttlBatch);
  fakeNow += 6 * 24 * 60 * 60 * 1000;
  assert.equal((await f.call('zuvioCreateSittingBatch', f.T, ttlBatch)).idempotent, true);
  fakeNow += 2 * 24 * 60 * 60 * 1000;
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, ttlBatch), /過期或失效/);
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: exCap })).summary.sittings.length, 1);
  await f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: await tokCap(),
    items: [{ classId: '甲', label: '觸發清理', date: '2026-12-08', durationSeconds: 600 }],
  });
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, ttlBatch), /過期或失效/);
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: exCap })).summary.sittings.length, 2);

  // 退休清單滿額（>1000 筆）溢出：在憑證「仍在七天有效期内」跨水位拒收且零寫入，並驗證正規化與延後首次建場清理
  // 先驗證前導零非正規化憑證被拒
  const leadZeroTok = firstReqId.replace(/^bt1\./, 'bt1.0');
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: leadZeroTok,
    items: [{ classId: '甲', label: '前導零', date: '2026-12-08', durationSeconds: 600 }],
  }), /憑證無效/);

  // 有效期內跨退休水位拒收且零寫入
  const validTok = await tokCap();
  const validDel = await f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: validTok,
    items: [{ classId: '甲', label: '有效期內淘汰場', date: '2026-12-08', durationSeconds: 600 }],
  });
  await f.call('zuvioDeleteSitting', f.T, { examId: exCap, sittingId: validDel.sittings[0].id });
  const retiredKey = `courses/C/zuvioExams/${exCap}/batchMeta/retired`;
  const curRetired = f.db.data.get(retiredKey) || { cutoffSeq: 0, entries: [] };
  const filler = Array.from({ length: 1000 }, (_, idx) => ({ key: `filler_${idx}`, seq: 1000 + idx }));
  f.db.data.set(retiredKey, { cutoffSeq: curRetired.cutoffSeq || 0, entries: [...curRetired.entries, ...filler], updatedAt: fakeNow });
  const keyDoc = f.db.data.get('courses/C/zuvioMeta/batchKey');
  const validSeq = Number(validTok.split('.')[1]);
  f.db.data.set('courses/C/zuvioMeta/batchKey', { ...keyDoc, seq: Math.max(keyDoc.seq || 0, 2100) });
  // 僅推進 1 秒（遠小於 7 天效期），建立 31 次觸發收據淘汰 + 退休溢出
  for (let i = 0; i < 31; i++) {
    fakeNow += 1000;
    const c = await f.call('zuvioCreateSittingBatch', f.T, {
      examId: exCap, requestId: await tokCap(),
      items: [{ classId: '甲', label: `水位移_${i}`, date: '2026-12-08', durationSeconds: 600 }],
    });
    await f.call('zuvioDeleteSitting', f.T, { examId: exCap, sittingId: c.sittings[0].id });
  }
  const retiredAfter = f.db.data.get(retiredKey);
  assert.equal(retiredAfter.entries.length, 1000);
  assert.ok(retiredAfter.cutoffSeq >= validSeq, `cutoffSeq=${retiredAfter.cutoffSeq} should >= validSeq=${validSeq}`);
  const sittingsBeforeOverflow = (await f.call('zuvioGetExam', f.T, { examId: exCap })).summary.sittings.length;
  const ctrlsBeforeOverflow = [...f.db.data.keys()].filter((k) => k.startsWith('courses/C/platformQuizzes/')).length;
  const usageBeforeOverflow = (await f.call('zuvioPool', f.T, {})).usage[respItems[0].questionId].n;
  await assert.rejects(f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: validTok,
    items: [{ classId: '甲', label: '有效期內淘汰場', date: '2026-12-08', durationSeconds: 600 }],
  }), /過期或失效/);
  assert.equal((await f.call('zuvioGetExam', f.T, { examId: exCap })).summary.sittings.length, sittingsBeforeOverflow);
  assert.equal([...f.db.data.keys()].filter((k) => k.startsWith('courses/C/platformQuizzes/')).length, ctrlsBeforeOverflow);
  assert.equal((await f.call('zuvioPool', f.T, {})).usage[respItems[0].questionId].n, usageBeforeOverflow);

  // 延後首次建場：第 0 天簽發，第 6 天首次提交，第 7 天到期後觸發清理即依 expiresAt 移除收據
  const delayedTok = await tokCap();
  fakeNow += 6 * 24 * 60 * 60 * 1000;
  await f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: delayedTok,
    items: [{ classId: '甲', label: '延後首次', date: '2026-12-08', durationSeconds: 600 }],
  });
  fakeNow += 1 * 24 * 60 * 60 * 1000;
  await f.call('zuvioCreateSittingBatch', f.T, {
    examId: exCap, requestId: await tokCap(),
    items: [{ classId: '甲', label: '到期即清理', date: '2026-12-08', durationSeconds: 600 }],
  });
  const delayedBatchKeys = [...f.db.data.keys()].filter((k) => k.startsWith(`courses/C/zuvioExams/${exCap}/batchRequests/`));
  assert.equal(delayedBatchKeys.some((k) => f.db.data.get(k)?.requestId === delayedTok), false, '延後首次建場收據應依 expiresAt 於第7天清理');
  await f.call('zuvioDeleteExam', f.T, { examId: exCap });

  // 報表寫考前快取與刪單場／刪整卷併發：若刪除勝出，不得留下孤立 prep 快取
  const cDoc = f.db.data.get('courses/C');
  cDoc.features = { ...(cDoc.features || {}), zuvioMood: true };
  for (const mode of ['deleteSitting', 'deleteExam']) {
    const exPrep = uuid(mode === 'deleteSitting' ? 62 : 63);
    await f.call('zuvioCreateExam', f.T, { examId: exPrep, title: `快取併發_${mode}`, score: 5, classIds: ['甲'], items: respItems, answerMode: 'zuvio' });
    const sp = await f.call('zuvioCreateSitting', f.T, { examId: exPrep, label: 'P1', date: '2026-12-08', classIds: ['甲'], startsAt: fakeNow - 1000 });
    await Promise.allSettled([
      f.call('zuvioReport', f.T, { examId: exPrep, sittingIds: [sp.id], classId: '甲', threshold: 80 }),
      mode === 'deleteSitting'
        ? f.call('zuvioDeleteSitting', f.T, { examId: exPrep, sittingId: sp.id })
        : f.call('zuvioDeleteExam', f.T, { examId: exPrep }),
    ]);
    const prepKey = `courses/C/zuvioExams/${exPrep}/prep/${sp.id}`;
    const examExists = f.db.data.has(`courses/C/zuvioExams/${exPrep}`);
    const sittingExists = examExists && (f.db.data.get(`courses/C/zuvioExams/${exPrep}`).sittings || []).some((s) => s.id === sp.id);
    if (!sittingExists) assert.equal(f.db.data.has(prepKey), false, `${mode}: 刪除後不應殘留 prep 快取`);
  }

  // moodResponses 存在且 moodState 切走後，刪場與刪卷皆須拒絕
  const exMood = uuid(61);
  await f.call('zuvioCreateExam', f.T, { examId: exMood, title: '情緒交易保護', score: 5, classIds: ['甲'], items: respItems, answerMode: 'zuvio' });
  const sm = await f.call('zuvioCreateSitting', f.T, { examId: exMood, label: 'M1', date: '2026-12-08', classIds: ['甲'] });
  f.db.data.set(`courses/C/zuvioExams/${exMood}/moods/${sm.id}/responses/uS1`, {
    uid: 'uS1', studentId: 'S1', classId: '甲', mood: 'calm', submittedAt: fakeNow,
  });
  await assert.rejects(f.call('zuvioDeleteSitting', f.T, { examId: exMood, sittingId: sm.id }), /已有作答或情緒紀錄/);
  await assert.rejects(f.call('zuvioDeleteExam', f.T, { examId: exMood }), /已有情緒簽到紀錄/);
});
