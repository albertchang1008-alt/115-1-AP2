import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

function assets() {
  const files = buildSync({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import ZuvioExams from './src/ZuvioExams';
        import { QuizStudentCard } from './src/PlatformQuizStudent';
        import { sampleZuvioApi } from './src/zuvioApi';
        import { SAMPLE_POOL } from './shared/zuvioSamplePool';
        import './src/style.css';
        import './src/zuvio-exams.css';
        import './src/platform-quiz.css';
        const api = sampleZuvioApi(SAMPLE_POOL);
        const real = api.createImportedExam;
        window.created = [];
        api.createImportedExam = async (input) => {
          window.created.push(input);
          if (window.failOnce) { window.failOnce = false; throw new Error('合成網路錯誤'); }
          return real(input);
        };
        const notes = window.notes = [];
        const directory = { snapshot: () => [{ classId: '甲班', name: '甲班', test: false }], refresh: async () => ({ classes: [{ classId: '甲班', name: '甲班', test: false }] }) };
        const screen = location.hash === '#student'
          ? <QuizStudentCard screen="answering" view={{ sittingId: 's', title: '匯入卷', label: '第1次', state: 'open', round: 0, serverAt: Date.now(), deadline: Date.now() + 600000, count: 1, canStart: true,
              questions: [{ id: 'q', text: '【前文】' + '合成前文內容，說明一段情境。'.repeat(6) + '\\n\\n合成題：這句話是否正確？', options: [{ id: 'a', text: '對' }, { id: 'b', text: '錯' }] }] }} answers={{}} seconds={600} />
          : <div className="zuvio-host" style={{ padding: 12 }}><ZuvioExams api={api} notify={(m) => notes.push(m)} moodEnabled={false} platform={{ api: { preview: false, call: async () => ({}) }, courseId: 'C', directory }} /></div>;
        createRoot(document.getElementById('root')).render(screen);
      `,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, outfile: 'app.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  }).outputFiles;
  return { js: files.find((f) => f.path.endsWith('.js'))!.text, css: files.find((f) => f.path.endsWith('.css'))!.text };
}
const HEADER = '題號,前文,題目,選項A,選項B,選項C,選項D,正確答案,解析\r\n';
const GOOD = HEADER + '1,一段合成前文,合成是非題一,,,,,對,合成解析\r\n2,同上,合成是非題二,對,錯,,,B,\r\n3,,合成單選題,甲,乙,丙,丁,C,\r\n4,,合成單選題二,+30 mV,-70 mV,,,A,\r\n';
const file = (name: string, body: string | Buffer) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(body as string) });

test('匯入 CSV 題目：範本下載、錯誤訊息、預覽、建立、重送沿用識別碼、手機不溢出', async () => {
  const { js, css } = assets();
  const server = http.createServer((req, res) => {
    const p = new URL(req.url!, 'http://127.0.0.1').pathname;
    const [type, body] = p === '/app.js' ? ['application/javascript', js] : p === '/app.css' ? ['text/css', css]
      : ['text/html', '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><main id="root"></main><script src="/app.js"></script></html>'];
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/`;
  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  const shot = async (page: import('playwright').Page, name: string) => {
    const dir = process.env.PQ_EVIDENCE_DIR;
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, name + '.png'), fullPage: true, animations: 'disabled' });
  };
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { (window as any).downloadName = this.download; click.call(this); };
    });
    await page.goto(base);
    await page.getByRole('tab', { name: '出題', exact: true }).click();
    await page.getByRole('button', { name: '匯入 CSV 題目' }).click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '下載 CSV 範本' }).click()]);
    // 不檢查 suggestedFilename：測試機語系不是 UTF-8 時，Chromium 會把中文檔名換成 download。
    assert.equal(await page.evaluate(() => (window as any).downloadName), '考卷匯入範本.csv');
    const template = fs.readFileSync((await dl.path())!, 'utf8');
    assert.ok(template.startsWith('\uFEFF題號,前文,題目'));

    const upload = page.locator('input[type=file]');
    await upload.setInputFiles(file('bad.csv', HEADER + '1,,合成題,甲,乙,,,D,\r\n'));
    await page.getByText('第 2 列：正確答案是 D，但這題只有 2 個選項').waitFor();
    assert.equal(await page.getByRole('button', { name: '建立考卷' }).count(), 0);
    await shot(page, 'import-error-1280');

    await upload.setInputFiles(file('合成小考.csv', GOOD));
    await page.getByText('讀到 4 題，格式都正確。').waitFor();
    assert.equal(await page.getByLabel('考卷名稱').inputValue(), '合成小考', '換檔案時名稱跟著換');
    assert.equal(await page.getByLabel('每題配分（整數）').inputValue(), '25');
    assert.equal(await page.getByLabel('每位學生題目順序不同').isChecked(), false, '有前文時預設照順序');
    assert.equal(await page.locator('.z-qs > li').count(), 4);
    assert.equal(await page.locator('.z-ans').count(), 4);
    assert.equal(await page.getByRole('button', { name: '建立考卷' }).isDisabled(), true, '沒選班級不能建立');
    await page.getByLabel('甲班').check();
    await shot(page, 'import-ready-1280');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
    await shot(page, 'import-ready-390');
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.evaluate(() => { (window as any).failOnce = true; });
    await page.getByRole('button', { name: '建立考卷' }).click();
    await page.waitForFunction(() => (window as any).notes.includes('合成網路錯誤'));
    await page.getByRole('button', { name: '建立考卷' }).click();
    await page.getByRole('heading', { name: '合成小考' }).waitFor();
    const created = await page.evaluate(() => (window as any).created);
    assert.equal(created.length, 2);
    assert.equal(created[0].examId, created[1].examId, '重送沿用同一個識別碼');
    assert.deepEqual(created[1].classIds, ['甲班']);
    assert.equal(created[1].keepQuestionOrder, true);
    assert.equal(created[1].questions[1].passage, '一段合成前文');
    await shot(page, 'import-exam-1280');

    // 學生畫面：前文與題目分段，390 預設與特大不溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '#student');
    await page.reload();
    const q = page.locator('.pq-question');
    assert.equal(await q.evaluate((e) => getComputedStyle(e).whiteSpaceCollapse || getComputedStyle(e).whiteSpace), 'preserve-breaks');
    for (const [name, scale] of [['default', '1'], ['xlarge', '1.3']]) {
      await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
      assert.ok(await q.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) >= 18);
      await shot(page, 'student-passage-390-' + name);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
