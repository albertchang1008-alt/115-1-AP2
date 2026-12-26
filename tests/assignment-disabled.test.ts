import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium, type Page } from 'playwright';
import { withoutDisabledActivities } from '../shared/features';
import { chapterCompletion, completion, type Activity, type Course, type Progress } from '../shared/model';

// 作業上傳開關（features.assignments）關閉時：學生看不到、不計完成度，而且資料不會不見。全部是假資料。
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-course-platform' });
const require = createRequire(import.meta.url);
const f = require('../functions/lib/functions/src/index.js');
const h = require('../functions/tests/helpers/assignment-memory.cjs');
const cid: string = h.courseId, cl = '護二甲';
const homework = (id: string, required = true): Activity => ({
  id, type: 'assignment', title: '手繪圖' + id, description: '', phase: 'after', url: '', required,
  assignment: { opensAt: '', dueAt: '2099-01-01T23:59', closesAt: '', maxFiles: 5, allowResubmit: true },
});
const chapter = (title: string, activities: Activity[], required = true) => ({ title, description: '', required, threshold: 80, opensAt: '', dueAt: '', activities });
const unit = (id: string, group: string, bankVersion = 'v1') => ({ id, title: id, group, description: '', bankVersion, activities: [] as Activity[], required: true, threshold: 80, opensAt: '', dueAt: '' });
/** 甲：題庫＋必做作業；乙：題庫＋連結＋選做作業；丙：只有作業的選看單元。 */
function modern(): Course {
  return {
    id: cid, title: '假資料課程', term: '115-1', description: '', sheetsUrl: '', classIds: [cl],
    units: [unit('u1', '甲'), unit('u2', '乙'), unit('u3', '丙', '')],
    chapters: {
      甲: chapter('甲', [homework('hw1')]),
      乙: chapter('乙', [{ id: 'link', type: 'link', title: '連結', description: '', phase: 'before', url: 'https://example.edu/' }, homework('hw2', false)]),
      丙: chapter('丙', [homework('hw3')], false),
    },
    chapterOrder: ['甲', '乙', '丙'],
  };
}
/** 舊格式：沒有 chapters，活動掛在題目分類。 */
function legacy(): Course {
  const { chapters: _c, chapterOrder: _o, ...course } = modern();
  course.units = [{ ...unit('u1', '甲'), activities: [homework('hw1')] }, unit('u2', '乙')];
  return course;
}
const passed: Progress = {
  units: { u1: { best: 90, attempts: 1, updatedAt: 1 }, u2: { best: 90, attempts: 1, updatedAt: 1 } },
  activities: { 'chapter:乙_link': { position: 0, completed: true, updatedAt: 1 } },
};
const teacher = (data: object) => ({ auth: h.auth('teacher'), data: { courseId: cid, classId: cl, ...data } });
function seed(course: Course, assignments: boolean, progress: Progress = passed) {
  const ctx = h.memoryDb();
  // published.features 故意放相反的舊值：完成度只能看課程紀錄最上層。
  ctx.data.set('courses/' + cid, {
    teacherIds: ['teacher'], rosterVersion: 2, revision: 1, classIds: [cl], features: { assignments },
    draft: structuredClone(course), published: { ...structuredClone(course), features: { assignments: !assignments } },
  });
  ctx.data.set(`enrollments/${cid}__student@example.edu`, { courseId: cid, email: 'student@example.edu', studentId: 'T001', name: '測試甲', classId: cl, enabled: true });
  ctx.data.set('profiles/student-uid', { email: 'student@example.edu' });
  ctx.data.set(`courses/${cid}/progress/student-uid`, { uid: 'student-uid', classId: cl, ...structuredClone(progress) });
  return ctx;
}
const toggle = (ctx: any, assignments: boolean) => { ctx.data.get('courses/' + cid).features = { assignments }; };
const studentCourse = async (): Promise<Course> => (await f.bootstrap.run({ auth: h.auth('student'), data: {} })).courses[0];
/** 學生端與每個後端完成度入口，回傳同一組數字才算一致。 */
async function everywhere(ctx: any, progress: Progress) {
  ctx.data.delete(`courses/${cid}/completionDaily/${encodeURIComponent(cl)}`); // 先測沒有快取的即時計算
  const raw = await studentCourse(), course = withoutDisabledActivities(raw, raw.features);
  const expected = completion(course, progress);
  const live = await f.getCompletionSummary.run(teacher({}));
  const daily = await f.getCompletionDaily.run(teacher({ refresh: true }));
  const cached = await f.getCompletionSummary.run(teacher({}));
  const page = await f.getCompletion.run(teacher({}));
  const snapshotId = 'snap' + Math.random().toString(36).slice(2, 10);
  await f.createSnapshot.run(teacher({ snapshotId }));
  const { meta, rows } = await f.getSnapshots.run(teacher({ snapshotId }));
  assert.equal(cached.source, 'completionBoard');
  for (const [name, s] of [['即時', live], ['每日', daily.summary], ['再查一次', cached]] as const) {
    assert.deepEqual([s.completedRequiredChapters, s.requiredChapterOpportunities], [expected.done, expected.total], name);
    for (const x of s.chapters) {
      const mine = chapterCompletion(course, x.chapterId, progress);
      assert.deepEqual([x.opportunities, x.completed], [Number(mine.eligible), Number(mine.eligible && mine.done)], `${name} ${x.chapterId}`);
    }
  }
  assert.deepEqual([daily.board.doneSum, daily.board.totalSum], [expected.done, expected.total], '看板摘要');
  assert.deepEqual(completion(page.course, page.rows[0].progress), expected, '完成度看板');
  assert.deepEqual(completion(meta.course, rows[0].progress, meta.completionFormulaVersion), expected, '結算');
  return expected;
}

test('withoutDisabledActivities：只去掉作業、不改傳入物件；新舊格式都適用；開啟或沒有作業時回傳原物件', () => {
  for (const course of [modern(), legacy()]) {
    const before = structuredClone(course);
    for (const features of [undefined, {}, { assignments: false }]) {
      const out = withoutDisabledActivities(course, features);
      assert.ok(!JSON.stringify(out).includes('"assignment"'));
      assert.equal('chapters' in out, 'chapters' in course, '舊格式不可長出 chapters');
      assert.equal(out.units.length, course.units.length);
    }
    assert.deepEqual(course, before);
    assert.equal(withoutDisabledActivities(course, { assignments: true }), course);
  }
  assert.deepEqual(withoutDisabledActivities(modern(), {}).chapters!.乙.activities.map((a) => a.id), ['link']);
  const plain = withoutDisabledActivities(modern(), {});
  assert.equal(withoutDisabledActivities(plain, {}), plain);
});

test('必做完成度：關閉時不計作業，前後端所有入口相同；重新開啟恢復計算，已送出的紀錄還在', async () => {
  const ctx = seed(modern(), false);
  try {
    assert.deepEqual(await everywhere(ctx, passed), { done: 2, total: 2 });
    toggle(ctx, true); // 開關改變後，舊的每日快取不能沿用
    assert.equal((await f.getCompletionDaily.run(teacher({}))).cached, false);
    assert.equal((await f.getCompletionSummary.run(teacher({}))).completedRequiredChapters, 1);
    assert.deepEqual(await everywhere(ctx, passed), { done: 1, total: 2 });
    const submitted: Progress = { ...passed, activities: { ...passed.activities, 'chapter:甲_hw1': { position: 0, completed: true, updatedAt: 2 } } };
    ctx.data.set(`courses/${cid}/progress/student-uid`, { uid: 'student-uid', classId: cl, ...structuredClone(submitted) });
    assert.deepEqual(await everywhere(ctx, submitted), { done: 2, total: 2 });
    toggle(ctx, false);
    assert.deepEqual(await everywhere(ctx, submitted), { done: 2, total: 2 });
    const own = await f.getProgress.run({ auth: h.auth('student'), data: { courseId: cid } });
    assert.equal(own.activities['chapter:甲_hw1'].completed, true, '關閉期間紀錄仍在');
    toggle(ctx, true);
    assert.deepEqual(await everywhere(ctx, submitted), { done: 2, total: 2 });
  } finally { ctx.restore(); }
});

test('舊格式課程與「只有作業的必做單元」：關閉時不列入分母，前後端相同', async () => {
  let ctx = seed(legacy(), false);
  try {
    assert.deepEqual(await everywhere(ctx, passed), { done: 2, total: 2 });
    toggle(ctx, true);
    assert.deepEqual(await everywhere(ctx, passed), { done: 1, total: 2 });
  } finally { ctx.restore(); }
  const only = modern();
  only.chapters!.丙.required = true;
  ctx = seed(only, false);
  try {
    assert.deepEqual(await everywhere(ctx, passed), { done: 2, total: 2 });
    toggle(ctx, true);
    assert.deepEqual(await everywhere(ctx, passed), { done: 1, total: 3 });
  } finally { ctx.restore(); }
});

test('關閉時保存草稿、發布、合併單元、MCP 修改，作業活動都不會被刪掉；教師讀到的草稿與學生端版本也完整', async () => {
  const course = modern();
  course.units = course.units.filter((u) => u.id !== 'u3'); // 合併規則：來源單元不可再有題目分類
  const ctx = seed(course, false), root = () => ctx.data.get('courses/' + cid);
  for (const u of course.units) ctx.data.set(`banks/${cid}_${u.id}_v1`, {});
  const ids = (c: Course) => Object.values(c.chapters!).flatMap((x) => x.activities).filter((a) => a.type === 'assignment').map((a) => a.id).sort();
  const all = ['hw1', 'hw2', 'hw3'];
  try {
    const opened = (await f.bootstrap.run({ auth: h.auth('teacher'), data: {} })).courses[0];
    assert.deepEqual(ids(opened), all, '教師開啟編輯器');
    await f.saveCourse.run(teacher({ course: { ...opened, features: { ...opened.features, assignments: false } }, expectedRevision: opened.revision }));
    assert.deepEqual(ids(root().draft), all, '保存草稿');
    assert.equal(root().features.assignments, false);
    const published = await f.publishCourse.run(teacher({}));
    assert.deepEqual([ids(published), ids(root().published)], [all, all], '發布');
    assert.deepEqual(ids(await f.getPublished.run(teacher({}))), all, '讀取學生端版本');
    await f.patchCourseDraft.run(teacher({ expectedRevision: root().revision, requestId: '11111111-1111-4111-8111-111111111111', ops: [{ op: 'updateChapterSettings', chapter: '甲', patch: { threshold: 90 } }] }));
    assert.deepEqual(ids(root().draft), all, 'MCP 修改');
    await f.publishCourse.run(teacher({}));
    const merge = { sourceName: '丙', targetName: '乙' };
    const { confirmationToken } = await f.mergeChapter.run(teacher({ ...merge, preview: true }));
    await f.mergeChapter.run(teacher({ ...merge, confirmationToken }));
    assert.deepEqual([ids(root().draft), ids(root().published)], [all, all], '合併單元');
  } finally { ctx.restore(); }
});

const shots = process.env.ASSIGNMENT_OFF_SHOTS_DIR;
test('畫面（390）：學生卡片、直接網址、只有作業的單元、教師預覽、後台提示；編輯後保存不遺失', async () => {
  const files = buildSync({
    entryPoints: ['tests/fixtures/assignment-disabled.tsx'], bundle: true, write: false, outfile: 'app.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }, loader: { '.woff2': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
  }).outputFiles;
  const text = (ext: string) => files.find((x) => x.path.endsWith(ext))!.text;
  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page: Page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => new URL(route.request().url()).pathname === '/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' }) : route.abort());
    await page.goto('https://assignment-off.test/');
    await page.addStyleTag({ content: text('.css').replace(/^@import[^;]+;\s*/, '') });
    await page.addScriptTag({ content: text('.js') });
    const show = (name: string, ...args: unknown[]) => page.evaluate(([n, a]) => (window as any)[n as string](...(a as unknown[])), [name, args] as const);
    const check = async (name: string) => {
      for (const scale of ['1.3', '1']) {
        await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s), scale);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1, `${name} ${scale} 水平溢出`);
      }
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true, animations: 'disabled' }); }
    };
    const enrolled = (assignments: boolean) => ({ ...modern(), enrollmentClassId: cl, studentName: '測試甲', features: { assignments } });
    const base = `#/course/${encodeURIComponent(cid)}`, direct = `${base}/unit/u1/activity/hw1`;

    // 首頁：關閉時兩個必做單元都完成；只有作業的單元不出現，也不會被當成「已完成」
    await show('student', enrolled(false), passed);
    await page.getByText('必做單元完成 2 / 2').waitFor();
    assert.equal(await page.getByRole('heading', { name: '丙' }).count(), 0);
    await check('01-home-off-390');
    await show('student', enrolled(true), passed);
    await page.getByText('必做單元完成 1 / 2').waitFor();
    assert.equal(await page.getByRole('heading', { name: '丙' }).count(), 1);

    // 單元頁：關閉時沒有作業卡與「課後」分頁，預設停在練習
    await show('student', enrolled(false), passed, `${base}/unit/u1`);
    await page.getByRole('tab', { name: /練習/, selected: true }).waitFor();
    assert.equal(await page.getByRole('tab').count(), 1);
    assert.equal(await page.getByText('手繪圖hw1').count(), 0);
    await check('02-unit-off-390');
    await show('student', enrolled(true), passed, `${base}/unit/u1`);
    await page.getByRole('button', { name: /手繪圖hw1，作業上傳，必做/ }).waitFor();
    await page.getByRole('tab', { name: /1 項待完成/, selected: true }).waitFor();

    // 直接網址：關閉時說明未開放，可返回；開啟時是交件頁
    await show('student', enrolled(false), passed, direct);
    await page.getByText('老師目前沒有開放作業上傳').waitFor();
    const size = await page.getByText('老師目前沒有開放作業上傳').evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    assert.ok(size >= 18, `字級 ${size}`);
    assert.ok((await page.getByRole('button', { name: '返回單元' }).boundingBox())!.height >= 44);
    await check('03-direct-url-off-390');
    await page.getByRole('button', { name: '返回單元' }).click();
    await page.getByRole('tab', { name: /練習/, selected: true }).waitFor();
    await show('student', enrolled(true), passed, direct);
    await page.getByRole('heading', { name: '手繪圖hw1' }).waitFor();
    assert.equal(await page.getByText('老師目前沒有開放作業上傳').count(), 0);

    // 教師的學生視角預覽
    await show('preview', enrolled(false));
    await page.getByText('必做單元完成 0 / 2').waitFor();
    assert.equal(await page.getByRole('heading', { name: '丙' }).count(), 0);
    await show('preview', enrolled(false), 'hw1');
    await page.getByText('老師目前沒有開放作業上傳').waitFor();

    // 後台：開關關閉時提示，但仍可建立；保存後新舊作業都在
    const hint = page.getByText('作業上傳功能還沒開，學生看不到也不能交；請先到課程設定開啟');
    await show('editor', { ...modern(), features: { assignments: false } });
    await page.getByRole('button', { name: '新增活動' }).first().click();
    const dialog = page.getByRole('dialog', { name: '新增活動' });
    assert.equal(await dialog.locator('.notice').count(), 0);
    await dialog.getByRole('radio', { name: /課後/ }).click();
    await dialog.getByLabel('類型互動教材').selectOption('assignment');
    await dialog.locator('.notice').waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, '04-new-activity-hint-390.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '建立' }).click();
    await page.locator('details.activityeditor[open]').getByText('作業上傳功能還沒開').waitFor();
    if (shots) { await page.locator('details.activityeditor[open]').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shots, '05-edit-activity-hint-390.png'), animations: 'disabled' }); }
    await page.getByRole('button', { name: '保存草稿' }).click();
    await page.waitForFunction(() => (window as any).saved.length === 1);
    const draft = await page.evaluate(() => (window as any).saved[0]) as Course;
    const kept = Object.values(draft.chapters!).flatMap((c) => c.activities).filter((a) => a.type === 'assignment');
    assert.equal(kept.length, 4);
    for (const id of ['hw1', 'hw2', 'hw3']) assert.ok(kept.some((a) => a.id === id));
    await show('editor', { ...modern(), features: { assignments: true } });
    await page.getByRole('button', { name: '新增活動' }).first().click();
    await dialog.getByLabel('類型互動教材').selectOption('assignment');
    assert.equal(await hint.count(), 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
