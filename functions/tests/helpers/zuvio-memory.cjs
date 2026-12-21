// 試務中心測試共用：由 zuvio-exams.test.cjs 的記憶體 Firestore 與合成課程複製而來（未改原檔）。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createZuvioHandlers } = require('../../lib/functions/src/zuvioExams.js');
const { parseZuvioMatrix } = require('../../lib/shared/zuvio.js');
const { fakeZuvioExport } = require('../../lib/shared/zuvioSample.js');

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
  // 欄位名稱為字串；FieldPath.documentId() 等非字串物件視為文件 ID。
  const fieldOf = (d, f) => (typeof f === 'string' ? d.data()[f] : d.id);
  const cmp = (a, b) => (a === b ? 0 : a > b ? 1 : -1);
  const match = (d, [f, op, v]) => {
    const x = fieldOf(d, f);
    switch (op) {
      case '==': return x === v;
      case 'in': return Array.isArray(v) && v.includes(x);
      case '>': return x !== undefined && x > v;
      case '>=': return x !== undefined && x >= v;
      case '<': return x !== undefined && x < v;
      case '<=': return x !== undefined && x <= v;
      default: return false;
    }
  };
  function collection(p, filters = [], orders = [], lim = Infinity, after = null) {
    const q = {
      path: p,
      doc: (id = randomUUID()) => ref(p + '/' + id),
      where: (f, op, v) => collection(p, [...filters, [f, op, v]], orders, lim, after),
      orderBy: (f, dir = 'asc') => collection(p, filters, [...orders, [f, dir]], lim, after),
      limit: (n) => collection(p, filters, orders, n, after),
      startAfter: (...values) => collection(p, filters, orders, lim, values),
      async get() {
        let docs = [...data.keys()].filter((k) => k.startsWith(p + '/') && k.split('/').length === p.split('/').length + 1).map(snap);
        docs = docs.filter((d) => filters.every((w) => match(d, w)));
        const sortCmp = (a, b) => {
          for (const [f, dir] of orders) {
            const c = cmp(fieldOf(a, f), fieldOf(b, f));
            if (c) return dir === 'desc' ? -c : c;
          }
          return 0;
        };
        if (orders.length) docs.sort(sortCmp);
        if (after) docs = docs.filter((d) => {
          for (let i = 0; i < orders.length && i < after.length; i++) {
            const c = cmp(fieldOf(d, orders[i][0]), after[i]);
            if (c) return orders[i][1] === 'desc' ? c < 0 : c > 0;
          }
          return false;
        });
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
    getAll: (...refs) => Promise.all(refs.map((x) => x.get())),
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
const W8 = readFileSync(path.join(__dirname, '../../../tests/fixtures/zuvio/W8-import.csv'), 'utf8').replace(/^﻿/, '').split('\r\n')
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
module.exports = { memoryDb, setup, setupPlatform, uuid };
