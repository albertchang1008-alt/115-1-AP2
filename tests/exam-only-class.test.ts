import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { completion, emptyProgress, forClass, isExamOnlyClass, type Course } from '../shared/model';

const course = {
  id: 'C', title: '合成課程', description: '', term: '115-1', classIds: ['A', 'B', 'E'], classUnits: { B: ['u1'], E: [] },
  units: [{ id: 'u1', title: '合成單元', group: '合成章', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', bankVersion: '', activities: [] }],
} as unknown as Course;

test('只考試班級：明確空清單才算；沒有設定仍看得到全部', () => {
  assert.deepEqual(['A', 'B', 'E'].map((c) => isExamOnlyClass(course, c)), [false, false, true]);
  assert.equal(forClass(course, 'A').units.length, 1);
  const shown = forClass(course, 'E');
  assert.deepEqual([shown.units, shown.chapters, shown.chapterOrder], [[], {}, []]);
  const done = completion(shown, emptyProgress());
  assert.deepEqual([done.done, done.total], [0, 0]);
});

test('只考試班級的學生首頁：不出錯、說明考試在哪裡、不顯示教材待辦，390 不溢出', async () => {
  const files = buildSync({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import Student from './src/Student';
        import { emptyProgress, forClass } from './shared/model';
        import './src/style.css';
        import './src/platform-quiz.css';
        const course = { ...forClass(${JSON.stringify(course)}, 'E'), enrollmentClassId: 'E', studentName: '合成生', features: {} };
        const api = { preview: false, call: async () => ({}), getProgress: async () => emptyProgress() };
        createRoot(document.getElementById('root')).render(<Student api={new Proxy(api, { get: (t, k) => t[k] ?? (async () => ({})) })} course={course} uid="u" progress={emptyProgress()} setProgress={() => {}} refresh={async () => {}} notify={() => {}} />);
      `,
      resolveDir: process.cwd(), loader: 'tsx',
    },
    bundle: true, write: false, outfile: 'app.js', format: 'iife', platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  }).outputFiles;
  const text = (ext: string) => files.find((f) => f.path.endsWith(ext))!.text;
  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => new URL(route.request().url()).pathname === '/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>' }) : route.abort());
    await page.goto('https://exam-only.test/');
    await page.addStyleTag({ content: text('.css').replace(/^@import[^;]+;\s*/, '') });
    await page.addScriptTag({ content: text('.js') });
    await page.getByRole('heading', { name: '這個班級只有考試，沒有教材' }).waitFor();
    assert.equal(await page.getByText('必做單元完成').count(), 0);
    for (const scale of ['1', '1.3']) {
      await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s), scale);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 1);
      const dir = process.env.PQ_EVIDENCE_DIR;
      if (dir) { fs.mkdirSync(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, `exam-only-390-${scale}.png`), animations: 'disabled' }); }
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
