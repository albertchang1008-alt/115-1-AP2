// 完成度看板 V2 後端驗證：只在本機 Firestore 模擬器上，用合成資料執行真正的後端 handlers。
// 執行：npm run completion:emulator
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') || !/^demo-/.test(process.env.GCLOUD_PROJECT || ''))
  throw Error('Local demo Emulator only');
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const h = require('../functions/lib/functions/src/index.js');
const { Firestore, getFirestore, FieldValue, Timestamp, DocumentReference, Query, Transaction } = require('firebase-admin/firestore');
const { classCompletionSummary, withoutArchivedChapters, completionBoardCourse, allClassCompletionSummary } = require('../functions/lib/shared/completionBoard.js');
const { completion, chapterCompletion, orderedChapters } = require('../functions/lib/shared/model.js');
const { completionCourse } = require('../functions/lib/functions/src/features.js');
const { BOARD_OVERLAP_MS } = require('../functions/lib/functions/src/completionBoard.js');
const db = getFirestore();
// 前端共用計算不在後端編譯範圍，直接打包原始碼來驗證。
const bundle = (code) => import('data:text/javascript;base64,' + Buffer.from(buildSync({
  stdin: { contents: code, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node',
}).outputFiles[0].contents).toString('base64'));
const front = await bundle(`export * from './shared/completionDetail'; export { rowsSummary, boardCodes, boardChapters, unpackBoard } from './shared/completionBase'; export { boardStudents, currentClassCourse } from './shared/completionBoard'; export { addTiming } from './shared/timingStats'; export * from './shared/studentUsage';`);

// ---- 讀寫筆數：以 SDK 呼叫計，空查詢算 1 讀，與計費規則相同。 ----
const io = { reads: 0, writes: 0 };
const patch = (type, name, count) => {
  const original = type.prototype[name];
  type.prototype[name] = function (...args) { return count(original.apply(this, args)); };
};
const read = (p) => p.then((s) => { io.reads += s.docs ? Math.max(1, s.docs.length) : 1; return s; });
const write = (r) => { io.writes++; return r; };
patch(DocumentReference, 'get', read);
patch(Query, 'get', read);
patch(Transaction, 'get', read);
// 單筆 get 內部也走 getAll，上面已算過，這裡只補計一次讀多份的呼叫。
patch(Firestore, 'getAll', (p) => p.then((docs) => { if (docs.length > 1) io.reads += docs.length; return docs; }));
for (const name of ['set', 'update', 'create', 'delete']) { patch(DocumentReference, name, write); patch(Transaction, name, write); }
const measure = async (fn) => { io.reads = io.writes = 0; const value = await fn(); return { value, ...io }; };

const teacher = { uid: 'teacher', token: { teacher: true } };
const mail = (cid, cl, i) => `${cl}-${i}@${cid}.example.test`.toLowerCase();
const uidOf = (cid, cl, i) => `${cid}-${cl}-${i}`;
const student = (cid, cl, i) => ({ uid: uidOf(cid, cl, i), token: { email: mail(cid, cl, i), email_verified: true, firebase: { sign_in_provider: 'google.com' } } });
const act = (id, type, extra = {}) => ({ id, type, title: id, description: '', phase: 'after', url: 'https://example.edu/' + id, required: true, ...extra });
const chapter = (title, activities = [], extra = {}) => ({ title, description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities, ...extra });
const unit = (id, group, extra = {}) => ({ id, title: id, group, description: '', bankVersion: 'v1', activities: [], required: true, threshold: 80, opensAt: '', dueAt: '', visibility: 'current', ...extra });
const courseOf = (cid, classIds) => ({
  id: cid, title: '合成課程', term: '', description: '', sheetsUrl: '', classIds,
  units: [unit('u1', '甲'), unit('u2', '甲'), unit('u3', '乙'), unit('u4', '丙'), unit('u5', '丁'), unit('u6', '舊', { visibility: 'archived' })],
  chapters: {
    甲: chapter('甲', [act('material', 'html', { tracking: 'interactive', materialVersion: 'v1' })]),
    乙: chapter('乙', [act('video', 'youtube')]),
    丙: chapter('丙', [act('reflect', 'reflection', { reflection: { allowEdit: true, prompts: [{ id: 'q', kind: 'text', text: '合成題目', required: true, maxLength: 50 }] } })]),
    丁: chapter('丁', [act('work', 'assignment', { assignment: { opensAt: '', dueAt: '2099-01-01T00:00', closesAt: '', maxFiles: 2, allowResubmit: true } })]),
    舊: chapter('舊'),
    來源: chapter('來源', [act('moved', 'link')]),
  },
  chapterOrder: ['甲', '乙', '丙', '丁', '舊', '來源'],
});
const root = (cid) => db.doc('courses/' + cid);
const progressRef = (cid, uid) => db.doc(`courses/${cid}/progress/${uid}`);
const board = (cid, cl) => db.doc(`courses/${cid}/completionBoard/${encodeURIComponent(cl)}`);
const enroll = (cid, cl, i, extra = {}) => db.doc(`enrollments/${cid}__${mail(cid, cl, i)}`).set({
  courseId: cid, classId: cl, studentId: `${cl}${String(i).padStart(3, '0')}`, email: mail(cid, cl, i), name: '合成學生', enabled: true, ...extra,
});
// 種子資料是更新前就有的帳號（沒有 accountChangedAt）；login 走正式登入流程。
const oldAccount = (cid, cl, i) => db.doc('profiles/' + uidOf(cid, cl, i)).set({ email: mail(cid, cl, i) });
const login = (cid, cl, i, uid = uidOf(cid, cl, i)) => run('bootstrap', { ...student(cid, cl, i), uid }, {});
const touchRoster = (cid) => root(cid).update({ rosterUpdatedAt: Date.now() + Math.random() });
async function seed(cid, sizes, { progress = () => null, loggedIn = () => true } = {}) {
  const course = courseOf(cid, Object.keys(sizes));
  await root(cid).set({ teacherIds: ['teacher'], rosterVersion: 2, rosterUpdatedAt: 1, features: { assignments: true }, classIds: course.classIds, draft: course, published: course });
  for (const u of course.units) {
    await db.doc(`banks/${cid}_${u.id}_v1`).set({ count: 2, chunks: [], questionOptions: { q0: ['a', 'b'], q1: ['a', 'b'] } });
    await db.doc(`banks/${cid}_${u.id}_v1/grading/answers`).set({ answers: { q0: 'a', q1: 'a' } });
  }
  for (const [cl, size] of Object.entries(sizes)) await Promise.all(Array.from({ length: size }, async (_, i) => {
    await enroll(cid, cl, i);
    if (loggedIn(cl, i)) await oldAccount(cid, cl, i);
    const p = progress(cl, i);
    if (p) await progressRef(cid, uidOf(cid, cl, i)).set(p);
  }));
}
const run = (name, auth, data) => h[name].run({ auth, data });
const wire = (cid, data = {}) => run('getCompletionBoard', teacher, { courseId: cid, ...data });
const open = async (cid, data) => front.unpackBoard(await wire(cid, data));
let seq = 0;
const attempt = (cid, unitId, { correct = 2, mode = 'quiz', full = true, ...extra } = {}) => ({
  id: 'attempt-' + ++seq, courseId: cid, unitId, version: 'v1', mode, full, clientAt: Date.now(), duration: 20, leaveCount: 0, leaveSeconds: 0, score: 0,
  answers: ['q0', 'q1'].map((questionId, i) => ({ questionId, selected: i < correct ? 'a' : 'b', correct: false, seconds: 10 })), ...extra,
});
const submit = (cid, cl, i, unitId, extra) => run('submitAttempt', student(cid, cl, i), { attempt: attempt(cid, unitId, extra) });
const files = new Map();
const bucket = {
  file: (path) => ({ getMetadata: async () => { if (!files.has(path)) throw Error('missing'); return [{ contentType: 'image/jpeg', size: '1000' }]; }, delete: async () => files.delete(path) }),
  getFiles: async ({ prefix }) => [[...files.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }))],
};
const assignments = h.assignmentHandlersFor(() => bucket);
const { assignmentPath } = require('../functions/lib/shared/assignment.js');
const actions = {
  達標: (cid, cl, i) => submit(cid, cl, i, 'u1'),
  未達標: (cid, cl, i) => submit(cid, cl, i, 'u2', { correct: 1 }),
  閃卡: (cid, cl, i) => submit(cid, cl, i, 'u3', { mode: 'flashcard', full: false }),
  未列成績: (cid, cl, i) => submit(cid, cl, i, 'u4', { duration: 700, leaveCount: 9, leaveSeconds: 600 }),
  綜合練習: (cid, cl, i) => run('submitMixedAttempts', student(cid, cl, i), { attempts: ['u3', 'u5'].map((u) => attempt(cid, u, { full: false })) }),
  影片完成: (cid, cl, i) => run('saveActivity', student(cid, cl, i), { courseId: cid, unitId: 'u3', chapterName: '乙', activityId: 'video', position: 1, completed: true }),
  影片改回未完成: (cid, cl, i) => run('saveActivity', student(cid, cl, i), { courseId: cid, unitId: 'u3', chapterName: '乙', activityId: 'video', position: 0.5, completed: false }),
  教材只開啟: (cid, cl, i) => run('saveLearningEvents', student(cid, cl, i), { courseId: cid, unitId: 'u1', chapterName: '甲', activityId: 'material', materialVersion: 'v1', events: [{ id: 'e' + ++seq, type: 'explore', nodeId: 'n1', sid: 's' + seq }] }),
  教材完成: (cid, cl, i) => run('saveLearningEvents', student(cid, cl, i), { courseId: cid, unitId: 'u1', chapterName: '甲', activityId: 'material', materialVersion: 'v1', events: [{ id: 'e' + ++seq, type: 'completed', sid: 's' + seq }] }),
  反思: (cid, cl, i) => run('saveReflection', student(cid, cl, i), { courseId: cid, chapterId: '丙', activityId: 'reflect', answers: { q: '合成回答' } }),
  作業: (cid, cl, i) => {
    const fileId = 'file-' + String(++seq).padStart(8, '0');
    files.set(assignmentPath(cid, 'chapter:丁_work', uidOf(cid, cl, i), fileId), 1);
    return assignments.submitAssignment.run({ auth: student(cid, cl, i), data: { courseId: cid, chapterId: '丁', activityId: 'work', fileIds: [fileId] } });
  },
};
const updatedAt = async (cid, cl, i) => (await progressRef(cid, uidOf(cid, cl, i)).get()).data()?.completionUpdatedAt;

/** 對照組：不用底、不用快取，直接從名冊、帳號與原始進度以原本的公式重算。 */
async function raw(cid, cl) {
  const c = (await root(cid).get()).data(), published = completionCourse(c);
  const roster = (await db.collection('enrollments').where('courseId', '==', cid).where('classId', '==', cl).get()).docs.map((d) => d.data());
  const enabled = roster.filter((r) => r.enabled === true && !r.test);
  const accounts = new Map((await db.collection('profiles').get()).docs
    .sort((a, b) => (a.data().accountChangedAt?.toMillis() || 0) - (b.data().accountChangedAt?.toMillis() || 0)).map((d) => [d.data().email, d.id]));
  const rows = await Promise.all(enabled.map(async (r) => {
    const uid = accounts.get(r.email) || '', p = uid && (await progressRef(cid, uid).get()).data();
    return { ...r, uid, progress: { ...p, units: p?.units || {}, activities: p?.activities || {} } };
  }));
  return { published, roster, rows };
}
async function expected(cid, cl) {
  const { published, rows } = await raw(cid, cl);
  // 新順序：先套班級範圍，再拿掉該班已全部考完的單元。
  const view = withoutArchivedChapters(completionBoardCourse(published, cl));
  const { overdue: _overdue, ...s } = classCompletionSummary(view, cl, rows, Date.now());
  // 沒有可完成項目的單元不列完成率。
  for (const [name, rate] of Object.entries(s.rates))
    if (!chapterCompletion(view, name, { units: {}, activities: {} }).totalRequired) Object.assign(rate, { done: 0, total: 0, percent: null });
  return s;
}
/** 底裡每位學生、每個單元的代碼都要與原始資料重算相同，不只比完成人數。 */
async function sameCodes(cid, cl, label) {
  const { published, rows } = await raw(cid, cl), base = await stored(cid, cl), course = completionBoardCourse(published, cl);
  const sort = (list) => list.map((r) => [r.k, r.u, r.s].join('|')).sort();
  assert.deepEqual([...base.chapters].sort(), [...front.boardChapters(published, cl)].sort(), label);
  assert.deepEqual(sort(base.rows), sort(rows.map((r) => ({ k: r.studentId, u: r.uid, s: front.boardCodes(course, base.chapters, r.progress) }))), `${label}：${cl} 每列代碼`);
}
async function same(cid, label, opened) {
  const r = opened || await open(cid);
  for (const x of r.classes) {
    assert.equal(x.status, 'ok', label + x.classId);
    assert.deepEqual(x.summary, await expected(cid, x.classId), `${label}：${x.classId} 增量與原始重算不同`);
    await sameCodes(cid, x.classId, label);
  }
  return r;
}
const stored = async (cid, cl) => (await board(cid, cl).get()).data();
/** 把時間往前移，模擬「很久以前算好的底」；進度時間一起移，相對關係不變。 */
async function age(cid, classes, ms) {
  const back = (t) => Timestamp.fromMillis(t.toMillis() - ms);
  for (const cl of classes) { const b = await stored(cid, cl); await board(cid, cl).update({ watermark: back(b.watermark), lastFullAt: b.lastFullAt - ms, computedAt: b.computedAt - ms });
    const ref = db.doc(`courses/${cid}/statsPrivate/roster_${cl}`), r = (await ref.get()).data();
    await ref.update({ accountsAt: r.accountsAt - ms, builtAt: r.builtAt - ms, expiresAt: r.expiresAt - ms }); }
  for (const d of (await db.collection('profiles').where('accountChangedAt', '>', Timestamp.fromMillis(0)).get()).docs) await d.ref.update({ accountChangedAt: back(d.data().accountChangedAt) });
  for (const d of (await db.collection(`courses/${cid}/progress`).get()).docs) if (d.data().completionUpdatedAt) await d.ref.update({ completionUpdatedAt: back(d.data().completionUpdatedAt) });
}
/** 在下一次存回交易開始前插入動作，重現計算途中發生的變動。skip：先略過幾次交易（整班重算會先存名冊快取）。 */
async function during(action, work, skip = 0) {
  const original = db.runTransaction;
  let fired = false;
  db.runTransaction = async function (...args) {
    if (skip-- <= 0 && !fired) { fired = true; db.runTransaction = original; await action(); }
    return original.apply(db, args);
  };
  try { const r = await work(); assert.ok(fired, '沒有進入存回交易'); return r; } finally { db.runTransaction = original; }
}

const report = {};
const cases = {
  async '每種寫入各做一次，增量與原始重算相同；重送與只開啟教材不更新時間'() {
    const cid = 'writes';
    await seed(cid, { A: 3, B: 2 });
    await same(cid, '第一次');
    assert.equal((await stored(cid, 'A')).revision, 1);
    for (const [name, action] of Object.entries(actions)) {
      const before = await updatedAt(cid, 'A', 0);
      await action(cid, 'A', 0);
      const after = await updatedAt(cid, 'A', 0);
      if (name === '未列成績') assert.deepEqual([(await progressRef(cid, uidOf(cid, 'A', 0)).get()).data().units.u4].map((u) => [u.best, u.attempts]), [[-1, 1]]);
      if (name === '教材只開啟') assert.deepEqual(after, before, name);
      else assert.ok(after instanceof Timestamp && (!before || after.toMillis() > before.toMillis()), name);
      const full = (await stored(cid, 'A')).lastFullAt;
      await same(cid, name);
      assert.equal((await stored(cid, 'A')).lastFullAt, full, name + ' 不應整班重算');
    }
    const again = attempt(cid, 'u1');
    await run('submitAttempt', student(cid, 'A', 1), { attempt: again });
    const t = await updatedAt(cid, 'A', 1);
    assert.equal((await run('submitAttempt', student(cid, 'A', 1), { attempt: again })).duplicate, true);
    const mixed = { attempts: [attempt(cid, 'u3', { full: false })] };
    await run('submitMixedAttempts', student(cid, 'A', 2), structuredClone(mixed));
    const m = await updatedAt(cid, 'A', 2);
    await run('submitMixedAttempts', student(cid, 'A', 2), structuredClone(mixed));
    assert.deepEqual([await updatedAt(cid, 'A', 1), await updatedAt(cid, 'A', 2)], [t, m], '重送不更新時間');
  },
  async '合併單元：進度更新時間、條件改變而整班重算，結果正確'() {
    const cid = 'merge';
    await seed(cid, { A: 3 }, { progress: (_cl, i) => (i ? null : { units: {}, activities: { 'chapter:來源_moved': { position: 1, completed: true, updatedAt: 1 } } }) });
    await same(cid, '合併前');
    const before = await stored(cid, 'A');
    const data = { courseId: cid, sourceName: '來源', targetName: '乙' };
    const { confirmationToken } = await run('mergeChapter', teacher, { ...data, preview: true });
    await run('mergeChapter', teacher, { ...data, confirmationToken });
    assert.ok(await updatedAt(cid, 'A', 0) instanceof Timestamp);
    assert.equal(await updatedAt(cid, 'A', 1), undefined);
    await same(cid, '合併後');
    const after = await stored(cid, 'A');
    assert.notEqual(after.fingerprint, before.fingerprint);
    assert.ok(after.lastFullAt > before.lastFullAt);
  },
  async '舊進度缺時間、班級或活動欄位也算得到；三條相容寫入保留欄位且不更新時間'() {
    const cid = 'legacy';
    await seed(cid, { A: 5 }, { progress: (_cl, i) => [{ units: { u1: { best: 100, attempts: 1 } } }, { activities: { 'chapter:乙_video': { completed: true } } }, {}, { uid: 'x', classId: '舊班', units: { u3: { best: 90, attempts: 1 } }, activities: {} }, null][i] });
    const r = await same(cid, '舊資料');
    assert.equal(r.classes[0].summary.count, 5);
    await actions.達標(cid, 'A', 0);
    const t = await updatedAt(cid, 'A', 0);
    const plan = await run('rebuildStats', teacher, { courseId: cid, classId: 'A' });
    await run('rebuildStats', teacher, { courseId: cid, classId: 'A', dryRun: false, confirm: true, planHash: plan.planHash, cursor: 0, limit: 5 });
    await root(cid).update({ 'features.singleWindow': true });
    await run('windowDisplaced', student(cid, 'A', 0), { courseId: cid, context: { kind: 'material', key: 'chapter:甲_material' } });
    assert.deepEqual(await updatedAt(cid, 'A', 0), t);
    assert.ok((await progressRef(cid, uidOf(cid, 'A', 0)).get()).data().windowSwitches);
    await same(cid, '相容寫入後');
  },
  async '未登入、首次登入、停用、轉班、換信箱、test 班'() {
    const cid = 'roster';
    await seed(cid, { A: 4, B: 3, test: 2 }, { loggedIn: (_cl, i) => i !== 1 });
    let r = await same(cid, '有人未登入');
    assert.deepEqual([r.classes.map((x) => x.classId), r.testClasses, r.total.count], [['A', 'B'], ['test'], 7]);
    await login(cid, 'A', 1); // 首次登入、尚未作答
    await same(cid, '首次登入');
    assert.equal((await stored(cid, 'A')).rows.find((x) => x.k === 'A001').u, uidOf(cid, 'A', 1));
    await login(cid, 'B', 1); // 首次登入後立即作答
    await actions.達標(cid, 'B', 1);
    await same(cid, '首次登入並作答');
    assert.equal((await stored(cid, 'B')).lastFullAt < Date.now(), true);
    await actions.影片完成(cid, 'A', 0);
    await enroll(cid, 'A', 3, { enabled: false }); await touchRoster(cid);
    r = await same(cid, '停用');
    assert.equal(r.classes[0].summary.count, 3);
    const [fa, fb] = [(await stored(cid, 'A')).lastFullAt, (await stored(cid, 'B')).lastFullAt];
    await enroll(cid, 'A', 0, { classId: 'B' }); await touchRoster(cid); // 進度裡的 classId 仍是 A
    r = await same(cid, '轉班');
    assert.deepEqual(r.classes.map((x) => x.summary.count), [2, 4]);
    assert.ok((await stored(cid, 'A')).lastFullAt > fa && (await stored(cid, 'B')).lastFullAt > fb, '新舊兩班都重算');
    await actions.未達標(cid, 'A', 0); // 轉班後作答
    await same(cid, '轉班後作答');
    await db.doc(`enrollments/${cid}__${mail(cid, 'A', 2)}`).delete(); // 換信箱：新帳號沒有進度
    await db.doc(`enrollments/${cid}__new@example.test`).set({ courseId: cid, classId: 'A', studentId: 'A002', email: 'new@example.test', name: '', enabled: true });
    await touchRoster(cid);
    await same(cid, '換信箱');
    r = await open(cid, { classId: 'test' });
    assert.deepEqual([r.classes[0].summary.count, r.total], [2, null]);
    assert.deepEqual(r.classes[0].summary, await expected(cid, 'test'));
    // 別班名冊異動只重讀名冊，不重算沒有變動的班。
    const same0 = (await stored(cid, 'A')).lastFullAt;
    await enroll(cid, 'B', 9); await touchRoster(cid);
    await same(cid, '別班新增');
    assert.equal((await stored(cid, 'A')).lastFullAt, same0);
  },
  async '條件改變只重算受影響的班；移到已考完不重算；滿七天、舊格式與手動會重算'() {
    const cid = 'conditions';
    await seed(cid, { A: 3, B: 3 });
    await actions.達標(cid, 'A', 0); await actions.影片完成(cid, 'B', 0);
    await same(cid, '起點');
    const full = async () => [(await stored(cid, 'A')).lastFullAt, (await stored(cid, 'B')).lastFullAt];
    let before = await full();
    const expect = async (label, a, b) => {
      const after = await full();
      assert.deepEqual([after[0] > before[0], after[1] > before[1]], [a, b], label);
      before = after;
    };
    const edit = async (fn) => { const c = (await root(cid).get()).data().published; fn(c); await root(cid).update({ published: c }); };
    await run('setUnitVisibility', teacher, { courseId: cid, unitIds: ['u3'], visibility: 'archived' });
    let r = await same(cid, '移到已考完');
    assert.equal(r.classes[0].summary.rates.乙, undefined);
    await expect('移到已考完', false, false);
    // 已考完期間底仍持續追蹤：恢復目前時不必重讀全班。
    await progressRef(cid, uidOf(cid, 'A', 1)).set({ units: { u3: { best: 100, attempts: 1 } }, activities: { 'chapter:乙_video': { completed: true } }, completionUpdatedAt: Timestamp.now() });
    await same(cid, '已考完期間有進度');
    await run('setUnitVisibility', teacher, { courseId: cid, unitIds: ['u3'], visibility: 'current' });
    r = await same(cid, '恢復目前');
    assert.deepEqual(r.classes.map((x) => x.summary.rates.乙.done), [1, 0]);
    await expect('恢復目前', false, false);
    await edit((c) => { c.chapterOverrides = { B: { 甲: { threshold: 40 } } }; });
    await same(cid, 'B 個別設定'); await expect('B 個別設定', false, true);
    await edit((c) => { c.chapters.甲.description = '改說明'; });
    await same(cid, '改說明'); await expect('改說明', false, false);
    await edit((c) => { c.chapters.丙.dueAt = '2026-01-01T00:00'; });
    await same(cid, '改期限'); await expect('改期限', true, true);
    await root(cid).update({ 'features.assignments': false });
    r = await same(cid, '關閉作業'); await expect('關閉作業', true, true);
    await open(cid, { classId: 'A', rebuild: true }); await expect('手動重算本班', true, false);
    await board(cid, 'B').update({ schema: 0 });
    await same(cid, '舊格式'); await expect('舊格式', false, true);
    await board(cid, 'A').update({ lastFullAt: before[0] - 8 * 86400000 });
    before[0] -= 8 * 86400000;
    await same(cid, '滿七天'); await expect('滿七天', true, false);
    await assert.rejects(open(cid, { rebuild: true }), /指定班級/);
    await assert.rejects(open(cid, { classId: 'X' }), /班級不存在/);
  },
  async '混合單元依班級範圍判斷已考完；重複帳號會標示'() {
    const cid = 'scope';
    await seed(cid, { A: 2, B: 2 });
    const c = (await root(cid).get()).data().published;
    c.classUnits = { B: ['u1', 'u3'] };
    c.units[0].visibility = 'archived';
    await root(cid).update({ published: c });
    await actions.達標(cid, 'B', 0);
    let r = await same(cid, '混合單元');
    assert.ok(r.classes[0].summary.rates.甲);
    assert.equal(r.classes[1].summary.rates.甲, undefined);
    assert.deepEqual(r.classes.map((x) => x.duplicateAccounts), [0, 0]);
    await db.doc(`enrollments/${cid}__dup`).set({ courseId: cid, classId: 'B', studentId: 'B900', email: mail(cid, 'B', 0), name: '合成學生', enabled: true });
    await touchRoster(cid);
    r = await same(cid, '重複帳號');
    assert.deepEqual([r.classes[1].duplicateAccounts, r.classes[1].summary.count], [1, 3]);
  },
  async '計算途中交卷不漏算：界線早於該次交卷，與計算花多久無關'() {
    const cid = 'midway';
    await seed(cid, { A: 3 });
    await during(() => actions.達標(cid, 'A', 0), () => open(cid), 1);
    let b = await stored(cid, 'A');
    assert.ok(b.watermark.toMillis() <= (await updatedAt(cid, 'A', 0)).toMillis(), '整班重算');
    await same(cid, '整班重算途中');
    await actions.達標(cid, 'A', 1);
    await during(() => actions.影片完成(cid, 'A', 2), () => open(cid));
    b = await stored(cid, 'A');
    assert.ok(b.watermark.toMillis() <= (await updatedAt(cid, 'A', 2)).toMillis(), '增量');
    await same(cid, '增量途中');
  },
  async '兩個視窗反向存回、整班重算與增量並行、途中發布或改名冊，結果都正確'() {
    const cid = 'race';
    await seed(cid, { A: 4 });
    await same(cid, '起點');
    await actions.達標(cid, 'A', 0);
    // 舊視窗先算、後存；新視窗在中間交卷並存回。
    await same(cid, '反向存回', await during(async () => { await actions.未達標(cid, 'A', 1); await open(cid); }, () => open(cid)));
    await same(cid, '反向存回後');
    await same(cid, '重算遇到增量', await during(async () => { await actions.影片完成(cid, 'A', 2); await open(cid); }, () => open(cid, { classId: 'A', rebuild: true }), 1));
    await actions.反思(cid, 'A', 3);
    await same(cid, '增量遇到重算', await during(async () => { await actions.達標(cid, 'A', 3); await open(cid, { classId: 'A', rebuild: true }); }, () => open(cid)));
    await actions.閃卡(cid, 'A', 0);
    await same(cid, '途中改門檻', await during(async () => { const c = (await root(cid).get()).data().published; c.chapters.甲.threshold = 40; await root(cid).update({ published: c }); }, () => open(cid)));
    await actions.綜合練習(cid, 'A', 1);
    await same(cid, '途中改名冊', await during(async () => { await enroll(cid, 'A', 8); await touchRoster(cid); }, () => open(cid)));
    await actions.達標(cid, 'A', 2);
    // 逐一檢查每個視窗自己的回應，再查存下的底，最後才另外開一次。
    for (const r of await Promise.all(Array.from({ length: 5 }, (_, i) => open(cid, i % 2 ? { classId: 'A', rebuild: true } : {})))) {
      if (r.classes[0].status === 'ok') assert.deepEqual(r.classes[0].summary, await expected(cid, 'A'), '五個視窗的回應');
      else assert.ok(r.incomplete);
    }
    await sameCodes(cid, 'A', '五個視窗存回後');
    await same(cid, '五個視窗同時');
  },
  async '帳號換人或換信箱：增量、名冊、AI 工具都改用新對應；較舊的視窗不會把舊帳號寫回去'() {
    const cid = 'account', cache = async () => (await db.doc(`courses/${cid}/statsPrivate/roster_A`).get()).data();
    await seed(cid, { A: 3 }, { loggedIn: (_cl, i) => i < 2 });
    await actions.影片完成(cid, 'A', 0);
    await same(cid, '起點');
    // 重建 Google 帳號：同一信箱換成新帳號，舊 profile 仍在；新帳號的進度沒有更新時間。
    await progressRef(cid, 'new-uid').set({ units: { u1: { best: 100, attempts: 1 } }, activities: { 'chapter:甲_material': { completed: true } } });
    await login(cid, 'A', 0, 'new-uid');
    const ai = await measure(() => run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' }));
    assert.equal(ai.writes, 0);
    await same(cid, '換帳號');
    assert.equal((await stored(cid, 'A')).rows[0].u, 'new-uid');
    assert.equal(ai.value.completedRequiredChapters, (await expected(cid, 'A')).doneSum);
    assert.equal((await run('getCompletion', teacher, { courseId: cid, classId: 'A', after: '' })).rows[0].uid, 'new-uid');
    // 原帳號改用別的信箱：不再算在這位學生名下。
    await run('bootstrap', { uid: 'new-uid', token: { ...student(cid, 'A', 0).token, email: 'other@example.test' } }, {});
    await db.doc('profiles/' + uidOf(cid, 'A', 0)).delete();
    await same(cid, '信箱不再對應');
    assert.equal((await stored(cid, 'A')).rows[0].u, '');
    // 再次登入不更新對應時間。
    const at = async () => (await db.doc('profiles/new-uid').get()).data().accountChangedAt.toMillis(), before = await at();
    await run('bootstrap', { uid: 'new-uid', token: { ...student(cid, 'A', 0).token, email: 'other@example.test' } }, {});
    assert.equal(await at(), before);
    // 舊視窗先查到舊帳號、後寫快取；新視窗在中間換成新帳號並重算。
    await touchRoster(cid);
    await actions.影片完成(cid, 'A', 1);
    const late = await during(async () => {
      await progressRef(cid, 'newer').set({ units: { u1: { best: 100, attempts: 1 } }, activities: {} });
      await login(cid, 'A', 1, 'newer');
      await open(cid, { classId: 'A', rebuild: true });
    }, () => open(cid));
    assert.equal((await cache()).rows[1].uid, 'newer');
    assert.deepEqual(late.classes[0].summary, await expected(cid, 'A'));
    await sameCodes(cid, 'A', '舊視窗存回後');
    // 兩個視窗同時補查不同的首次登入學生，互不覆蓋。
    await enroll(cid, 'A', 3); await touchRoster(cid); await open(cid);
    await login(cid, 'A', 2);
    await during(async () => { await login(cid, 'A', 3); await open(cid); }, () => open(cid));
    assert.deepEqual((await cache()).rows.map((r) => !!r.uid), [false, true, true, true]);
    await same(cid, '同時補查後');
  },
  async '途中轉班、發布或移到已考完：各班採用同一版，不重複也不漏算'() {
    const cid = 'version';
    await seed(cid, { A: 2, B: 2 });
    await same(cid, '起點');
    const total = async (label, action) => {
      await board(cid, 'B').update({ schema: 0 }); // 只有 B 班需要存回
      const r = await during(action, () => open(cid));
      assert.equal(r.incomplete, false, label);
      assert.equal(r.total.count, 4, label);
      for (const x of r.classes) assert.deepEqual(x.summary, await expected(cid, x.classId), label + x.classId);
      return r;
    };
    const move = async (i, from, to) => { await db.doc(`enrollments/${cid}__${mail(cid, from, i)}`).update({ classId: to }); await touchRoster(cid); };
    assert.deepEqual((await total('A 轉 B', () => move(0, 'A', 'B'))).classes.map((x) => x.summary.count), [1, 3]);
    assert.deepEqual((await total('B 轉 A', () => move(0, 'A', 'A'))).classes.map((x) => x.summary.count), [2, 2]);
    const publish = async (change) => { const c = (await root(cid).get()).data().published; change(c); await root(cid).update({ published: c }); };
    // 只有 B 班需要存回時改門檻。
    await db.doc(`courses/${cid}/progress/${uidOf(cid, 'A', 0)}`).set({ units: { u3: { best: 70, attempts: 1 } }, activities: { 'chapter:乙_video': { completed: true } }, completionUpdatedAt: FieldValue.serverTimestamp() });
    await open(cid);
    const lower = await total('改門檻', () => publish((c) => { c.chapters.乙.threshold = 60; }));
    assert.ok(lower.classes[0].summary.rates.乙.done >= 1);
    const archived = await total('移到已考完', () => publish((c) => { c.units.find((u) => u.id === 'u3').visibility = 'archived'; }));
    assert.ok(archived.classes.every((x) => !x.summary.rates.乙));
    // 課程一直在變：重試後仍不穩定就標示不完整。
    const get = DocumentReference.prototype.get; let n = 0;
    DocumentReference.prototype.get = async function (...a) { const s = await get.apply(this, a); if (this.path === 'courses/' + cid) await this.update({ rosterUpdatedAt: Date.now() + ++n }); return s; };
    try { assert.equal((await open(cid)).incomplete, true); } finally { DocumentReference.prototype.get = get; }
    await same(cid, '穩定後');
  },
  async '較早開始、較晚回來的結果不會看起來比較新；逾時後不再存回；途中撤銷教師權限就拒絕'() {
    const cid = 'late', { computeBoards } = require('../functions/lib/functions/src/completionBoard.js');
    await seed(cid, { A: 2 });
    await open(cid); await age(cid, ['A'], 3600000);
    // 舊視窗已查過進度、還沒回來；期間交卷，新視窗存回。
    const get = Query.prototype.get; let fired = false, newer;
    Query.prototype.get = async function (...a) {
      const s = await get.apply(this, a);
      if (!fired && this._queryOptions?.collectionId === 'progress') { fired = true; await actions.影片完成(cid, 'A', 0); await submit(cid, 'A', 0, 'u3'); newer = await open(cid); }
      return s;
    };
    let older;
    try { older = await open(cid); } finally { Query.prototype.get = get; }
    assert.deepEqual([older.classes[0].summary.doneSum, newer.classes[0].summary.doneSum], [1, 1], '底已換版就重做，不回傳較舊的數字');
    await same(cid, '之後');
    // 逾時：回報失敗後等背景工作結束，底與界線都沒有動。
    await submit(cid, 'A', 1, 'u3'); await actions.影片完成(cid, 'A', 1);
    const before = await stored(cid, 'A'), log = console.error; console.error = () => {};
    Query.prototype.get = async function (...a) { const s = await get.apply(this, a); if (this._queryOptions?.collectionId === 'progress') await new Promise((r) => setTimeout(r, 900)); return s; };
    try {
      const c = (await root(cid).get()).data(), rosterQuery = () => db.collection('enrollments').where('courseId', '==', cid);
      const runTx = db.runTransaction; let started = 0;
      db.runTransaction = function (...a) { started++; return runTx.apply(db, a); };
      const r = await computeBoards(db, rosterQuery, cid, c, () => ['A'], { write: true, uid: 'teacher' }, Date.now() + 500);
      assert.equal(r.results[0].status, 'stale');
      await new Promise((r) => setTimeout(r, 1200));
      db.runTransaction = runTx;
      assert.equal(started, 0, '逾時後不再開始存回');
    } finally { Query.prototype.get = get; console.error = log; }
    assert.deepEqual(await stored(cid, 'A'), before);
    // 已送出的存回在期限後才回音：回報的結果要與實際存下的一致。
    const runTx = db.runTransaction;
    db.runTransaction = async function (...a) { const r = await runTx.apply(db, a); await new Promise((ok) => setTimeout(ok, 1500)); return r; };
    try {
      const c = (await root(cid).get()).data();
      const r = await computeBoards(db, () => db.collection('enrollments').where('courseId', '==', cid), cid, c, () => ['A'], { write: true, uid: 'teacher' }, Date.now() + 1200);
      const now = await stored(cid, 'A');
      assert.deepEqual([r.results[0].status, r.results[0].saved, now.revision, now.rows], ['ok', true, before.revision + 1, r.results[0].base.rows]);
    } finally { db.runTransaction = runTx; }
    await same(cid, '逾時後再開');
    // 存回途中出錯，但底剛好與這次結果相同：只有連線類錯誤可以認定已存成，撤權等明確拒絕不行。
    const failAfterSaved = async (fail) => {
      const c = (await root(cid).get()).data(), prior = await stored(cid, 'A'), errors = console.error; let caught;
      db.runTransaction = async function (...a) {
        db.runTransaction = runTx;
        assert.equal(await runTx.apply(db, a), true, '底先存成相同內容');
        try { return await fail(a); } catch (e) { caught = e; throw e; }
      };
      console.error = () => {};
      try {
        const { results: [r] } = await computeBoards(db, () => db.collection('enrollments').where('courseId', '==', cid), cid, c, () => ['A'], { write: true, uid: 'teacher' });
        assert.equal((await stored(cid, 'A')).revision, prior.revision + 1, '底確實已是相同內容');
        return { r, caught };
      } finally { db.runTransaction = runTx; console.error = errors; }
    };
    // 撤權由真正的存回交易拒絕；隨後恢復權限，最後一次權限確認才不會蓋掉要驗的結果。
    await submit(cid, 'A', 0, 'u1'); await actions.達標(cid, 'A', 0); await age(cid, ['A'], 3600000); await submit(cid, 'A', 1, 'u1');
    const revoked = await failAfterSaved(async (a) => {
      await root(cid).update({ teacherIds: ['other'] });
      try { return await runTx.apply(db, a); } finally { await root(cid).update({ teacherIds: ['teacher'] }); }
    });
    assert.equal(revoked.caught?.code, 'permission-denied');
    assert.deepEqual([revoked.r.status, revoked.r.saved, revoked.r.error?.code], ['stale', false, 'permission-denied'], '撤權時底剛好相同，也不得當成存回成功');
    for (const code of [1, 4, 13, 14]) {
      await board(cid, 'A').update({ lastFullAt: 0 }); // 強制整班重算，每輪都會存回
      const lost = await failAfterSaved(async () => { throw Object.assign(Error('合成連線中斷'), { code }); });
      assert.deepEqual([lost.r.status, lost.r.saved], ['ok', true], `連線類錯誤 ${code} 讀底確認已存成`);
    }
    await same(cid, '存回錯誤後再開');
    // 單純撤權，名冊與課程都沒改：拒絕，而且不寫入。
    await actions.達標(cid, 'A', 0); await actions.反思(cid, 'A', 0);
    const kept = await stored(cid, 'A');
    await assert.rejects(during(() => root(cid).update({ teacherIds: ['other'] }), () => open(cid)), { code: 'permission-denied' });
    assert.deepEqual(await stored(cid, 'A'), kept, '被撤權的教師不得存回');
    await root(cid).update({ teacherIds: ['teacher', 'other'] });
    // 撤權：重試前重新確認，不回傳任何資料。
    await actions.達標(cid, 'A', 1); await actions.反思(cid, 'A', 1);
    await assert.rejects(during(async () => { await root(cid).update({ teacherIds: ['other'] }); await enroll(cid, 'A', 7); await touchRoster(cid); }, () => open(cid)), { code: 'permission-denied' });
    await root(cid).update({ teacherIds: ['teacher', 'other'] });
    // 五個請求都要自己確認權限：AI 工具同樣拒絕。
    const p = Query.prototype.get; fired = false;
    Query.prototype.get = async function (...a) { const s = await p.apply(this, a); if (!fired) { fired = true; await root(cid).update({ teacherIds: ['other'] }); } return s; };
    try { await assert.rejects(run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' }), { code: 'permission-denied' }); } finally { Query.prototype.get = p; }
  },
  async '帳號並行登入、跨班換信箱、名冊自帶舊帳號：同一帳號不會算給兩個人'() {
    const cid = 'moving', as = (uid, cl, i) => run('bootstrap', { ...student(cid, cl, i), uid }, {});
    await seed(cid, { A: 2, B: 1 }, { loggedIn: () => false });
    await progressRef(cid, 'one').set({ units: { u3: { best: 100, attempts: 1 } }, activities: { 'chapter:乙_video': { completed: true } } });
    await as('one', 'A', 0);
    await same(cid, '起點');
    // 舊登入已讀到舊信箱、還沒寫入時，同一帳號以新信箱登入。
    const get = Transaction.prototype.get; let second;
    Transaction.prototype.get = async function (...a) {
      const s = await get.apply(this, a);
      if (!second && a[0]?.path === 'profiles/one') { second = as('one', 'A', 1); await new Promise((ok) => setTimeout(ok, 200)); }
      return s;
    };
    try { await as('one', 'A', 0); await second; } finally { Transaction.prototype.get = get; }
    await same(cid, '並行登入後');
    assert.equal((await open(cid)).total.doneSum, 1);
    // A 班讀完名冊後、B 班重建名冊前，帳號改用 B 班信箱；再換回來。
    const q = Query.prototype.get;
    for (const [cl, i, slow] of [['B', 0, 'B'], ['A', 0, 'A']]) {
      await db.doc(`courses/${cid}/statsPrivate/roster_${slow}`).update({ stamp: '' });
      let fired = false;
      Query.prototype.get = async function (...a) {
        if (!fired && this._queryOptions?.collectionId === 'enrollments') { fired = true; await new Promise((ok) => setTimeout(ok, 300)); await as('one', cl, i); }
        return q.apply(this, a);
      };
      let r;
      try { r = await open(cid); } finally { Query.prototype.get = q; }
      assert.ok(fired);
      assert.deepEqual([r.incomplete, r.total.doneSum], [false, 1], `換到 ${cl} 班`);
      await same(cid, '換班級信箱', r);
    }
    // 名冊自帶帳號：信箱沒人登入才沿用；該帳號已改用別的信箱就不沿用。
    await enroll(cid, 'B', 0, { uid: 'one' }); await touchRoster(cid);
    assert.deepEqual((await open(cid)).classes.map((x) => x.summary.doneSum), [1, 0], '首次建名冊');
    await as('one', 'B', 0); await open(cid); await as('one', 'A', 1);
    assert.deepEqual((await open(cid)).classes.map((x) => x.summary.doneSum), [1, 0], '沿用快取');
    assert.deepEqual((await open(cid, { classId: 'B', rebuild: true })).classes[0].summary.doneSum, 0);
    await enroll(cid, 'B', 0, { uid: 'never-logged-in' }); await touchRoster(cid); await open(cid);
    assert.equal((await stored(cid, 'B')).rows[0].u, 'never-logged-in');
  },
  async 'AI 工具查到一半別人先存回：重算，不把舊數字當最新'() {
    const cid = 'mcprace';
    await seed(cid, { A: 2 });
    await open(cid); await age(cid, ['A'], 3600000);
    const get = Query.prototype.get; let fired = false;
    Query.prototype.get = async function (...a) {
      const s = await get.apply(this, a);
      if (!fired && this._queryOptions?.collectionId === 'progress') { fired = true; await actions.影片完成(cid, 'A', 0); await submit(cid, 'A', 0, 'u3'); await open(cid); }
      return s;
    };
    try { assert.equal((await run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' })).completedRequiredChapters, 1); } finally { Query.prototype.get = get; }
  },
  async '學生明細分頁：查詢途中轉班、分頁間換帳號、途中撤權'() {
    const cid = 'paging', pageOf = (after = '') => run('getCompletion', teacher, { courseId: cid, classId: 'A', after });
    await seed(cid, { A: 51, B: 0 });
    const get = Query.prototype.get; let fired = false;
    Query.prototype.get = async function (...a) {
      const s = await get.apply(this, a);
      if (!fired && this._queryOptions?.collectionId === 'enrollments') { fired = true; await enroll(cid, 'A', 0, { classId: 'B' }); await touchRoster(cid); }
      return s;
    };
    let first;
    try { first = await pageOf(); } finally { Query.prototype.get = get; }
    const second = await pageOf(first.next);
    assert.equal(first.rows.length + second.rows.length, 50, '轉出的學生不列入');
    assert.ok(first.rows.every((r) => r.studentId !== 'A000'));
    assert.equal(first.rosterKey, (await pageOf()).rosterKey);
    await login(cid, 'A', 1, 'replaced');
    assert.notEqual((await pageOf(first.next)).rosterKey, first.rosterKey, '換帳號要能辨識');
    await db.doc(`courses/${cid}/progress/${uidOf(cid, 'A', 2)}`).set({ activityHistory: { x: { opens: 1, completions: 0 } } });
    assert.deepEqual((await pageOf()).rows.find((r) => r.studentId === 'A002').progress.units, {}, '缺欄位的進度要補齊');
    const read = DocumentReference.prototype.get; fired = false;
    DocumentReference.prototype.get = async function (...a) {
      const s = await read.apply(this, a);
      if (!fired && this.path.includes('/progress/')) { fired = true; await root(cid).update({ teacherIds: ['other'] }); }
      return s;
    };
    try { await assert.rejects(pageOf(), { code: 'permission-denied' }); } finally { DocumentReference.prototype.get = read; }
  },
  async '只補算作答時間：其他進度欄位都不動；學生端不帶視窗線索與看不到的活動歷史'() {
    const cid = 'onlytiming';
    await seed(cid, { A: 1 });
    await submit(cid, 'A', 0, 'u1');
    const ref = progressRef(cid, uidOf(cid, 'A', 0));
    await ref.update({ classId: '原班', activityUpdatedAt: 99, windowSwitches: { x: 1 }, windowSwitchedAt: 5, 'units.u1.timing': FieldValue.delete(),
      activities: { 'chapter:甲_material': { completed: true } }, activityHistory: { 'chapter:甲_material': { opens: 1, completions: 1 }, 'chapter:不可見_x': { opens: 1, completions: 0 } } });
    const before = (await ref.get()).data(), args = { courseId: cid, classId: 'A', only: 'timing' }, plan = await run('rebuildStats', teacher, args);
    await run('rebuildStats', teacher, { ...args, dryRun: false, confirm: true, planHash: plan.planHash, cursor: 0 });
    const after = (await ref.get()).data();
    assert.equal(after.units.u1.timing.attempts, 1);
    delete after.units.u1.timing;
    assert.deepEqual(after, before);
    const mine = await run('getProgress', student(cid, 'A', 0), { courseId: cid });
    assert.deepEqual(Object.keys(mine.activityHistory), ['chapter:甲_material']);
    assert.ok(!('windowSwitches' in mine) && !('windowSwitchedAt' in mine));
  },
  async '七天效期：滿 168 小時前沿用，滿了整班重算；名冊快取單獨過期也正確'() {
    const cid = 'week', H = 3600000, times = async () => [(await stored(cid, 'A')).lastFullAt, (await db.doc(`courses/${cid}/statsPrivate/roster_A`).get()).data().builtAt];
    await seed(cid, { A: 2 });
    await open(cid);
    await age(cid, ['A'], 167 * H);
    const before = await times();
    await same(cid, '167 小時');
    assert.deepEqual(await times(), before);
    await db.doc(`courses/${cid}/statsPrivate/roster_A`).update({ expiresAt: 1 });
    await actions.達標(cid, 'A', 0);
    await same(cid, '只有名冊快取過期');
    assert.ok((await times())[1] > before[1] && (await times())[0] === before[0]);
    await age(cid, ['A'], 2 * H);
    const old = (await times())[0];
    await same(cid, '169 小時');
    assert.ok((await times())[0] > old + 100 * H, '滿七天整班重算');
  },
  async 'AI 工具維持 5,000 人名冊上限，超過時回報原本的錯誤'() {
    const cid = 'large';
    await seed(cid, { A: 0 });
    const add = async (from, to) => { for (let i = from; i < to; i += 400) { const b = db.batch(); for (let k = i; k < Math.min(to, i + 400); k++) b.set(db.doc(`enrollments/${cid}__${k}`), { courseId: cid, classId: 'A', studentId: 'S' + k, email: `${k}@large.example.test`, name: '合成學生', enabled: false }); await b.commit(); } };
    await add(0, 2001);
    const r = await run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' });
    assert.deepEqual([r.students, r.enabledStudents], [2001, 0]);
    await add(2001, 5001);
    const log = console.error; console.error = () => {};
    try { await assert.rejects(run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' }), { code: 'resource-exhausted' }); } finally { console.error = log; }
  },
  async '單班失敗：沿用上次結果並標示，總計標示不完整；沒有舊結果時不顯示 0'() {
    const cid = 'partial';
    await seed(cid, { A: 2, B: 2 });
    const doc = db.doc, blocked = (path) => { db.doc = function (p) { if (p === path) return { get: async () => { throw Error('synthetic'); } }; return doc.call(db, p); }; };
    const path = `courses/${cid}/statsPrivate/roster_B`, log = console.error;
    console.error = () => {};
    try {
      blocked(path);
      let r = await open(cid);
      assert.deepEqual(r.classes.map((x) => [x.status, !!x.summary, x.updatedAt > 0]), [['ok', true, true], ['unavailable', false, false]]);
      assert.deepEqual([r.incomplete, r.total.count], [true, 2]);
      db.doc = doc;
      await same(cid, '恢復');
      const old = await stored(cid, 'B');
      await actions.達標(cid, 'B', 0);
      blocked(path);
      r = await open(cid);
      assert.deepEqual([r.classes[1].status, r.classes[1].updatedAt, r.incomplete, r.total.count], ['stale', old.computedAt, true, 4]);
      await assert.rejects(run('getCompletionSummary', teacher, { courseId: cid, classId: 'B' }), /暫時無法計算/);
      db.doc = doc;
      assert.deepEqual(await stored(cid, 'B'), old, '失敗不得推進界線');
      assert.equal((await same(cid, '失敗後補算')).incomplete, false);
    } finally { db.doc = doc; console.error = log; }
  },
  async 'AI 工具查詢：與看板同一計算、範圍含已考完、不寫任何資料；學生與他課教師都被拒'() {
    const cid = 'readonly';
    await seed(cid, { A: 3, test: 1 }, { loggedIn: (_cl, i) => i !== 2 });
    await enroll(cid, 'A', 3, { enabled: false });
    const check = async (label) => {
      const m = await measure(() => run('getCompletionSummary', teacher, { courseId: cid, classId: 'A' }));
      assert.equal(m.writes, 0, label);
      const { published, roster, rows } = await raw(cid, 'A'), view = completionBoardCourse(published, 'A');
      const counts = rows.map((r) => completion(view, r.progress));
      assert.deepEqual(
        [m.value.students, m.value.enabledStudents, m.value.completedStudents, m.value.completedRequiredChapters, m.value.requiredChapterOpportunities],
        [roster.length, rows.length, counts.filter((x) => x.total && x.done === x.total).length, counts.reduce((s, x) => s + x.done, 0), counts.reduce((s, x) => s + x.total, 0)], label);
      assert.deepEqual(m.value.chapters, orderedChapters(view).map(({ name }) => {
        const states = rows.map((r) => chapterCompletion(view, name, r.progress)).filter((x) => x.eligible);
        return { chapterId: name, completed: states.filter((x) => x.done).length, opportunities: states.length };
      }), label);
      return m;
    };
    await progressRef(cid, uidOf(cid, 'A', 0)).set({ units: { u6: { best: 100, attempts: 1 } }, activities: {} });
    await check('沒有底');
    assert.equal((await board(cid, 'A').get()).exists, false);
    await open(cid);
    await actions.達標(cid, 'A', 1);
    await login(cid, 'A', 2);
    await check('有底且有新進度與首次登入');
    await run('getCompletionSummary', teacher, { courseId: cid, classId: 'test' });
    for (const auth of [student(cid, 'A', 0), null, { uid: 'other', token: { teacher: true } }])
      for (const name of ['getCompletionBoard', 'getCompletionSummary']) await assert.rejects(run(name, auth, { courseId: cid, classId: 'A' }));
    // 學生端回傳與規則
    const mine = await run('getProgress', student(cid, 'A', 1), { courseId: cid });
    const sent = [mine, await actions.達標(cid, 'A', 1), await actions.反思(cid, 'A', 1), await actions.作業(cid, 'A', 1), await actions.綜合練習(cid, 'A', 1)];
    for (const x of sent) assert.ok(!JSON.stringify(x).includes('completionUpdatedAt'));
    const clientRequire = createRequire(new URL('../package.json', import.meta.url));
    const { initializeApp, deleteApp } = clientRequire('firebase/app'), fs = clientRequire('firebase/firestore');
    const app = initializeApp({ projectId: process.env.GCLOUD_PROJECT, apiKey: 'fake' }, 'rules'), client = fs.getFirestore(app);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    const s = student(cid, 'A', 0);
    fs.connectFirestoreEmulator(client, host, Number(port), { mockUserToken: { sub: s.uid, user_id: s.uid, ...s.token } });
    const denied = (e) => e.code === 'permission-denied';
    await assert.rejects(fs.getDoc(fs.doc(client, `courses/${cid}/completionBoard/A`)), denied);
    await assert.rejects(fs.getDocs(fs.collection(client, `courses/${cid}/completionBoard`)), denied);
    await assert.rejects(fs.setDoc(fs.doc(client, `courses/${cid}/completionBoard/A`), { x: 1 }), denied);
    await assert.rejects(fs.getDoc(fs.doc(client, `courses/${cid}/progress/${s.uid}`)), denied);
    await run('recordPlatformOpen', s, { courseId: cid, eventId: 'event-rules-000001', device: {} });
    await assert.rejects(fs.getDoc(fs.doc(client, `courses/${cid}/studentUsage/${s.uid}`)), denied);
    await assert.rejects(fs.getDocs(fs.collection(client, `courses/${cid}/studentUsage`)), denied);
    await assert.rejects(fs.setDoc(fs.doc(client, `courses/${cid}/studentUsage/${s.uid}`), { days: {} }), denied);
    await deleteApp(app);
  },
  async '作答提醒與 getAnswerIntegrityStats 逐類相同；學生明細與各班比較數字相同；只補算作答時間'() {
    const cid = 'reminder';
    await seed(cid, { A: 14, test: 1 }, { loggedIn: (_cl, i) => i !== 13 });
    let n = 9;
    const pick = (max) => Math.floor((n = (n * 16807) % 2147483647) / 2048) % max;
    const c = (await root(cid).get()).data().published;
    c.units = [...Array.from({ length: 9 }, (_, i) => unit('n' + i, ['甲', '乙', '丙'][i % 3])), unit('rev', '丙', { review: true })];
    await root(cid).update({ published: c });
    for (let i = 0; i < 13; i++) {
      const units = {};
      for (const u of c.units) {
        let timing;
        const times = pick(4);
        for (let k = 0; k < times; k++) {
          const s = 3 + pick(40), even = pick(3) === 0, left = pick(4) === 0;
          timing = front.addTiming(timing, { id: `${i}${u.id}${k}`, uid: '', classId: 'A', unitId: u.id, mode: 'quiz', full: true, clientAt: 10 - k, score: pick(2) ? 100 : 80, duration: s * 10, leaveCount: left ? 4 : 0, leaveSeconds: left ? 9 : 0, ...(left ? { integrity: 'left-screen' } : {}),
            answers: Array.from({ length: 10 }, (_, q) => ({ questionId: 'q' + q, seconds: even ? s : q % 2 ? s * 1.9 : s * 0.1 })) });
        }
        if (times) units[u.id] = { best: 80 + pick(20), attempts: times, updatedAt: 1, ...(pick(8) ? { timing } : {}) };
      }
      await progressRef(cid, uidOf(cid, 'A', i)).set({ units, activities: {} });
    }
    await enroll(cid, 'A', 11, { enabled: false });
    await enroll(cid, 'A', 12, { test: true });
    await db.doc(`enrollments/${cid}__dup`).set({ courseId: cid, classId: 'A', studentId: 'A900', email: mail(cid, 'A', 0), name: '合成學生', enabled: true });
    await touchRoster(cid);
    const page = await run('getCompletion', teacher, { courseId: cid, classId: 'A', after: '' });
    assert.ok(page.rosterKey);
    const students = front.boardStudents(page.rows), view = front.currentClassCourse(page.course, 'A');
    assert.equal(students.length, 13);
    const mine = front.answerReminders(view, 'A', students), missing = new Set();
    let flagged = 0;
    for (const u of view.units.filter((x) => !x.review)) {
      const theirs = (await run('getAnswerIntegrityStats', teacher, { courseId: cid, classId: 'A', unitId: u.id })).units[0];
      const strip = (r) => ({ ...r, name: '', studentId: '' });
      const expectedRows = theirs.rows.filter((r) => r.reasons.length || r.invalidCount).map(strip).sort((a, b) => (a.uid < b.uid ? -1 : 1));
      const actual = [...mine.byStudent.values()].flatMap((r) => r.items.filter((x) => x.unitId === u.id));
      assert.deepEqual(actual.map((x) => strip(x.row)).sort((a, b) => (a.uid < b.uid ? -1 : 1)), expectedRows, u.id);
      for (const x of actual) assert.equal(x.medianSeconds, theirs.medianSeconds, u.id);
      for (const r of theirs.rows) if (students.find((s) => s.uid === r.uid).progress.units[u.id] && !r.attempts) missing.add(r.uid);
      flagged += expectedRows.length;
    }
    assert.ok(flagged > 15 && mine.missing > 0, '資料要涵蓋足夠的提醒');
    assert.equal(mine.missing, missing.size);
    const board1 = (await open(cid)).classes[0];
    assert.deepEqual(front.rowsSummary(page.course, 'A', students), board1.summary);
    // 只補算作答時間：不動完成度的底、每日統計與更新時間。
    const snapshot = async () => JSON.stringify([await stored(cid, 'A'), (await db.collection(`courses/${cid}/usageDaily`).get()).size, (await db.collection(`courses/${cid}/completionDaily`).get()).size]);
    const old = await snapshot(), args = { courseId: cid, classId: 'A', only: 'timing' };
    const plan = await run('rebuildStats', teacher, args);
    assert.deepEqual([plan.tasks, plan.usageDocuments, plan.completionDocuments], [11, 0, 0]);
    for (let cursor = 0; cursor !== null;) cursor = (await run('rebuildStats', teacher, { ...args, dryRun: false, confirm: true, planHash: plan.planHash, cursor, limit: 5 })).nextCursor;
    assert.equal(await snapshot(), old);
    assert.equal(await updatedAt(cid, 'A', 0), undefined);
    await assert.rejects(run('rebuildStats', teacher, { ...args, only: 'usage' }), /補算項目無效/);
    assert.equal((await run('rebuildStats', teacher, { courseId: cid, classId: 'A' })).tasks, 11 + 28 + 1, '不帶 only 維持舊版');
  },
  async '亂序混合操作：每次打開都與原始重算相同'() {
    const cid = 'mixed', names = Object.keys(actions);
    await seed(cid, { A: 6, B: 5 }, { loggedIn: (_cl, i) => i < 4 });
    let n = 20261224; // 固定種子，失敗可重現
    const pick = (max) => Math.floor((n = (n * 16807) % 2147483647) / 2048) % max;
    const covered = { action: new Set(), who: new Set() };
    for (let step = 0; step < 40; step++) {
      for (let k = pick(3); k >= 0; k--) {
        const name = names[pick(names.length)], cl = pick(2) ? 'A' : 'B', i = pick(4);
        covered.action.add(name); covered.who.add(cl + i);
        await actions[name](cid, cl, i);
      }
      if (step === 15) { await login(cid, 'A', 4); await actions.達標(cid, 'A', 4); }
      if (step === 25) { await enroll(cid, 'B', 0, { classId: 'A' }); await touchRoster(cid); }
      if (step % 10 === 9) await age(cid, ['A', 'B'], 3600000);
      await same(cid, '第 ' + step + ' 步');
    }
    assert.deepEqual([covered.action.size, covered.who.size], [names.length, 8], '亂數要涵蓋每種寫入、兩班的每位學生');
  },
  async '學生開啟紀錄：重送、跨午夜、設備代碼、權限，且不動成績進度'() {
    const cid = 'usage', DAY = 86400000;
    await seed(cid, { A: 4, test: 1 });
    const usage = async (i) => (await db.doc(`courses/${cid}/studentUsage/${uidOf(cid, 'A', i)}`).get()).data();
    const openAs = (i, eventId, extra = {}) => run('recordPlatformOpen', student(cid, 'A', i), { courseId: cid, eventId, device: { device: 'phone', system: 'ios', browser: 'line' }, ...extra });
    const classUsage = () => run('getClassPlatformUsage', teacher, { courseId: cid, classId: 'A' });
    const detail = (i, extra = {}) => run('getStudentPlatformUsage', teacher, { courseId: cid, classId: 'A', uid: uidOf(cid, 'A', i), ...extra });
    // 尚未開始：回 null，不能當成 0。
    assert.deepEqual([(await classUsage()).startedAt, (await classUsage()).students], [null, {}]);
    await actions.達標(cid, 'A', 0);
    const before = await detail(0);
    assert.deepEqual([before.startedAt, before.days.length, before.days.at(-1).opens, before.days.at(-1).answered], [null, 28, null, 2]);
    const progress = JSON.stringify((await progressRef(cid, uidOf(cid, 'A', 0)).get()).data());

    const realNow = Date.now, day0 = Date.parse('2026-12-24T00:00:00+08:00');
    let now = day0 - 60000; // 台灣 23:59
    Date.now = () => now;
    try {
      assert.deepEqual(await openAs(0, 'event-aaaaaaaaaaaa'), { recorded: true });
      now = day0 + 60000;
      assert.deepEqual(await openAs(0, 'event-aaaaaaaaaaaa', { elapsed: 120000 }), { recorded: false }, '跨午夜重送不重複');
      assert.deepEqual(await openAs(0, 'event-bbbbbbbbbbbb', { elapsed: 120000 }), { recorded: true }, '第一次沒送到，重送仍算原本那天');
      await Promise.all([openAs(0, 'event-cccccccccccc'), openAs(0, 'event-cccccccccccc')]);
      assert.deepEqual(await openAs(0, 'event-dddddddddddd', { elapsed: 11 * 60000 }), { recorded: false }, '過期的重送拒收');
      await openAs(0, 'event-eeeeeeeeeeee', { device: { device: 'phone', system: 'x.y', browser: 'z'.repeat(5000) } });
      const u = await usage(0);
      assert.deepEqual(Object.entries(u.days).map(([d, x]) => [d, x.count, x.devices]), [
        ['2026-12-23', 2, { phone_ios_line: 2 }], ['2026-12-24', 2, { phone_ios_line: 1, phone_unknown_unknown: 1 }],
      ]);
      assert.deepEqual(Object.keys(u).sort(), ['classId', 'classifierVersion', 'days', 'firstAt', 'lastAt', 'recentEvents', 'schema', 'uid'], '只存規格列出的欄位');
      now = day0 + 8 * DAY;
      await openAs(1, 'event-ffffffffffff');
      const summary = await classUsage();
      assert.equal(summary.startedAt, day0 - 60000, '起算日是本課程第一筆');
      assert.deepEqual([summary.students[uidOf(cid, 'A', 0)].days, summary.students[uidOf(cid, 'A', 1)].days, uidOf(cid, 'A', 2) in summary.students], [0, 1, false]);
      assert.ok(!JSON.stringify(summary).includes('recentEvents'));
      const d = await detail(0);
      const of = (date) => d.days.find((x) => x.date === date);
      assert.deepEqual([of('2026-12-22').opens, of('2026-12-23').opens, of('2026-12-24').opens, of('2026-12-25').opens], [null, 2, 2, 0]);
      const old = await detail(0, { until: '2026-12-24' });
      assert.equal(old.days.at(-1).date, '2026-12-24');
    } finally { Date.now = realNow; }
    assert.equal(JSON.stringify((await progressRef(cid, uidOf(cid, 'A', 0)).get()).data()), progress, '不動成績進度與更新時間');

    // 教師預覽不記；未列名冊、他課教師、學生讀教師資料都被拒。
    assert.deepEqual(await run('recordPlatformOpen', teacher, { courseId: cid, eventId: 'event-gggggggggggg' }), { recorded: false });
    assert.equal((await db.collection(`courses/${cid}/studentUsage`).get()).size, 2);
    for (const eventId of [undefined, 'short', 'a/b/c/d/e/f/g/h/i/j', 'x'.repeat(65)]) await assert.rejects(openAs(0, eventId), /格式錯誤/);
    await assert.rejects(run('recordPlatformOpen', student('nobody', 'A', 0), { courseId: cid, eventId: 'event-hhhhhhhhhhhh' }));
    for (const auth of [student(cid, 'A', 0), null, { uid: 'other', token: { teacher: true } }]) {
      await assert.rejects(run('getClassPlatformUsage', auth, { courseId: cid, classId: 'A' }));
      await assert.rejects(run('getStudentPlatformUsage', auth, { courseId: cid, classId: 'A', uid: uidOf(cid, 'A', 0) }));
    }
    await assert.rejects(detail(0, { until: '2999-01-01' }), /日期格式錯誤/);
    await assert.rejects(detail(0, { uid: '../x' }), /學生格式錯誤/);
    // 整學期、每天多種設備也遠低於警告線。
    const full = { schema: 1, classifierVersion: 1, uid: 'x', classId: 'A', firstAt: 1, lastAt: 1, recentEvents: {}, days: Object.fromEntries(Array.from({ length: 180 }, (_, i) => [new Date(day0 - i * DAY).toISOString().slice(0, 10), { count: 30, firstAt: day0, lastAt: day0, devices: { phone_ios_line: 10, tablet_ipados_safari: 10, desktop_windows_edge: 10 } }])) };
    report.整學期文件大小 = Buffer.byteLength(JSON.stringify(full));
    assert.ok(report.整學期文件大小 < 64 * 1024);
  },
  async '讀寫量：學生打開一次、教師看使用紀錄'() {
    const cid = 'usagecost';
    await seed(cid, { N1: 55 });
    const call = (i, eventId) => run('recordPlatformOpen', student(cid, 'N1', i), { courseId: cid, eventId, device: {} });
    const row = async (name, reads, writes, work) => {
      const m = await measure(work);
      report[name] = { reads: m.reads, writes: m.writes };
      console.log(name, JSON.stringify(report[name]));
      assert.ok(m.reads <= reads && m.writes <= writes, `${name}：${m.reads} 讀 ${m.writes} 寫`);
    };
    await row('學生打開一次（程式剛啟動）', 3, 1, () => call(0, 'event-cost-0000001'));
    await row('學生打開一次（程式已在執行）', 3, 1, () => call(0, 'event-cost-0000002'));
    await row('同一次重送', 3, 0, () => call(0, 'event-cost-0000002'));
    await run('getClassPlatformUsage', teacher, { courseId: cid, classId: 'N1' });
    await row('55 人班級近 7 天使用', 62, 1, () => run('getClassPlatformUsage', teacher, { courseId: cid, classId: 'N1' }));
    await row('點開一位學生', 6, 0, () => run('getStudentPlatformUsage', teacher, { courseId: cid, classId: 'N1', uid: uidOf(cid, 'N1', 0) }));
  },
  async '讀寫量：四班 145 人'() {
    // 回應大小以實際傳輸格式計。
    const open = wire;
    const cid = 'cost', sizes = { N1: 54, N2: 35, N3: 55, N4: 1 }, classes = Object.keys(sizes);
    await seed(cid, { ...sizes, test: 1 }, { progress: (_cl, i) => ({ units: { u1: { best: i % 2 ? 100 : 50, attempts: 1 } }, activities: {} }) });
    const row = async (name, limit, work = () => open(cid), after) => {
      const m = await measure(work);
      report[name] = { reads: m.reads, writes: m.writes, bytes: Buffer.byteLength(JSON.stringify(m.value)) };
      console.log(name, JSON.stringify(report[name]));
      assert.ok(m.reads <= limit, `${name}：${m.reads} 讀，上限 ${limit}`);
      assert.ok(report[name].bytes <= 32 * 1024, name);
      if (after) after(m);
      return m;
    };
    await row('四班第一次建底（名冊快取也未建立）', 600);
    await age(cid, classes, 3600000);
    await row('四班無新進度', 20, undefined, (m) => assert.equal(m.writes, 0));
    // 其他課程同步名冊、隔天再開：本課程的名冊快取不失效。
    await db.doc('sync/status').set({ lastRosterSyncedAt: Date.now() }, { merge: true });
    await age(cid, classes, 30 * 3600000);
    await row('隔天、別的課程剛同步過名冊', 20, undefined, (m) => assert.equal(m.writes, 0));
    // 無關課程的 25 個帳號：重疊時間過後推進一次，之後不再重讀。
    for (let i = 0; i < 25; i++) await db.doc('profiles/unrelated-' + i).set({ email: `x${i}@unrelated.test`, accountChangedAt: FieldValue.serverTimestamp() });
    const noise = [];
    for (const ms of [20000, 140000, 200000, 86400000 / 2]) { await age(cid, classes, ms); noise.push((await measure(() => open(cid))).reads); }
    report['25 個無關帳號變動後（20 秒、160 秒、6 分鐘、半天）'] = noise;
    console.log('無關帳號', noise.join(','));
    assert.ok(noise.at(-1) <= 20, '不得一直重讀：' + noise);
    for (let i = 0; i < 20; i++) await actions.影片完成(cid, i < 8 ? 'N1' : i < 14 ? 'N2' : 'N3', i);
    await row('20 人有新進度', 45);
    await row('剛更新完馬上再打開（重疊 2 分鐘內）', 45, undefined, (m) => assert.equal(m.writes, 0));
    await age(cid, classes, 2 * BOARD_OVERLAP_MS);
    await row('重疊時間過後第一次（推進界線）', 45);
    await row('之後再打開', 20, undefined, (m) => assert.equal(m.writes, 0));
    for (const cl of classes) await Promise.all(Array.from({ length: sizes[cl] }, (_, i) => actions.影片完成(cid, cl, i)));
    await row('145 人都有新進度', 170);
    await row('AI 工具查 55 人班（有底）', 200, () => run('getCompletionSummary', teacher, { courseId: cid, classId: 'N3' }), (m) => assert.equal(m.writes, 0));
    await db.doc('profiles/' + uidOf(cid, 'N2', 34)).delete(); // 一人未登入
    await touchRoster(cid);
    await open(cid);
    await age(cid, classes, 3600000);
    await open(cid);
    await row('一人未登入、無新進度', 20, undefined, (m) => assert.equal(m.writes, 0));
    await touchRoster(cid);
    for (const cl of classes) await board(cid, cl).update({ schema: 0 });
    await row('四班全部重算（名冊也重讀）', 600);
    await row('立即重算 55 人班', 200, () => open(cid, { classId: 'N3', rebuild: true }));
    const legacy = await measure(async () => { for (const cl of classes) { let after = ''; do { after = (await run('getCompletion', teacher, { courseId: cid, classId: cl, after })).next || ''; } while (after); } });
    report['對照：舊版按更新全部班級'] = { reads: legacy.reads, writes: legacy.writes };
    const one = await measure(() => actions.影片完成(cid, 'N1', 0));
    report['學生完成一項活動'] = { reads: one.reads, writes: one.writes };
    assert.equal(one.writes, 1, '更新時間不得增加寫入');
    // Codex 補審 D2 追加情境。
    await touchRoster(cid); await open(cid); await age(cid, classes, 3600000); await open(cid);
    await run('getCompletionBoard', teacher, { courseId: cid });
    const days = [];
    for (let day = 0; day < 7; day++) { // N2 七天沒有進度，N1 每天 5 人更新
      await age(cid, classes, 86400000 - 3600000 * 4);
      for (let i = 0; i < 5; i++) await actions.影片完成(cid, 'N1', i);
      days.push((await measure(() => open(cid))).reads);
    }
    report['一班閒置、別班連續七天各 5 人更新（每天讀取）'] = days;
    console.log('days', days.join(','));
    assert.ok(Math.max(...days.slice(0, 6)) <= 35, '閒置班不得累積重讀：' + days);
    const triple = [];
    await age(cid, classes, 3600000); await open(cid);
    for (let i = 0; i < 5; i++) await actions.未達標(cid, 'N1', 0); // 同一人多次、狀態不變
    for (let i = 0; i < 3; i++) triple.push((await measure(() => open(cid))).reads);
    report['同一人更新 5 次後連開三次'] = triple;
    assert.ok(Math.max(...triple) <= 20, String(triple));
    await age(cid, classes, 3600000);
    for (let i = 0; i < 30; i++) await actions.影片完成(cid, 'test', 0);
    await row('test 班大量練習、正式班無更新（含四班推進界線）', 30);
    await age(cid, classes, 3600000); await open(cid); // 重疊過後第一次推進界線
    await row('其後再打開', 20, undefined, (m) => assert.equal(m.writes, 0));
    // 一班連續失敗：別班照常推進，失敗班的界線停住，只多讀期間有變動的學生。
    await age(cid, classes, 3600000); await open(cid);
    const doc = db.doc, log = console.error, stuck = [];
    console.error = () => {};
    try {
      for (let n = 0; n < 4; n++) {
        await age(cid, classes, 3600000);
        for (let i = 0; i < 5; i++) await actions.影片完成(cid, 'N1', n * 5 + i);
        db.doc = function (p) { return p === `courses/${cid}/statsPrivate/roster_N2` ? { get: async () => { throw Error('synthetic'); } } : doc.call(db, p); };
        const m = await measure(() => open(cid));
        db.doc = doc;
        assert.equal(m.value.classes.find((x) => x.classId === 'N2').status, 'stale');
        stuck.push(m.reads);
      }
    } finally { db.doc = doc; console.error = log; }
    report['一班連續失敗四次、別班每次 5 人更新'] = stuck;
    assert.ok(Math.max(...stuck) <= 30, '失敗班不得拖高別班讀取：' + stuck);
    await row('失敗班恢復（補讀期間 20 人）', 45);
    const r = await same(cid, '量測後', front.unpackBoard(await open(cid)));
    const olds = await Promise.all(classes.map(async (cl) => classCompletionSummary(withoutArchivedChapters((await raw(cid, cl)).published), cl, (await raw(cid, cl)).rows, Date.now())));
    const all = allClassCompletionSummary(olds);
    assert.deepEqual([r.total.count, r.total.allDone, r.total.doneSum, r.total.totalSum, r.total.averageDone], [all.count, all.allDone, all.doneSum, all.totalSum, all.averageDone]);
  },
};
const info = console.info; console.info = () => {};
let failed = 0;
const only = process.argv[2];
for (const [name, work] of Object.entries(cases)) {
  if (only && !name.includes(only)) continue;
  try { await work(); console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '\n', e.stack); }
}
console.info = info;
console.log(JSON.stringify(report, null, 1));
await db.terminate();
console.log(failed ? `${failed} FAILED` : `ALL PASS (${only ? 'partial' : Object.keys(cases).length})`);
process.exit(failed ? 1 : 0);
