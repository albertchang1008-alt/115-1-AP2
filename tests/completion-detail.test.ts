import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerReminders, boardItems, itemCell, reminderText } from '../shared/completionDetail';
import { boardStudents, chapterDetailItems, currentClassCourse, type CompletionStudent } from '../shared/completionBoard';
import { chapterCompletion, type Activity, type Course, type Progress } from '../shared/model';
import { addTiming } from '../shared/timingStats';
import { computeIntegrityUnitStats } from '../shared/answerIntegrity';

const act = (id: string, type: Activity['type'], extra: Partial<Activity> = {}): Activity => ({ id, type, title: id, description: '', phase: 'after', url: 'https://example.edu/', ...extra });
const unit = (id: string, group: string, extra = {}) => ({ id, title: id, group, description: '', bankVersion: 'v1', activities: [] as Activity[], required: true, threshold: 80, opensAt: '', dueAt: '', ...extra });
const chapter = (title: string, activities: Activity[] = [], extra = {}) => ({ title, description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities, ...extra });
const make = (extra: Partial<Course> = {}): Course => ({
  id: 'c', title: '假課程', term: '', description: '', sheetsUrl: '', classIds: ['A', 'B'],
  units: [unit('u1', '甲'), unit('u2', '甲', { bankVersion: '' }), unit('u3', '乙')],
  chapters: {
    甲: chapter('甲', [
      act('m', 'html', { tracking: 'interactive' }), act('r', 'html', { tracking: 'reading' }), act('v', 'youtube'), act('l', 'link'),
      act('w', 'assignment'), act('f', 'reflection'), act('q', 'quiz'),
    ]),
    乙: chapter('乙', [], { opensAt: '2099-01-01T00:00' }),
  },
  ...extra,
});
const person = (progress: Partial<Progress>, extra: Partial<CompletionStudent> = {}): CompletionStudent => ({
  name: '假學生', studentId: '1', email: '', classId: 'A', enabled: true, uid: 'x', progress: { units: {}, activities: {}, ...progress } as Progress, ...extra,
});
const state = (course: Course, key: string, p: Partial<Progress>) => {
  const view = currentClassCourse(course, 'A'), item = boardItems(view).flatMap((x) => x.items).find((x) => x.key === key)!;
  return itemCell(view, item, person(p), Date.parse('2026-12-24T03:00:00Z'));
};

test('單一活動選單：選做活動也列入；作業、反思、舊式測驗活動與沒有題庫的次單元不列', () => {
  const items = boardItems(currentClassCourse(make(), 'A'));
  assert.deepEqual(items.map((x) => [x.name, x.items.map((i) => [i.key, i.kind, i.required])]), [
    ['甲', [['activity:m', 'material', true], ['activity:r', 'reading', false], ['activity:v', 'video', false], ['activity:l', 'link', true], ['unit:u1', 'quiz', true]]],
    ['乙', [['unit:u3', 'quiz', true]]],
  ]);
  const archived = make();
  archived.units[2].visibility = 'archived';
  assert.deepEqual(boardItems(currentClassCourse(archived, 'A')).map((x) => x.name), ['甲'], '已考完單元不列');
});
test('四種活動的三態與時間來源', () => {
  const c = make(), key = 'chapter:甲_';
  const a = (id: string, record?: object, history?: object) => state(c, 'activity:' + id, {
    ...(record ? { activities: { [key + id]: record } as any } : {}), ...(history ? { activityHistory: { [key + id]: history } as any } : {}),
  });
  for (const id of ['m', 'r', 'v', 'l']) assert.deepEqual([a(id).state, a(id).at], ['notStarted', undefined], id);
  // 互動教材：只開啟也是進行中；時間是最近開啟，不拿 activities.updatedAt 充當。
  const opened = a('m', undefined, { opens: 1, completions: 0, lastAt: 10 });
  assert.deepEqual([opened.state, opened.at, opened.firstDoneAt], ['inProgress', 10, undefined]);
  const done = a('m', { position: 1, completed: true, updatedAt: 99 }, { opens: 1, completions: 1, lastAt: 10, firstCompletedAt: 30, estimated: true });
  assert.deepEqual([done.state, done.at, done.firstDoneAt, done.estimated], ['done', 10, 30, true]);
  assert.deepEqual([a('m', { position: 1, completed: true }).state, a('m', { position: 1, completed: true }).at], ['done', undefined], '舊教材沒有時間');
  const odd = a('m', undefined, { opens: 1, completions: 1, lastAt: 10 });
  assert.deepEqual([odd.state, odd.mismatch], ['inProgress', true], '不自行改成完成');
  // 連結 position 為 0 仍是已開啟；影片暫停為進行中。
  assert.deepEqual([a('l', { position: 0, completed: false, updatedAt: 5 }).state, a('l', { position: 0, completed: false, updatedAt: 5 }).at], ['inProgress', 5]);
  assert.equal(a('l', { position: 0, completed: true, updatedAt: 5 }).state, 'done');
  assert.equal(a('v', { position: 40, completed: false, updatedAt: 5 }).state, 'inProgress');
});
test('次單元測驗：門檻、無成績不當 0 分、閃卡與錯題算進行中、未開放另標', () => {
  const c = make(), q = (u1?: object, extra = {}) => state(c, 'unit:u1', { ...(u1 ? { units: { u1 } as any } : {}), ...extra });
  assert.deepEqual([q().state, q().best, q().attempts], ['notStarted', undefined, 0]);
  const flash = q({ best: -1, attempts: 2, fullAttempts: 1, updatedAt: 7 });
  assert.deepEqual([flash.state, flash.best, flash.attempts, flash.at], ['inProgress', undefined, 2, 7]);
  assert.equal(q({ best: 79, attempts: 1 }).state, 'inProgress');
  assert.equal(q({ best: 80, attempts: 1 }).state, 'done');
  assert.equal(q(undefined, { attempted: { u1: { q1: 1 } } }).state, 'inProgress');
  c.chapters!.甲.threshold = 0;
  assert.equal(q().state, 'notStarted', '門檻 0、沒有成績仍是未開始');
  assert.equal(state(c, 'unit:u3', {}).notOpen, true);
  assert.deepEqual([state(c, 'unit:u3', { units: { u3: { best: 90, attempts: 1 } } as any }).state, state(c, 'unit:u3', { units: { u3: { best: 90, attempts: 1 } } as any }).notOpen], ['done', false]);
});
test('舊課程的活動鍵：完成公式、單一活動與個人明細選到同一筆紀錄', () => {
  const c = make({ chapters: undefined, units: [unit('u1', '甲', { activities: [act('m', 'link')] }), unit('u2', '甲')] });
  const view = currentClassCourse(c, 'A'), item = boardItems(view)[0].items[0];
  const done = { position: 0, completed: true, updatedAt: 1 }, open = { position: 0, completed: false, updatedAt: 2 };
  for (const [legacy, current, expected, at] of [
    [done, open, 'done', 1], [open, done, 'done', 1], [open, undefined, 'inProgress', 2], [undefined, open, 'inProgress', 2], [undefined, undefined, 'notStarted', undefined],
  ] as const) {
    const p = { units: {}, activities: { ...(legacy ? { u1_m: legacy } : {}), ...(current ? { 'chapter:甲_m': current } : {}) } } as Progress;
    const cell = itemCell(view, item, person(p), 0);
    assert.deepEqual([cell.state, cell.at], [expected, at]);
    assert.equal(chapterCompletion(view, '甲', p).completedActivities, expected === 'done' ? 1 : 0);
    assert.equal(chapterDetailItems(view, '甲', p).activities[0].done, expected === 'done');
  }
});
test('作答提醒：全班中位數、同帳號只算一次、停用與未登入不計、缺時間另計、test 班不計', () => {
  const c = make({ units: [unit('u1', '甲'), unit('u3', '乙'), unit('rev', '乙', { review: true })] });
  const attempt = (id: string, seconds: number, extra = {}) => ({
    id, uid: '', courseId: 'c', classId: 'A', unitId: 'u1', version: 'v1', mode: 'quiz', full: true, clientAt: 1, score: 100, duration: seconds * 10,
    leaveCount: 0, leaveSeconds: 0, answers: Array.from({ length: 10 }, (_, i) => ({ questionId: 'q' + i, selected: 'a', correct: true, seconds: i % 2 ? seconds * 1.8 : seconds * 0.2 })), ...extra,
  }) as any;
  const entry = (a: any) => ({ best: 100, attempts: 1, updatedAt: 1, timing: addTiming(undefined, a) });
  const list = [
    person({ units: { u1: entry(attempt('a', 5)), u3: entry(attempt('b', 30, { unitId: 'u3' })), rev: entry(attempt('r', 1)) } as any }, { uid: 'fast', studentId: '1' }),
    person({ units: { u1: entry(attempt('c', 30, { answers: attempt('', 30).answers.map((x: any) => ({ ...x, seconds: 30 })) })) } as any }, { uid: 'uniform', studentId: '2' }),
    person({ units: { u1: entry(attempt('d', 40, { integrity: 'left-screen', leaveCount: 5, leaveSeconds: 70 })) } as any }, { uid: 'left', studentId: '3' }),
    person({ units: { u1: { best: 50, attempts: 3, updatedAt: 1 } } as any }, { uid: 'old', studentId: '4' }),
    person({}, { uid: null, studentId: '5' }),
    person({ units: { u1: entry(attempt('e', 1)) } as any }, { uid: 'off', studentId: '6', enabled: false }),
    person({ units: { u1: entry(attempt('f', 1)) } as any }, { uid: 'flag', studentId: '7', test: true }),
  ];
  const students = boardStudents(list), view = currentClassCourse(c, 'A'), r = answerReminders(view, 'A', students);
  assert.equal(students.length, 5);
  assert.deepEqual([...r.byStudent].map(([uid, x]) => [uid, reminderText(x)]), [['fast', ['偏快 1 類']], ['uniform', ['時間平均 1 類']], ['left', ['未列成績 1 次']]]);
  assert.deepEqual([r.people, r.missing], [3, 1]);
  assert.equal(r.byStudent.get('fast')!.items[0].medianSeconds, 30);
  const twice = answerReminders(view, 'A', [...students, { ...students[0], studentId: '9' }]);
  assert.deepEqual([twice.people, twice.byStudent.get('fast')!.items[0].medianSeconds], [3, 30]);
  assert.equal(answerReminders(view, 'test', students).people, 0);
  // 與直接由原始作答計算的結果相同。
  const raw = computeIntegrityUnitStats(c.units[0], [{ uid: 'fast', name: '', studentId: '1', classId: 'A' }, { uid: 'uniform', name: '', studentId: '2', classId: 'A' }, { uid: 'left', name: '', studentId: '3', classId: 'A' }], [
    attempt('a', 5, { uid: 'fast' }), attempt('c', 30, { uid: 'uniform', answers: attempt('', 30).answers.map((x: any) => ({ ...x, seconds: 30 })) }), attempt('d', 40, { uid: 'left', integrity: 'left-screen', leaveCount: 5, leaveSeconds: 70 }),
  ]);
  assert.deepEqual(raw.rows.map((x) => x.reasons), [['fast'], ['uniform'], ['fast', 'uniform'].slice(0, 0)]);
});

test('只留下首次完成時間的歷史算進行中並標示不一致；已考完的分類有標示；換鍵不遺失首次完成', () => {
  const cell = state(make(), 'activity:m', { activityHistory: { 'chapter:甲_m': { opens: 0, completions: 0, firstCompletedAt: 30 } } as any });
  assert.deepEqual([cell.state, cell.firstDoneAt, cell.mismatch], ['inProgress', 30, true]);
  const mixed = make();
  mixed.units[1] = { ...mixed.units[1], bankVersion: 'v1', visibility: 'archived' };
  assert.deepEqual(boardItems(currentClassCourse(mixed, 'A'))[0].items.filter((x) => x.kind === 'quiz').map((x) => x.title), ['u1', 'u2（已考完）']);
  const legacy = make({ chapters: undefined, units: [unit('u1', '甲', { activities: [act('m', 'html', { tracking: 'interactive' })] })] });
  const moved = state(legacy, 'activity:m', { activities: { u1_m: { position: 0, completed: true, updatedAt: 5 } } as any,
    activityHistory: { u1_m: { opens: 1, completions: 1, firstCompletedAt: 5 }, 'chapter:甲_m': { opens: 1, completions: 0, lastAt: 9 } } as any });
  assert.deepEqual([moved.state, moved.firstDoneAt, moved.at], ['done', 5, 9]);
});
