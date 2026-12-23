// 自動開放畫面驗證＋截圖：教師排定 → 學生倒數 → 時間到自動出現「開始作答」（不重新整理、手機時鐘不準也正確）。
// 執行：QUIZ_SHOTS=<截圖資料夾> npm run quiz:auto-open:browser
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { taipeiInputValue } from '../functions/lib/shared/platformQuiz.js';
import { call, close, course, db, quizRef, seed, sitting, student, teacher } from './lib/quiz-auto-open-env.mjs';

const out = path.resolve(process.env.QUIZ_SHOTS || 'quiz-auto-open-shots');
fs.mkdirSync(out, { recursive: true });
const classId = 'demo';
const files = buildSync({ entryPoints: ['tests/fixtures/quiz-auto-open-browser.tsx'], bundle: true, write: false, outfile: 'ui.js',
  format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' } }).outputFiles;
const users = { teacher, s0: student(classId, 0), s1: student(classId, 1), s2: student(classId, 2) };
const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const send = (code, body, type = 'application/json') => res.writeHead(code, { 'Content-Type': type + '; charset=utf-8' }).end(body);
  if (pathname === '/') return send(200, '<!doctype html><html lang="zh-Hant"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/ui.css"><style>.pq-fixture-shell{width:min(100% - 32px,1200px);margin:16px auto}</style><div id="root"></div><script src="/ui.js"></script></html>', 'text/html');
  const file = files.find((f) => path.basename(f.path) === pathname.slice(1));
  if (file) return send(200, Buffer.from(file.contents), pathname.endsWith('css') ? 'text/css' : 'text/javascript');
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.method !== 'POST') return send(404, '{}');
  const body = JSON.parse(raw);
  try {
    if (pathname === '/call') return send(200, JSON.stringify(await call(body.name, users[body.as], body.data)));
    const ref = pathname === '/signal' ? db.doc('quizSignals/' + course + '_' + body.classId) : quizRef(body.id).collection('monitor').doc('summary');
    return send(200, JSON.stringify((await ref.get()).data() ?? null));
  } catch (error) { return send(400, JSON.stringify({ error: error.message })); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const problems = [];
try {
  await seed([classId], () => 4);
  const s = await sitting(classId, '第一場', 900);
  const open = async (as, width, skew = 0, extra = '') => {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, deviceScaleFactor: 2, timezoneId: skew ? 'America/New_York' : 'Asia/Taipei' });
    // 模擬裝置時鐘快／慢
    if (skew) await context.addInitScript((ms) => { const real = Date.now.bind(Date); Date.now = () => real() + ms; }, skew);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/?as=${as}&course=${course}&class=${classId}&sitting=${s.id}${extra}`);
    return page;
  };
  const shot = async (page, name) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' 橫向溢出');
    await page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled', fullPage: true });
  };
  // 教師：輸入時間並排定。輸入單位是分鐘，取兩分鐘後的整分。
  const t = await open('teacher', 1280);
  t.on('dialog', (d) => d.accept());
  await t.getByLabel('開放時間（台灣時間）').fill(taipeiInputValue(Date.now() + 120_000));
  await shot(t, 'teacher-1280-1-schedule');
  await t.getByRole('button', { name: '公告並排定開放' }).click();
  await t.getByText('時間一到自動開放，不必開著這個網頁').waitFor();
  await shot(t, 'teacher-1280-2-scheduled');
  // 改到約 12–15 秒後（介面以分鐘為單位，測試直接走同一支 API）
  const opensAt = Date.now() + 14_000;
  const quiz = (await quizRef(s.id).get()).data();
  await call('quizControl', teacher, { sittingId: s.id, action: 'schedule', ctl: quiz.ctl, round: 0, opensAt });
  await t.reload();
  const pages = [await open('s0', 390), await open('s1', 390, 10 * 60_000), await open('s2', 390, -10 * 60_000)];
  for (const page of pages) {
    await page.locator('.pq-countdown').waitFor();
    assert.equal(await page.getByRole('button', { name: '開始作答' }).count(), 0);
  }
  const shown = await Promise.all(pages.map((p) => p.locator('.pq-countdown strong').textContent()));
  const secs = shown.map((x) => Number(x.split(':')[0]) * 60 + Number(x.split(':')[1]));
  assert.ok(Math.max(...secs) - Math.min(...secs) <= 1, '時鐘快慢十分鐘，倒數仍須一致：' + shown);
  await shot(pages[0], 'student-390-1-countdown');
  const list = await open('list', 1280, 0, '&at=' + opensAt);
  await list.getByText('自動開放').waitFor();
  await shot(list, 'teacher-1280-4-class-list');
  const appeared = await Promise.all(pages.map(async (page) => {
    await page.getByRole('button', { name: '開始作答' }).waitFor({ timeout: 25_000 });
    return Date.now() - opensAt;
  }));
  console.log('開始作答出現於預定時間後 ms', appeared, '倒數', shown);
  assert.ok(appeared.every((ms) => ms >= 0 && ms < 4000));
  await shot(pages[0], 'student-390-2-open');
  await pages[0].getByRole('button', { name: '開始作答' }).click();
  await pages[0].getByText('第 1 題').waitFor().catch(() => {});
  const started = await call('quizGet', users.s0, { sittingId: s.id });
  assert.equal(started.session.state, 'active');
  assert.equal(started.deadline, opensAt + 900_000);
  await shot(pages[0], 'student-390-3-answering');
  await t.getByRole('button', { name: '結束測驗' }).waitFor({ timeout: 10_000 });
  await shot(t, 'teacher-1280-3-auto-opened');
  assert.deepEqual(problems, []);
  console.log('PASS browser: schedule, countdown with skewed clocks, automatic start button, teacher monitor; shots in', out);
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await close();
}
