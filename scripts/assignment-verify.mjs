// 作業上傳畫面驗證：React 元件＋實際 callable（記憶體 Firestore／Storage），390 寬預設與特大字級。
// 截圖：ASSIGNMENT_SHOTS_DIR=<repo 外證據資料夾> node scripts/assignment-verify.mjs
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
export async function verifyAssignment(shotsDir = '') {
  process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-course-platform' });
  const f = require('../functions/lib/functions/src/index.js');
  const h = require('../functions/tests/helpers/assignment-memory.cjs');
  const bundle = buildSync({
    entryPoints: ['tests/fixtures/assignment.tsx'], bundle: true, write: false, format: 'iife', platform: 'browser',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const css = await fs.readFile('src/style.css', 'utf8');
  if (shotsDir) await fs.mkdir(shotsDir, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' }), report = [];
  try {
    const open = async (assignment, width = 390) => {
      const ctx = h.memoryDb(), bucket = h.memoryBucket(), { course } = h.seed(ctx, assignment);
      const api = f.assignmentHandlersFor(() => bucket);
      const page = await browser.newPage({ viewport: { width, height: 844 } }), errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('https://assignment.test/**', async (route) => {
        const url = new URL(route.request().url()), body = route.request().postData();
        if (url.pathname === '/upload') { const { path: p, contentType, size } = JSON.parse(body); bucket.put(p, contentType, size); return route.fulfill({ body: '{}' }); }
        if (url.pathname.startsWith('/api/')) {
          const { data, role } = JSON.parse(body);
          try { return route.fulfill({ contentType: 'application/json', body: JSON.stringify(await api[url.pathname.slice(5)].run({ auth: h.auth(role), data })) }); }
          catch (e) { return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: e.message }) }); }
        }
        await route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
      });
      await page.goto('https://assignment.test/');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: bundle });
      return { page, ctx, course, errors, close: async () => { await page.close(); ctx.restore(); } };
    };
    // 示意照片：純圖形，不含任何學生資料。
    const photo = async (page) => Buffer.from((await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 2400; c.height = 1800;
      const g = c.getContext('2d'); g.fillStyle = '#f4efe6'; g.fillRect(0, 0, 2400, 1800);
      g.strokeStyle = '#b3402f'; g.lineWidth = 30; g.beginPath(); g.ellipse(1200, 900, 600, 500, 0, 0, 7); g.stroke();
      return c.toDataURL('image/png');
    })).split(',')[1], 'base64');
    const audit = async (page, name) => {
      const r = await page.evaluate(() => {
        const bad = [];
        for (const el of document.querySelectorAll('.assignment-page *')) {
          const box = el.getBoundingClientRect(), style = getComputedStyle(el);
          if (!box.width || style.visibility === 'hidden' || style.opacity === '0') continue;
          const text = [...el.childNodes].some((x) => x.nodeType === 3 && x.textContent.trim());
          if (text && parseFloat(style.fontSize) < (el.classList.contains('eyebrow') ? 14 : 18)) bad.push(`字級 ${style.fontSize}：${el.textContent.trim().slice(0, 20)}`);
          if ((el.tagName === 'BUTTON' || el.classList.contains('assignment-pick')) && box.height < 44) bad.push(`點擊高 ${box.height}：${el.textContent.trim().slice(0, 20)}`);
        }
        return { bad, overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.deepEqual(r.bad, [], `${name}: readability`);
      assert.equal(r.overflow, false, `${name}: horizontal overflow`);
      report.push(`${name}: 字級／點擊高／水平溢出 PASS`);
    };
    const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: path.join(shotsDir, name + '.png'), fullPage: true }); };
    const submitFlow = async (s, fileName) => {
      await s.page.evaluate((c) => window.assignmentTest.student(c), s.course);
      await s.page.getByRole('button', { name: /送出作業/ }).waitFor();
      const buf = await photo(s.page);
      await s.page.locator('input[type=file][multiple]').setInputFiles([{ name: fileName, mimeType: 'image/png', buffer: buf }, { name: '作業第2頁.png', mimeType: 'image/png', buffer: buf }]);
      await s.page.getByRole('img', { name: '照片 2 預覽' }).waitFor();
    };
    // 1. 未交（已選兩張照片、可刪換）
    let s = await open();
    await submitFlow(s, '作業第1頁.png');
    assert.match(await s.page.locator('.assignment-status').innerText(), /未交/);
    const sizes = await s.page.locator('.assignment-files li span').allInnerTexts();
    assert(sizes.every((t) => /KB|MB/.test(t)) && sizes.every((t) => t.includes('.jpg')), '照片已轉成 JPEG');
    await audit(s.page, '學生端未交 390'); await shot(s.page, '01-student-missing-390');
    await s.page.getByRole('button', { name: '刪除' }).first().click();
    assert.equal(await s.page.locator('.assignment-files li').count(), 1);
    // 2. 已交
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.locator('.assignment-status.done').waitFor();
    assert.match(await s.page.locator('.assignment-status').innerText(), /已交[\s\S]*1 個檔案/);
    await audit(s.page, '學生端已交 390'); await shot(s.page, '02-student-submitted-390');
    // 特大字級（×1.3）
    await s.page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1.3'));
    await audit(s.page, '學生端已交 390 特大'); await shot(s.page, '05-student-submitted-390-xl');
    // 教師總表 390（同一份記憶體資料）
    await s.page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1'));
    await s.page.evaluate((c) => window.assignmentTest.teacher(c), s.course);
    await s.page.getByRole('button', { name: '讀取收件狀況' }).click();
    await s.page.getByRole('button', { name: /已交 1/ }).waitFor();
    assert.equal(await s.page.locator('tbody tr').count(), 2);
    assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, '教師總表 390 溢出');
    await shot(s.page, '04-teacher-table-390');
    report.push('教師收件總表 390：名冊每人一列、無水平溢出 PASS');
    assert.deepEqual(s.errors, []);
    await s.close();
    // 3. 遲交
    const hour = 3600e3;
    s = await open({ dueAt: h.taipei(Date.now() - 2 * hour), closesAt: h.taipei(Date.now() + 2 * hour) });
    await submitFlow(s, '補交.png');
    assert.match(await s.page.locator('.assignment-warn').innerText(), /遲交/);
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.locator('.assignment-status.late').waitFor();
    await audit(s.page, '學生端遲交 390'); await shot(s.page, '03-student-late-390');
    assert.deepEqual(s.errors, []);
    await s.close();
  } finally { await browser.close(); }
  return report;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log((await verifyAssignment(process.env.ASSIGNMENT_SHOTS_DIR || '')).join('\n'));
