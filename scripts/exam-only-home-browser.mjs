// 只考試的班級＋匯入考卷＋自動開放：學生從首頁看到倒數、進入、交卷、看成績（390 寬，合成資料，只在本機模擬器）。
// 執行：npm run quiz:exam-only-home:browser（QUIZ_SHOTS=<資料夾> 另存截圖）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { call, close, course, cRef, db, enroll, handlers, quizRef, seed, student, teacher } from './lib/quiz-auto-open-env.mjs';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { forClass, isExamOnlyClass } = require('./lib/shared/model.js');
const { parseExamRows, TEMPLATE_HEADERS } = require('./lib/shared/examImport.js');
const out = process.env.QUIZ_SHOTS && path.resolve(process.env.QUIZ_SHOTS);
if (out) fs.mkdirSync(out, { recursive: true });
const classId = 'only';
const users = { early: student(classId, 0), late: student(classId, 1) };
const files = buildSync({ entryPoints: ['tests/fixtures/exam-only-home-browser.tsx'], bundle: true, write: false, outfile: 'ui.js',
  format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' } }).outputFiles;

// 與 index.ts 的學生課程清單相同：發布內容依班級過濾，再附上功能開關與班級
async function studentCourse(user) {
  const c = (await cRef.get()).data();
  const row = (await db.doc('enrollments/' + course + '__' + user.email).get()).data();
  return { ...forClass(c.published, row.classId), features: c.features, id: course, enrollmentClassId: row.classId, studentName: row.name };
}
const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' }).end(body);
  if (pathname === '/') return send(200, '<!doctype html><html lang="zh-Hant"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/ui.css"><div id="root"></div><script src="/ui.js"></script></html>', 'text/html');
  const file = files.find((f) => path.basename(f.path) === pathname.slice(1));
  if (file) return send(200, Buffer.from(file.contents), pathname.endsWith('css') ? 'text/css' : 'text/javascript');
  if (req.method !== 'POST') return send(404, '{}');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  try {
    if (pathname === '/course') return send(200, JSON.stringify(await studentCourse(users[body.as])));
    if (pathname === '/call') return send(200, JSON.stringify(await call(body.name, users[body.as], body.data)));
    return send(200, JSON.stringify((await db.doc('quizSignals/' + course + '_' + body.classId).get()).data() ?? null));
  } catch (error) { return send(400, JSON.stringify({ error: error.message })); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const problems = [];
const opened = [];
try {
  await seed([classId], () => 1);
  const { published } = (await cRef.get()).data();
  await cRef.update({ published: { ...published, id: course, title: '合成課程', term: '115-1', description: '', classUnits: { [classId]: [] },
    units: [{ ...published.units[0], group: '合成章', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [] }] } });
  assert.ok(isExamOnlyClass((await cRef.get()).data().published, classId));
  assert.equal((await studentCourse(users.early)).units.length, 0);

  const texts = Array.from({ length: 3 }, (_, i) => '合成匯入題 ' + (i + 1));
  const { questions, errors } = parseExamRows([TEMPLATE_HEADERS, ...texts.map((t, i) => [String(i + 1), '', t, '甲', '乙', '丙', '丁', 'A', '合成解析'])]);
  assert.deepEqual(errors, []);
  const examId = randomUUID();
  await call('zuvioCreateExam', teacher, { examId, title: '合成匯入卷', score: 10, classIds: [classId], answerMode: 'platform', questions, keepQuestionOrder: true, keepOptionOrder: true });
  const s = await call('zuvioCreateSitting', teacher, { examId, label: '第1次', date: '2026-12-29', classIds: [classId], durationSeconds: 3600 });

  const open = async (as) => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: 'Asia/Taipei' })).newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', (e) => problems.push(e.message));
    opened.push(page);
    await page.goto(`http://127.0.0.1:${server.address().port}/?as=${as}`);
    return page;
  };
  const shot = async (page, name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' 橫向溢出');
    if (out) await page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' });
  };
  // 學生先開著首頁；老師公告並排定後，倒數自己出現
  const page = await open('early');
  await page.getByRole('heading', { name: '這個班級只有考試，沒有教材' }).waitFor();
  assert.equal(await page.locator('.pq-student').count(), 0);
  const opensAt = Date.now() + 8000;
  await call('quizControl', teacher, { sittingId: s.id, action: 'announce', ctl: 0, round: 0, opensAt });
  await page.locator('.pq-countdown').waitFor();
  await enroll(classId, 1); // 公告後才加入名冊
  assert.equal(await page.getByRole('button', { name: '開始作答' }).count(), 0);
  assert.ok(!(await page.content()).includes('合成匯入題'));
  await shot(page, 'exam-only-390-1-countdown');
  // 時間到，沒有老師操作
  await page.getByRole('button', { name: '開始作答' }).waitFor();
  assert.ok(Date.now() >= opensAt && Date.now() - opensAt < 4000);
  await shot(page, 'exam-only-390-2-open');
  const late = await open('late');
  for (const p of [page, late]) await p.getByRole('button', { name: '開始作答' }).click();
  for (const p of [page, late]) for (const [i, text] of texts.entries()) {
    await p.getByRole('heading', { name: text, exact: true }).waitFor();
    assert.deepEqual((await p.locator('.pq-options button').allTextContents()).map((x) => x.slice(1)), ['甲', '乙', '丙', '丁']);
    await p.locator('.pq-options button').nth(p === late && i === 0 ? 1 : 0).click();
    if (i < 2) await p.getByRole('button', { name: '下一題' }).click();
  }
  await shot(page, 'exam-only-390-3-answering');
  for (const p of [page, late]) {
    await p.getByRole('button', { name: '交卷', exact: true }).click();
    await p.getByRole('button', { name: '確認交卷' }).click();
    await p.locator('[data-quiz-screen=mood] .pq-options button').first().click();
    await p.getByRole('button', { name: '送出', exact: true }).click();
    await p.getByRole('button', { name: '繼續' }).click();
    await p.getByRole('heading', { name: '已交卷' }).waitFor();
    await p.getByRole('button', { name: '回到課程' }).click();
  }
  // 60 分鐘到，排程收卷批改；學生回首頁看成績
  const real = Date.now;
  Date.now = () => real() + 3_610_000;
  await handlers.quizExpireDue.run({});
  assert.equal((await quizRef(s.id).get()).data().state, 'released');
  for (const [p, score] of [[page, '30／30 分'], [late, '20／30 分']]) {
    await p.getByRole('button', { name: '查看成績' }).waitFor();
    if (p === page) await shot(p, 'exam-only-390-4-home-released');
    await p.getByRole('button', { name: '查看成績' }).click();
    assert.equal(await p.locator('.pq-score').textContent(), score);
  }
  await shot(page, 'exam-only-390-5-result');
  Date.now = real;
  assert.deepEqual(problems, []);
  console.log('PASS exam-only home: live countdown, automatic start, late roster student, file order, submit, mood, result');
} catch (error) {
  for (const p of opened) console.log('畫面', p.url(), (await p.locator('body').innerText()).slice(0, 600));
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await close();
}
