import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { carryImages } from '../src/ExamImport';
import { TEMPLATE_HEADERS, parseExamRows } from '../shared/examImport';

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
              questions: [{ id: 'q', text: '【前文】' + '合成情境內容，說明一段故事。'.repeat(6) + '\\n\\n合成題：這句話是否正確？', options: [{ id: 'a', text: '對' }, { id: 'b', text: '錯' }] }] }} answers={{}} seconds={600} />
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
const HEADER = '題號,情境,題目,選項A,選項B,選項C,選項D,正確答案,解析\r\n';
const GOOD = HEADER + '1,一段合成情境，請看下圖,合成是非題一,,,,,對,合成解析\r\n2,同上,合成是非題二,對,錯,,,B,\r\n3,,合成單選題,甲,乙,丙,丁,C,\r\n4,,合成單選題二,+30 mV,-70 mV,,,A,\r\n';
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
    assert.ok(template.startsWith('\uFEFF題號,情境,題目'));

    const upload = page.locator('.z-file input');
    await upload.setInputFiles(file('bad.csv', HEADER + '1,,合成題,甲,乙,,,D,\r\n'));
    await page.getByText('第 2 列：正確答案是 D，但這題只有 2 個選項').waitFor();
    assert.equal(await page.getByRole('button', { name: '建立考卷' }).count(), 0);
    await shot(page, 'import-error-1280');

    await upload.setInputFiles(file('合成小考.csv', GOOD));
    await page.getByText('讀到 4 題，格式都正確。').waitFor();
    assert.equal(await page.getByLabel('考卷名稱').inputValue(), '合成小考', '換檔案時名稱跟著換');
    assert.equal(await page.getByLabel('每題配分（整數）').inputValue(), '25');
    assert.equal(await page.getByLabel('每位學生題目順序不同').isChecked(), true, '預設打亂沒有情境的題目');
    await page.getByText('情境題組固定在原卷的位置，只打亂沒有情境的題目。').waitFor();
    await page.getByLabel('每位學生題目順序不同').uncheck();
    assert.equal(await page.locator('.z-qs > li').count(), 4);
    assert.equal(await page.locator('.z-ans').count(), 4);
    assert.equal(await page.getByRole('button', { name: '建立考卷' }).isDisabled(), true, '沒選班級不能建立');
    await page.getByLabel('甲班').check();
    // 老師視角：情境每組只出現一次，題目在下面
    const scene = page.locator('.z-scene');
    assert.equal(await scene.count(), 1);
    await scene.getByText('第 1–2 題共用情境').waitFor();
    assert.equal(await page.getByText('一段合成情境，請看下圖').count(), 1);
    assert.equal(await scene.locator('.z-qs > li').count(), 2);
    await scene.getByText('情境提到圖，但還沒有加入圖片。').waitFor();
    await scene.locator('input[type=file]').setInputFiles({ name: '壞圖.png', mimeType: 'image/png', buffer: Buffer.from('x') });
    await page.waitForFunction(() => (window as any).notes.some((n: string) => n.includes('無法讀取')));
    // 3000×1500、帶透明的 PNG：縮到長邊 1600，透明處變白，轉成 JPEG
    const png = Buffer.from((await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 3000; c.height = 1500;
      const x = c.getContext('2d')!; x.fillStyle = '#c00'; x.fillRect(1500, 0, 1500, 1500);
      return c.toDataURL('image/png').split(',')[1];
    })), 'base64');
    await scene.locator('input[type=file]').setInputFiles({ name: '合成圖.png', mimeType: 'image/png', buffer: png });
    const img = page.getByAltText('情境附圖');
    await img.waitFor();
    assert.deepEqual(await img.evaluate(async (e: HTMLImageElement) => {
      await e.decode();
      const c = document.createElement('canvas'); c.width = 1600; c.height = 800;
      const x = c.getContext('2d')!; x.drawImage(e, 0, 0);
      return [e.src.slice(0, 27), e.naturalWidth, e.naturalHeight, x.getImageData(100, 100, 1, 1).data[1] > 250];
    }), ['data:image/jpeg;base64,/9j/', 1600, 800, true]);
    await scene.getByRole('button', { name: '移除圖片' }).click();
    assert.equal(await img.count(), 0);
    await scene.locator('input[type=file]').setInputFiles({ name: '合成圖.png', mimeType: 'image/png', buffer: png });
    await img.waitFor();
    // 改好檔案重新上傳，情境沒變的圖片留著
    await upload.setInputFiles(file('bad.csv', HEADER + '1,,合成題,甲,乙,,,D,\r\n'));
    await page.getByText('只有 2 個選項').waitFor();
    await upload.setInputFiles(file('合成小考.csv', GOOD));
    await img.waitFor();
    await shot(page, 'import-ready-1280');
    // 學生視角：真正的作答元件，不含正解，點選與交卷都不送出
    await page.getByRole('button', { name: '學生視角' }).click();
    const phone = page.locator('.z-phone');
    await phone.getByText('情境（第 1–2 題共用）').waitFor();
    await phone.getByText('這句話對還是錯？').waitFor();
    assert.equal(await phone.locator('.pq-question').textContent(), '合成是非題一');
    assert.equal(await phone.locator('.scene-text').textContent(), '一段合成情境，請看下圖');
    await phone.getByAltText('情境附圖').waitFor();
    assert.equal(await page.locator('.z-ans').count(), 0);
    assert.ok(!(await phone.innerHTML()).includes('合成解析'));
    await phone.getByRole('button', { name: '對', exact: false }).first().click();
    await shot(page, 'import-student-view-1280');
    await phone.getByRole('button', { name: '交卷' }).click();
    await page.getByText('這是預覽，不會真的交卷。').waitFor();
    await phone.getByRole('button', { name: '下一題' }).click();
    assert.equal(await phone.getByAltText('情境附圖').count(), 1, '同組每一題都看得到圖');
    await phone.getByRole('button', { name: '下一題' }).click();
    assert.equal(await phone.locator('.scene-box').count(), 0, '沒有情境的題目不出現情境框');
    assert.equal(await page.evaluate(() => (window as any).created.length), 0);
    for (const scale of ['1', '1.3']) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate((v) => document.documentElement.style.setProperty('--font-scale', v), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
      await shot(page, 'import-student-view-390-' + scale);
    }
    await page.evaluate(() => document.documentElement.style.removeProperty('--font-scale'));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: '老師視角' }).click();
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
    assert.equal(created[1].questions[1].passage, '一段合成情境，請看下圖');
    assert.deepEqual(created[1].images.map((m: any) => [m.scene, m.width, m.height, m.data.slice(0, 4)]), [[0, 1600, 800, '/9j/']]);
    await page.getByAltText('情境附圖').waitFor();
    await page.getByText('第 1–2 題共用情境').waitFor();
    await shot(page, 'import-exam-1280');

    // 學生畫面：1.19.1 已匯入的考卷（開頭【前文】）也拆成情境框，390 預設與特大不溢出
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + '#student');
    await page.reload();
    const q = page.locator('.pq-question');
    assert.equal(await q.textContent(), '合成題：這句話是否正確？');
    assert.equal(await page.locator('.scene-label').textContent(), '情境');
    assert.equal(await q.evaluate((e) => getComputedStyle(e).whiteSpaceCollapse || getComputedStyle(e).whiteSpace), 'preserve-breaks');
    for (const [name, scale] of [['default', '1'], ['xlarge', '1.3']]) {
      await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
      assert.ok(await q.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) >= 18);
      for (const sel of ['.scene-label', '.scene-text', '.pq-ask']) assert.ok(await page.locator(sel).evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) > 18 * Number(scale) - 0.1);
      await shot(page, 'student-passage-390-' + name);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});

test('重新上傳時只接回對得準的圖片，不會配到別組情境', () => {
  const parse = (...rows: [string, string][]) => parseExamRows([TEMPLATE_HEADERS, ...rows.map(([scene, text], i) => [String(i + 1), scene, text, '', '', '', '', '對', ''])]).questions;
  const image = (data: string) => ({ data, width: 1, height: 1 });
  const carried = (...args: Parameters<typeof carryImages>) => [...carryImages(...args)].map(([scene, m]) => [scene, m.data]);
  const same = parse(['請看下圖', '題甲'], ['同上', '題乙'], ['請看下圖', '題丙']);
  assert.deepEqual(carried(same, new Map([[1, image('B')]]), same), [[1, 'B']], '前一組同文、沒有圖，不能搶走後一組的圖');
  assert.deepEqual(carried(same, new Map([[0, image('A')], [1, image('B')]]), parse(['請看下圖', '題丙'], ['請看下圖', '題甲'], ['同上', '題乙'])), [[0, 'B'], [1, 'A']], '組別對調，圖片跟著題目');
  assert.deepEqual(carried(same, new Map([[0, image('A')], [1, image('B')]]), parse(['請看下圖', '題甲改'], ['同上', '題乙'], ['請看下圖', '題丙'])), [[1, 'B']], '同文又改過題目的那組要重加');
  assert.deepEqual(carried(same, new Map([[0, image('A')], [1, image('B')]]), parse(['請看下圖', '新題'])), [], '刪到只剩一組也不亂接');
  assert.deepEqual(carried(parse(['景一', '題甲'], ['景二', '題乙']), new Map([[1, image('B')]]), parse(['新景', '新題'], ['景一', '題甲'], ['景二', '題乙改'])), [[2, 'B']], '文字獨特的情境改題目、換位置都接得回');
});
