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
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }), report = [];
  try {
    const open = async (assignment, width = 390) => {
      const ctx = h.memoryDb(), bucket = h.memoryBucket(), { course } = h.seed(ctx, assignment);
      const api = f.assignmentHandlersFor(() => bucket);
      const page = await browser.newPage({ viewport: { width, height: 844 } }), errors = [], uploads = [], signed = [], hooks = {};
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('https://assignment.test/**', async (route) => {
        const url = new URL(route.request().url()), body = route.request().postData();
        if (url.pathname === '/upload') { const { path: p, contentType, size } = JSON.parse(body); uploads.push(p);
          if (bucket.files.has(p)) return route.fulfill({ status: 403, body: '{}' }); // 與 storage.rules 相同：不能覆寫
          bucket.put(p, contentType, size); return route.fulfill({ body: '{}' }); }
        if (url.pathname.startsWith('/api/')) {
          const { data, role } = JSON.parse(body), name = url.pathname.slice(5);
          if (hooks[name]) { const reply = await hooks[name](data, () => api[name].run({ auth: h.auth(role), data })); if (reply) return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: reply }) }); }
          try { return route.fulfill({ contentType: 'application/json', body: JSON.stringify(await api[url.pathname.slice(5)].run({ auth: h.auth(role), data })) }); }
          catch (e) { return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: e.message }) }); }
        }
        await route.fulfill({ contentType: 'text/html', body: '<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' });
      });
      // 簽章網址替身刻意不給 CORS 標頭（與正式 bucket 相同）：照片能顯示、但不能用 fetch 讀。
      await page.route('https://signed.test/**', async (route) => {
        const request = route.request(), p = decodeURIComponent(new URL(request.url()).pathname.slice(1)), file = bucket.files.get(p);
        signed.push({ path: p, type: request.resourceType() });
        if (!file?.content || hooks.signed?.(p)) return route.fulfill({ status: 403, body: 'expired' });
        await route.fulfill({ contentType: file.contentType, body: file.content });
      });
      await page.goto('https://assignment.test/');
      await page.addStyleTag({ content: css });
      await page.addScriptTag({ content: bundle });
      return { page, ctx, bucket, course, errors, uploads, signed, hooks, close: async () => { await page.close(); ctx.restore(); } };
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
    const shot = async (page, name, fullPage = true) => { if (shotsDir) await page.screenshot({ path: path.join(shotsDir, name + '.png'), fullPage }); };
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
    // 4. 交一次就不能改：先提示、再確認；送出失敗後重試不重傳；回應遺失時以伺服器紀錄為準。
    s = await open({ allowResubmit: false });
    await submitFlow(s, '作業第1頁.png');
    assert.match(await s.page.locator('.assignment-warn').innerText(), /只能交一次/);
    let calls = 0;
    s.hooks.submitAssignment = async (_data, run) => {
      calls++;
      if (calls === 1) return '網路中斷';
      if (calls === 2) { await run(); return '回應遺失'; }
    };
    await s.page.getByRole('button', { name: '送出作業' }).click();
    assert.equal(calls, 0, '第一次按送出只顯示確認');
    await audit(s.page, '學生端交一次確認 390');
    await s.page.getByRole('button', { name: '先不送出，再檢查' }).click();
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.getByRole('button', { name: '確定送出，不再更改' }).click();
    await s.page.getByText(/送出失敗：網路中斷/).waitFor();
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.getByRole('button', { name: '確定送出，不再更改' }).click();
    await s.page.locator('.assignment-status.done').waitFor();
    assert.equal(s.uploads.length, 2, '重試不重傳已上傳的檔案');
    assert.equal(await s.page.locator('[role=alert]').count(), 0);
    assert.equal(await s.page.getByRole('button', { name: /重新繳交/ }).count(), 0);
    assert.match(await s.page.locator('main').innerText(), /已送出的檔案不能更換/);
    report.push('交一次就不能改：提示、確認、失敗重試與回應遺失 PASS');
    assert.deepEqual(s.errors, []);
    await s.close();
    // 4b. 交一次：第一次其實已送出兩個檔案，但回應與查詢都失敗；學生刪掉一個再送，必須提示不能再改。
    s = await open({ allowResubmit: false });
    await submitFlow(s, '作業第1頁.png');
    let submits = 0;
    s.hooks.submitAssignment = async (_data, run) => { if (++submits === 1) { await run(); return '回應遺失'; } };
    s.hooks.getMyAssignment = async () => (submits === 1 ? '網路中斷' : undefined);
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.getByRole('button', { name: '確定送出，不再更改' }).click();
    await s.page.getByText(/送出失敗：回應遺失/).waitFor();
    await s.page.getByRole('button', { name: '刪除' }).first().click();
    await s.page.getByRole('button', { name: '送出作業' }).click();
    await s.page.getByRole('button', { name: '確定送出，不再更改' }).click();
    await s.page.locator('.assignment-status.done').waitFor();
    assert.equal(submits, 2);
    assert.match(await s.page.locator('[role=alert]').innerText(), /先前已經送出，不能再改/);
    assert.match(await s.page.locator('.assignment-status').innerText(), /2 個檔案/);
    await audit(s.page, '學生端交一次送出部分檔案 390');
    assert.deepEqual(s.errors, []);
    await s.close();
    // 5. 教師收件：名單總覽、作品牆（編號模式）、放大檢視、ZIP。全部是假姓名與示意圖形。
    for (const width of [390, 1280]) {
      s = await open({}, width);
      const { page } = s, names = [];
      const art = await page.evaluate(() => Array.from({ length: 12 }, (_, i) => {
        const c = document.createElement('canvas'); c.width = 800; c.height = 600;
        const g = c.getContext('2d'); g.fillStyle = '#f4efe6'; g.fillRect(0, 0, 800, 600);
        g.lineWidth = 14; g.strokeStyle = `hsl(${i * 30} 55% 40%)`; g.beginPath(); g.ellipse(400, 300, 120 + i * 14, 210 - i * 9, i / 4, 0, 7); g.stroke();
        return c.toDataURL('image/jpeg', 0.8).split(',')[1];
      }));
      s.ctx.data.delete(`enrollments/${h.courseId}__student@example.edu`); s.ctx.data.delete(`enrollments/${h.courseId}__missing@example.edu`);
      for (let i = 1; i <= 16; i++) {
        const studentId = 'T' + String(i).padStart(3, '0'), name = '測試' + '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳'[i - 1], uid = 'fake-uid-' + i;
        names.push(name);
        s.ctx.data.set(`enrollments/${h.courseId}__fake${i}@example.edu`, { courseId: h.courseId, email: `fake${i}@example.edu`, studentId, name, classId: '護二甲', enabled: true });
        if (i > 12) continue;
        const files = Array.from({ length: i === 2 ? 2 : 1 }, (_, n) => {
          const fileId = `${(i * 7) % 13 + 10}-file-${i}-${n}`, pdf = i === 5, content = pdf ? Buffer.from('%PDF-1.4 demo') : Buffer.from(art[i - 1], 'base64');
          const file = { fileId, contentType: pdf ? 'application/pdf' : 'image/jpeg', size: content.length };
          s.bucket.put(h.path(uid, fileId), file.contentType, file.size, content);
          return file;
        });
        const at = Date.now() - i * 60e3;
        s.ctx.data.set(`courses/${h.courseId}/assignmentSubmissions/${h.key}/responses/${uid}`, { uid, classCode: '護二甲', studentId, name, files, fileIds: files.map((x) => x.fileId), submittedAt: at, firstSubmittedAt: at, submitHistory: [at], late: i > 10, retainUntil: at });
      }
      const noOverflow = async (what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${what} ${width} 溢出`);
      await page.evaluate((c) => window.assignmentTest.teacher(c), s.course);
      await page.getByRole('button', { name: '讀取收件狀況' }).click();
      await page.locator('.assignment-roster li').first().waitFor();
      for (const text of ['全班 16', '已交 10', '遲交 2', '未交 4']) assert.equal(await page.getByRole('button', { name: text, exact: true }).count(), 1, text);
      assert.equal(await page.locator('.assignment-roster li').count(), 16);
      assert.match(await page.locator('.assignment-name.missing').first().innerText(), /✕\s*測試寅\s*未交/);
      assert.match(await page.locator('.assignment-name.late').first().innerText(), /△\s*測試子\s*遲交/);
      assert.equal(await page.locator('tbody tr').count(), 16);
      await noOverflow('名單總覽');
      if (width === 1280) await shot(page, '06-teacher-roster-1280');
      await page.locator('.assignment-roster').getByRole('button', { name: /測試辛/ }).click();
      assert.equal(await page.evaluate(() => document.activeElement.closest('tr')?.innerText.includes('測試辛')), true, '點姓名跳到該生檔案');
      // ZIP：一個檔案讀不到時要列出，其餘照常下載。
      const gone = [...s.bucket.files.keys()].find((k) => k.includes('/fake-uid-3/')), kept = s.bucket.files.get(gone);
      s.bucket.files.delete(gone);
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: /下載全部檔案（13 個/ }).click();
      const zip = await fs.readFile(await (await downloading).path());
      await page.getByText(/1 個沒有下載成功/).waitFor();
      assert.match(await page.locator('div.error').innerText(), /T003_測試丙_1\.jpg/);
      assert(zip.includes(Buffer.from('T002_測試乙_2.jpg')) && zip.includes(Buffer.from('T005_測試戊_1.pdf')) && zip.includes(Buffer.from('_未下載成功清單.txt')));
      assert.equal(zip.toString('utf8').split('T003_測試丙_1.jpg').length, 2, '讀不到的檔案只出現在清單，不產生空檔');
      s.bucket.files.set(gone, kept);
      // 收合名單
      await page.locator('.assignment-roster summary').click();
      assert.equal(await page.locator('.assignment-roster li').first().isVisible(), false);
      // 作品牆：預設不顯示姓名；整個收件區的文字與屬性都查。
      let expired = true;
      s.hooks.signed = (p) => p.includes('/fake-uid-1/') && expired && !(expired = false);
      await page.getByRole('button', { name: /^作品牆/ }).click();
      await page.locator('.assignment-wall li').first().waitFor();
      assert.equal(await page.locator('.assignment-wall li').count(), 13);
      const lazy = s.signed.length;
      if (width === 390) assert(lazy < 12, '縮圖延後載入：' + lazy);
      for (const li of await page.locator('.assignment-wall li').all()) await li.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => { const x = [...document.querySelectorAll('.assignment-wall img')]; return x.length === 12 && x.every((i) => i.complete && i.naturalWidth); });
      assert.equal(expired, false, '過期網址已自動換新');
      const leaks = async () => { const html = await page.locator('.assignment-results').innerHTML(); return [...names, ...names.map((_, i) => 'T' + String(i + 1).padStart(3, '0'))].filter((x) => html.includes(x)); };
      assert.deepEqual(await leaks(), [], '作品牆預設不得出現姓名或學號');
      await noOverflow('作品牆');
      await page.evaluate(() => scrollTo(0, 0));
      if (width === 1280) await shot(page, '07-teacher-wall-1280');
      await page.locator('.assignment-thumb').first().click();
      await page.locator('.assignment-viewer img').waitFor();
      await page.waitForFunction(() => document.querySelector('.assignment-viewer img')?.naturalWidth);
      assert.match(await page.locator('.assignment-viewer [role=status]').innerText(), /^作品 1(-1)?（1／13）$/);
      assert.equal(await page.getByRole('button', { name: '上一件' }).isDisabled(), true);
      if (width === 1280) await shot(page, '08-teacher-viewer-1280', false);
      assert.deepEqual(await page.evaluate(() => { const b = document.querySelector('.assignment-viewer').getBoundingClientRect(); return [b.width >= innerWidth - 1, b.height >= innerHeight - 1]; }), [true, true], '放大檢視蓋住整個視窗');
      await page.getByRole('button', { name: '下一件' }).click();
      await page.keyboard.press('ArrowRight');
      assert.match(await page.locator('.assignment-viewer [role=status]').innerText(), /（3／13）/);
      await page.keyboard.press('ArrowLeft');
      assert.match(await page.locator('.assignment-viewer [role=status]').innerText(), /（2／13）/);
      assert.deepEqual(await leaks(), [], '放大檢視預設不得出現姓名或學號');
      await page.keyboard.press('Escape');
      await page.locator('.assignment-viewer').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: /^PDF|放大作品/ }).filter({ hasText: 'PDF' }).click();
      await page.getByRole('button', { name: /開啟 PDF/ }).waitFor();
      await page.getByRole('button', { name: '關閉' }).click();
      await page.getByLabel(/顯示姓名/).check();
      assert.equal((await leaks()).filter((x) => x.startsWith('測試')).length, 12, '打開後才顯示已交者姓名');
      await page.getByRole('button', { name: '名單與明細' }).click();
      await page.getByRole('button', { name: /^作品牆/ }).click();
      assert.equal(await page.getByLabel(/顯示姓名/).isChecked(), false, '重新進入作品牆時恢復不顯示姓名');
      assert.deepEqual([...new Set(s.signed.map((x) => x.type))], ['image'], '簽章網址只用於顯示圖片，不用 fetch');
      assert.deepEqual(s.errors, []);
      report.push(`教師名單總覽、ZIP、作品牆、放大檢視 ${width} PASS`);
      await s.close();
    }
  } finally { await browser.close(); }
  return report;
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log((await verifyAssignment(process.env.ASSIGNMENT_SHOTS_DIR || '')).join('\n'));
