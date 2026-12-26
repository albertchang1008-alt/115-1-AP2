import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardChapters, boardCodes, boardConditions, boardSummary, boardTotal, duplicateAccounts, packBoard, unpackBoard, type BoardStates } from '../shared/completionBase';
import { chapterCellState, classCompletionSummary, completionBoardCourse, withoutArchivedChapters } from '../shared/completionBoard';
import { withoutTiming } from '../shared/timingStats';
import { withoutDisabledActivities } from '../shared/features';
import { emptyProgress, orderedChapters, parseCourseTime, type Activity, type Course, type Progress } from '../shared/model';
import { fixtureCourse, fixtureNow as now, fixtureRows } from './fixtures/completion-board-data';

const build = (course: Course, classId: string, people: Progress[]): BoardStates => {
  const chapters = boardChapters(course, classId), view = completionBoardCourse(course, classId);
  return { chapters, rows: people.map((p, i) => ({ k: 's' + i, u: 'u' + i, s: boardCodes(view, chapters, p) })) };
};
const person = (progress: Progress) => ({ name: '', studentId: '', email: '', classId: '', enabled: true, progress });
const key = (course: Course, classId = 'A') => JSON.stringify(boardConditions(course, classId));
const act = (id: string, extra: Partial<Activity> = {}): Activity => ({ id, type: 'link', title: id, description: '', phase: 'after', url: 'https://example.edu/', ...extra });
const chapter = (title: string, activities: Activity[] = [], extra = {}) => ({ title, description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities, ...extra });
const unit = (id: string, group: string, extra = {}) => ({ id, title: id, group, description: '', bankVersion: 'v1', activities: [] as Activity[], required: true, threshold: 80, opensAt: '', dueAt: '', ...extra });
const base = (): Course => ({
  id: 'c', title: '假課程', term: '', description: '', sheetsUrl: '', classIds: ['A', 'B'],
  units: [unit('u1', '甲'), unit('u2', '甲'), unit('u3', '乙'), unit('u4', '丙')],
  chapters: { 甲: chapter('甲', [act('a1')]), 乙: chapter('乙', [act('a2', { required: false })], { dueAt: '2026-10-01T00:00' }), 丙: chapter('丙', [], { required: false }) },
  chapterOrder: ['甲', '乙', '丙'],
});
const change = (edit: (c: Course) => void) => { const c = structuredClone(base()); edit(c); return c; };

test('底的摘要與原本逐份進度計算逐欄相同；已考完單元在讀取時才拿掉', () => {
  for (const course of [fixtureCourse, { ...fixtureCourse, units: fixtureCourse.units.map((u, i) => (i ? u : { ...u, visibility: 'archived' as const })) }])
    for (const cl of fixtureCourse.classIds) {
      const rows = fixtureRows[cl], mine = boardSummary(course, cl, build(course, cl, rows.map((r) => r.progress)));
      const { overdue: _overdue, ...expected } = classCompletionSummary(withoutArchivedChapters(completionBoardCourse(course, cl)), cl, rows, now);
      assert.deepEqual(mine, expected);
    }
});
test('混合單元：先套班級範圍再判斷已考完；只剩已考完分類的班不計入目前完成率（與舊看板不同）', () => {
  for (const legacy of [false, true]) {
    const c = change((x) => {
      x.units[0].visibility = 'archived';
      x.classUnits = { A: ['u1', 'u2', 'u3'], B: ['u1', 'u3'] };
      if (legacy) { delete x.chapters; delete x.chapterOrder; }
    });
    const people = [{ units: { u1: { best: 100, attempts: 1 }, u3: { best: 100, attempts: 1 } }, activities: {} } as unknown as Progress];
    const a = boardSummary(c, 'A', build(c, 'A', people)), b = boardSummary(c, 'B', build(c, 'B', people));
    assert.ok(a.rates.甲, '仍有目前分類的班維持整章');
    assert.equal(b.rates.甲, undefined);
    assert.deepEqual([b.requiredTotal, b.doneSum], [1, 1]);
    assert.equal(boardSummary(c, 'B', build(c, 'B', people), 'all').rates.甲.total, 1);
    const old = classCompletionSummary(withoutArchivedChapters(c), 'B', people.map(person), now);
    assert.equal(old.requiredTotal, 2, '舊看板仍計入');
  }
});
test('重複帳號只標示、不刪列；未登入不算重複', () => {
  assert.equal(duplicateAccounts([['1', 'x'], ['2', 'x'], ['3', ''], ['4', '']].map(([k, u]) => ({ k, u, s: '' }))), 1);
});
test('狀態代碼：閃卡、未達標、只做活動算進行中；達標看期限；空進度與缺欄位算未開始', () => {
  const c = base(), view = completionBoardCourse(c, 'A'), names = boardChapters(c, 'A');
  const p = (units: object, activities = {}) => ({ units, activities }) as Progress;
  const late = parseCourseTime('2026-10-02T00:00');
  assert.equal(boardCodes(view, names, undefined), 'nnn');
  assert.equal(boardCodes(view, names, {} as Progress), 'nnn');
  assert.equal(boardCodes(view, names, p({ u1: { best: -1, attempts: 1 }, u3: { best: 79, attempts: 2 } })), 'ppn');
  assert.equal(boardCodes(view, names, p({ u1: { best: 80 }, u2: { best: 80 }, u3: { best: 80, passedAt: late } }, { 'chapter:甲_a1': { completed: true } })), 'dln');
  assert.equal(boardCodes(view, names, p({}, { 'chapter:甲_a1': { completed: true } })), 'pnn');
  assert.equal(boardCodes(view, names, p({ u1: { best: 80, attempts: 1 }, u2: { best: 80 } }, { 'chapter:甲_a1': { completed: false } })), 'pnn', '完成被改回未完成');
  for (const [i, { name }] of orderedChapters(view).entries()) {
    const progress = p({ u3: { best: 90, attempts: 1, passedAt: late } });
    const cell = chapterCellState(view, name, progress, now), code = boardCodes(view, names, progress)[i];
    assert.equal(code === 'd' || code === 'l', cell.state === 'done');
    assert.equal(code === 'l', cell.lateDone);
  }
});
test('完成條件：影響完成度的改動才會改變；改說明、排序、開放時間與已考完不會', () => {
  const same = key(base());
  const unchanged: [string, (c: Course) => void][] = [
    ['說明與標題', (c) => { c.title = '新'; c.chapters!.甲.description = '新'; c.chapters!.甲.title = '新'; c.units[0].title = '新'; }],
    ['排序', (c) => { c.chapterOrder!.reverse(); c.units.reverse(); }],
    ['開放時間', (c) => { c.chapters!.甲.opensAt = '2099-01-01T00:00'; }],
    ['已考完', (c) => { c.units[0].visibility = 'archived'; }],
    ['更新題庫', (c) => { c.units[0].bankVersion = 'v2'; }],
    ['選做活動', (c) => { c.chapters!.乙.activities = []; }],
    ['別班設定', (c) => { c.chapterOverrides = { B: { 甲: { threshold: 60 } } }; c.classUnits = { B: ['u1'] }; }],
  ];
  const changed: [string, (c: Course) => void][] = [
    ['必做', (c) => { c.chapters!.甲.required = false; }],
    ['門檻', (c) => { c.chapters!.甲.threshold = 60; }],
    ['期限', (c) => { c.chapters!.甲.dueAt = '2026-12-31T00:00'; }],
    ['必做活動', (c) => { c.chapters!.甲.activities.push(act('new')); }],
    ['活動改必做', (c) => { c.chapters!.乙.activities[0].required = true; }],
    ['題庫從有到無', (c) => { c.units[0].bankVersion = ''; }],
    ['隱藏次單元', (c) => { c.units[0].visibility = 'hidden'; }],
    ['次單元換單元', (c) => { c.units[0].group = '乙'; }],
    ['班級適用單元', (c) => { c.classUnits = { A: ['u1'] }; }],
    ['班級個別設定', (c) => { c.chapterOverrides = { A: { 甲: { threshold: 60 } } }; }],
  ];
  for (const [name, edit] of unchanged) assert.equal(key(change(edit)), same, name);
  for (const [name, edit] of changed) assert.notEqual(key(change(edit)), same, name);
  const work = change((c) => { c.chapters!.甲.activities.push(act('hw', { type: 'assignment', required: true })); });
  assert.notEqual(key(withoutDisabledActivities(work, { assignments: true })), key(withoutDisabledActivities(work, {})), '作業功能開關');
});
test('舊格式課程：活動鍵跟著第一個分類，順序改變要重算', () => {
  const c = base();
  delete c.chapters; delete c.chapterOrder;
  c.units[0].activities = [act('a1')];
  const swapped = structuredClone(c);
  [swapped.units[0], swapped.units[1]] = [swapped.units[1], swapped.units[0]];
  assert.notEqual(key(c), key(swapped));
  const p = { units: {}, activities: { u1_a1: { position: 1, completed: true, updatedAt: 1 } } } as Progress;
  const expected = classCompletionSummary(c, 'A', [person(p)], now);
  assert.equal(boardSummary(c, 'A', build(c, 'A', [p])).rates.甲.done, expected.rates.甲.done);
});
test('零分母：沒有學生或沒有應完成單元回 null；總計只以有適用單元的班級為分母', () => {
  const c = change((x) => { x.classUnits = { B: ['u4'] }; });
  const done = { units: { u1: { best: 90 }, u2: { best: 90 } }, activities: { 'chapter:甲_a1': { completed: true } } } as unknown as Progress;
  const a = boardSummary(c, 'A', build(c, 'A', [done, emptyProgress()])), b = boardSummary(c, 'B', build(c, 'B', [emptyProgress()]));
  assert.deepEqual([a.count, a.averageDone, a.requiredTotal, a.allDone], [2, 0.5, 2, 0]);
  assert.deepEqual([b.count, b.averageDone, b.requiredTotal, b.allDone], [1, null, 0, 0]);
  const empty = boardSummary(c, 'A', build(c, 'A', []));
  assert.deepEqual([empty.count, empty.averageDone, empty.rates.甲.percent], [0, null, null]);
  const total = boardTotal([a, b]);
  assert.deepEqual([total.count, total.doneSum, total.totalSum, total.averageDone, total.requiredTotal], [3, 1, 4, 0.5, 2]);
  assert.deepEqual([total.rates.甲.done, total.rates.甲.total, total.rates.丙.total], [1, 2, 3]);
  assert.equal(boardTotal([b]).averageDone, null);
});
test('同一單元有的班必做、有的班選看：完成率只算必做班；沒有可完成項目的單元不列完成率', () => {
  const c = change((x) => {
    x.classUnits = {};
    x.chapterOverrides = { B: { 甲: { required: false } } } as any;
    x.chapters!.空 = chapter('空');
    x.chapters!.空.required = false;
  });
  const done = { units: { u1: { best: 90 }, u2: { best: 90 } }, activities: { 'chapter:甲_a1': { completed: true } } } as unknown as Progress;
  const a = boardSummary(c, 'A', build(c, 'A', [done])), b = boardSummary(c, 'B', build(c, 'B', [emptyProgress()]));
  assert.deepEqual([a.rates.甲.required, b.rates.甲.required], [true, false]);
  const total = boardTotal([b, a]);
  assert.deepEqual([total.rates.甲.done, total.rates.甲.total, total.rates.甲.percent, total.rates.甲.required], [1, 1, 100, true]);
  for (const s of [a, b, total]) if (s.rates.空) assert.deepEqual([s.rates.空.percent, s.rates.空.total], [null, 0]);
  const none = structuredClone(c);
  none.chapters!.甲.required = false;
  const only = boardTotal([boardSummary(none, 'A', build(none, 'A', [done])), boardSummary(none, 'B', build(none, 'B', [emptyProgress()]))]);
  assert.deepEqual([only.rates.甲.done, only.rates.甲.total, only.rates.甲.required], [1, 2, false], '全部選看時以選看人數計算');
});
test('回應的短格式展開後與原摘要相同；四班 120 個單元不超過 32 KiB', () => {
  const names = Array.from({ length: 120 }, (_, i) => '第' + i + '單元名稱範例');
  const c: Course = { ...base(), classIds: ['A', 'B', 'C', 'D'], units: names.map((n, i) => unit('u' + i, n)), chapterOrder: names,
    chapters: Object.fromEntries(names.map((n, i) => [n, { ...chapter(n), required: i % 9 !== 0, dueAt: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T23:59` }])),
    classUnits: { D: names.slice(0, 50).map((_, i) => 'u' + i) }, chapterOverrides: { B: { [names[3]]: { dueAt: '' } } } as any };
  const classes = [['A', 54], ['B', 35], ['C', 55], ['D', 1]].map(([id, n]) => ({
    classId: String(id), status: 'ok' as const, updatedAt: 1798082093681, duplicateAccounts: 0,
    summary: boardSummary(c, String(id), build(c, String(id), Array.from({ length: Number(n) }, (_, i) => ({ units: { ['u' + i]: { best: 100 } }, activities: {} }) as unknown as Progress))),
  }));
  const chapters = names.map((name) => ({ name, title: name }));
  const payload = packBoard({ chapters, classes, incomplete: false, testClasses: ['test'] }, true), size = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(size <= 32 * 1024, String(size));
  const open = unpackBoard(JSON.parse(JSON.stringify(payload)));
  assert.deepEqual(open.classes, classes);
  assert.deepEqual(open.total, boardTotal(classes.map((x) => x.summary)));
  assert.deepEqual(open.chapters, chapters);
  const empty = { classId: 'A', status: 'unavailable' as const, updatedAt: 0, summary: null, duplicateAccounts: 0 };
  assert.deepEqual(unpackBoard(packBoard({ chapters, classes: [empty], incomplete: true, testClasses: [] }, true)), { chapters: [], classes: [empty], total: null, incomplete: true, testClasses: [] });
});
test('55 人、120 個單元的底遠低於單份上限；學生端回傳不含完成度時間', () => {
  const names = Array.from({ length: 120 }, (_, i) => '單元名稱範例' + i);
  const c: Course = { ...base(), units: names.map((n, i) => unit('u' + i, n)), chapters: Object.fromEntries(names.map((n) => [n, chapter(n)])), chapterOrder: names };
  assert.ok(Buffer.byteLength(JSON.stringify(build(c, 'A', Array.from({ length: 55 }, emptyProgress)))) < 32 * 1024);
  assert.equal('completionUpdatedAt' in withoutTiming({ ...emptyProgress(), completionUpdatedAt: { seconds: 1 } }), false);
});

test('合法的長單元名稱，四班 120 個單元仍不超過 32 KiB；標題不同時完整還原', () => {
  const names = Array.from({ length: 120 }, (_, i) => '長'.repeat(42) + i);
  const c: Course = { ...base(), classIds: ['A', 'B', 'C', 'D'], units: names.map((n, i) => unit('u' + i, n)), chapterOrder: names, chapterOverrides: {}, classUnits: {},
    chapters: Object.fromEntries(names.map((n) => [n, { ...chapter(n), dueAt: '2026-12-31T23:59' }])) };
  const classes = c.classIds.map((id) => ({ classId: id, status: 'ok' as const, updatedAt: 1, duplicateAccounts: 0, summary: boardSummary(c, id, build(c, id, [emptyProgress()])) }));
  const chapters = names.map((name, i) => ({ name, title: i ? name : '另一個標題' }));
  const payload = packBoard({ chapters, classes, incomplete: false, testClasses: [] }, true), size = Buffer.byteLength(JSON.stringify(payload));
  assert.ok(size <= 32 * 1024, String(size));
  assert.deepEqual(unpackBoard(JSON.parse(JSON.stringify(payload))).chapters, chapters);
});
test('有的班必做、有的班選看：完成率只算必做班，期限仍看所有班', () => {
  const rate = (required: boolean, dueAt: string) => ({ done: 1, total: 1, percent: 100, required, dueAt });
  const s = (classId: string, r: ReturnType<typeof rate>) => ({ classId, count: 1, allDone: 1, doneSum: 1, totalSum: 1, averageDone: 1, requiredTotal: 1, rates: { 甲: r } });
  for (const list of [[s('A', rate(true, '')), s('B', rate(false, '2027-01-01T00:00'))], [s('B', rate(false, '2027-01-01T00:00')), s('A', rate(true, ''))]]) {
    const x = boardTotal(list).rates.甲;
    assert.deepEqual([x.total, x.required, x.dueAt], [1, true, '各班不同']);
  }
});
