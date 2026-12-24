// 情境圖片：老師匯入、加圖、預覽、建卷、開考；學生 390 寬作答、交卷、看成績；刪卷（合成資料，只在本機模擬器）。
// 執行：npm run quiz:scene-image:browser（QUIZ_SHOTS=<資料夾> 另存截圖）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { act, call, close, course, cRef, db, quizRef, seed, student, teacher } from './lib/quiz-auto-open-env.mjs';

const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { forClass } = require('./lib/shared/model.js');
const { SCENE_IMAGE_LIMITS, base64Bytes } = require('./lib/shared/examImport.js');
const out = process.env.QUIZ_SHOTS && path.resolve(process.env.QUIZ_SHOTS);
if (out) fs.mkdirSync(out, { recursive: true });
const classId = 'only';
const users = { teacher, s: student(classId, 0), other: student('else', 0) };
const files = buildSync({ entryPoints: ['tests/fixtures/scene-image-browser.tsx'], bundle: true, write: false, outfile: 'ui.js',
  format: 'iife', platform: 'browser', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' } }).outputFiles;
let breakImages = 0;
const imageCalls = [];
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
    if (pathname === '/course') {
      const c = (await cRef.get()).data();
      return send(200, JSON.stringify({ ...forClass(c.published, classId), features: c.features, id: course, enrollmentClassId: classId, studentName: '合成' }));
    }
    if (pathname === '/call') {
      if (body.name === 'quizImage') {
        imageCalls.push(body.data.image);
        if (breakImages-- > 0) throw Error('合成斷線');
      }
      return send(200, JSON.stringify(await call(body.name, users[body.as], body.data) ?? null));
    }
    const ref = pathname === '/signal' ? db.doc('quizSignals/' + course + '_' + body.classId) : quizRef(body.id).collection('monitor').doc('summary');
    return send(200, JSON.stringify((await ref.get()).data() ?? null));
  } catch (error) { return send(400, JSON.stringify({ error: error.message })); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
const problems = [], opened = [];
const open = async (as, width, height) => {
  const page = await (await browser.newContext({ viewport: { width, height }, timezoneId: 'Asia/Taipei' })).newPage();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (e) => problems.push(e.message));
  opened.push(page);
  await page.goto(`http://127.0.0.1:${server.address().port}/?as=${as}`);
  return page;
};
const shot = async (page, name) => {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' 橫向溢出');
  if (out) await page.screenshot({ path: path.join(out, name + '.png'), fullPage: true, animations: 'disabled' });
};
const imagesOf = async (id) => (await db.collection(`banks/${course}_csv-${id}_${(await cRef.collection('zuvioExams').doc(id).get()).data().items[0].version}/images`).get()).docs;
try {
  await seed([classId, 'else'], () => 1);
  const { published } = (await cRef.get()).data();
  await cRef.update({ published: { ...published, id: course, title: '合成課程', term: '115-1', description: '', classUnits: { [classId]: [] },
    units: [{ ...published.units[0], group: '合成章', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [] }] } });

  // 1. 老師匯入：兩組都寫「請看下圖」，各加一張圖；第三組只有文字；最後一題沒有情境
  const t = await open('teacher', 1280, 900);
  await t.getByRole('tab', { name: '出題' }).click();
  await t.getByRole('button', { name: '匯入 CSV 題目' }).click();
  const csv = ['題號,情境,題目,選項A,選項B,選項C,選項D,正確答案,解析', '1,請看下圖,圖一合成題甲,,,,,對,合成解析', '2,同上,圖一合成題乙,,,,,錯,', '3,請看下圖,圖二合成題,甲,乙,丙,丁,B,',
    '4,一段合成情境,文字合成題,,,,,對,', '5,,沒有情境的合成題,甲,乙,,,A,'].join('\r\n');
  await t.locator('.z-file input').setInputFiles({ name: '合成圖卷.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await t.getByText('讀到 5 題，格式都正確。').waitFor();
  // 雜訊圖最難壓縮，用來確認「縮小尺寸到上限以內」真的會收斂
  const pngs = [];
  for (const seedColor of [40, 160]) pngs.push(Buffer.from(await t.evaluate((base) => {
    const c = document.createElement('canvas'); c.width = 1800; c.height = 1200;
    const x = c.getContext('2d'), d = x.createImageData(1800, 1200);
    for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : (base + Math.random() * 90) | 0;
    x.putImageData(d, 0, 0);
    return c.toDataURL('image/png').split(',')[1];
  }, seedColor), 'base64'));
  const scenes = t.locator('.z-scene');
  assert.equal(await scenes.count(), 3);
  for (const i of [0, 1]) {
    await scenes.nth(i).locator('input[type=file]').setInputFiles({ name: '合成.png', mimeType: 'image/png', buffer: pngs[i] });
    await scenes.nth(i).getByAltText('情境附圖').waitFor();
  }
  await shot(t, 'scene-1-teacher-preview');
  await t.getByRole('button', { name: '學生視角' }).click();
  await t.locator('.z-phone').getByText('情境（第 1–2 題共用）').waitFor();
  await shot(t, 'scene-2-student-preview');
  await t.getByLabel(classId, { exact: true }).check();
  await t.getByRole('button', { name: '建立考卷' }).click();
  await t.getByRole('heading', { name: '合成圖卷' }).first().waitFor();
  await t.getByAltText('情境附圖').nth(1).waitFor();
  const examId = (await cRef.collection('zuvioExams').where('title', '==', '合成圖卷').get()).docs[0].id;
  const stored = await imagesOf(examId);
  assert.deepEqual(stored.map((d) => d.id), ['0', '1']);
  for (const d of stored) assert.ok(base64Bytes(d.data().data) <= SCENE_IMAGE_LIMITS.bytes);
  const ids = (await call('zuvioGetExam', teacher, { examId })).view.items.map((it) => it.scene?.image?.id);
  assert.equal(new Set(ids.slice(0, 3)).size, 2);
  assert.deepEqual(ids.slice(3), [undefined, undefined]);

  // 2. 開放前、未開始、別班都拿不到圖
  const s = await call('zuvioCreateSitting', teacher, { examId, label: '第1次', date: '2026-12-29', classIds: [classId], durationSeconds: 3600 });
  const image = (who) => call('quizImage', who, { sittingId: s.id, image: ids[0] });
  await assert.rejects(image(users.s));
  await act(s.id, 'announce');
  await assert.rejects(image(users.s));
  await act(s.id, 'open');
  await assert.rejects(image(users.s));
  await assert.rejects(image(users.other));

  // 3. 學生手機作答：第一次載圖失敗可重試；同組共用一張、不重抓；別組是另一張
  const p = await open('s', 390, 844);
  breakImages = 2;
  await p.getByRole('button', { name: '開始作答' }).click();
  await p.getByRole('button', { name: '重新載入圖片' }).click();
  const picture = p.getByAltText('情境附圖');
  await picture.waitFor();
  const first = await picture.getAttribute('src');
  await p.getByText('情境（第 1–2 題共用）').waitFor();
  await shot(p, 'scene-3-student-390');
  await p.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1.3'));
  await shot(p, 'scene-4-student-390-xlarge');
  await p.evaluate(() => document.documentElement.style.removeProperty('--font-scale'));
  const calls = imageCalls.length;
  const next = async (n) => { await p.getByRole('button', { name: '下一題' }).click(); await p.getByText(`第 ${n} 題，共 5 題`).waitFor(); };
  await p.locator('.pq-options button').nth(0).click();
  await next(2);
  assert.equal(await picture.getAttribute('src'), first);
  assert.equal(imageCalls.slice(calls).filter((id) => id === ids[0]).length, 0);
  await p.locator('.pq-options button').nth(1).click();
  await next(3);
  await picture.waitFor();
  assert.notEqual(await picture.getAttribute('src'), first);
  await p.getByText('題目', { exact: true }).waitFor();
  await p.locator('.pq-options button').filter({ hasText: '乙' }).click();
  await next(4);
  assert.equal(await picture.count(), 0);
  await p.getByText('一段合成情境').waitFor();
  await p.locator('.pq-options button').nth(1).click();
  await next(5);
  assert.equal(await p.locator('.scene-box').count(), 0);
  await p.locator('.pq-options button').filter({ hasText: '甲' }).click();
  await p.getByText('作答已儲存').waitFor();
  await p.getByRole('button', { name: '交卷', exact: true }).click();
  await p.getByRole('button', { name: '確認交卷' }).click();
  await p.locator('[data-quiz-screen=mood] .pq-options button').first().click();
  await p.getByRole('button', { name: '送出', exact: true }).click();
  await p.getByRole('button', { name: '繼續' }).click();
  await p.getByRole('heading', { name: '已交卷' }).waitFor();
  await assert.rejects(image(users.s), /不能看/);

  // 4. 公布後檢討頁有情境與圖
  await act(s.id, 'end');
  await p.reload();
  await p.locator('.pq-score').waitFor();
  assert.equal(await p.locator('.pq-score').textContent(), '80／100 分');
  assert.equal(await p.locator('.pq-review .scene-box').count(), 4);
  await picture.nth(2).waitFor();
  await shot(p, 'scene-5-student-result');
  await assert.rejects(call('zuvioDeleteExam', teacher, { examId }), /不能刪除/);
  assert.equal((await imagesOf(examId)).length, 2);

  // 5. 接近總量上限的考卷能在同一筆交易建立，刪除後圖片一起消失
  const big = '/9j/' + 'A'.repeat(Math.floor(SCENE_IMAGE_LIMITS.bytes / 3) * 4 - 4);
  const many = randomUUID();
  await call('zuvioCreateExam', teacher, { examId: many, title: '合成大圖卷', score: 1, classIds: [classId], answerMode: 'platform', keepQuestionOrder: true, keepOptionOrder: true,
    questions: Array.from({ length: 8 }, (_, i) => ({ passage: '合成' + i, scene: i, text: '合成題', options: ['對', '錯'], answer: 0, explanation: '' })),
    images: Array.from({ length: 8 }, (_, scene) => ({ scene, data: big, width: 1600, height: 900 })) });
  const docs = await imagesOf(many);
  assert.equal(docs.length, 8);
  await call('zuvioDeleteExam', teacher, { examId: many });
  assert.ok((await db.getAll(...docs.map((d) => d.ref))).every((d) => !d.exists));
  assert.deepEqual(problems, []);
  console.log('PASS scene images: import, preview, private before start, retry, shared per scene, result, delete');
} catch (error) {
  for (const p of opened) console.log('畫面', p.url(), (await p.locator('body').innerText()).slice(0, 600));
  throw error;
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
  await close();
}
