import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

// 掛載整個 App：確認正式學生會記錄，教師與示範環境不記，記錄失敗不影響畫面。
const script = buildSync({
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client';
      import App from './src/App';
      import { memoryApi, sampleCourse } from './src/service';
      const mode = new URLSearchParams(location.search).get('mode')!;
      const mem = memoryApi(sampleCourse()), opens: any[] = [];
      const second = { ...sampleCourse(), id: 'second', title: '第二門課' };
      const api = mode === 'demo' ? { ...mem, call: (name: string, data: any) => { if (name === 'recordPlatformOpen') opens.push(data); return mem.call(name, data); } } : {
        preview: false,
        async call(name: string, data: any) {
          if (name === 'recordPlatformOpen') {
            opens.push(data);
            throw Object.assign(Error('記錄失敗訊息'), { code: 'functions/unavailable' });
          }
          const result = await mem.call(name, data);
          return name === 'bootstrap'
            ? { ...result, profile: { ...result.profile, uid: 'student-1', teacher: mode === 'teacher' }, courses: [...result.courses, second] }
            : result;
        },
      };
      let hidden = false;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      (window as any).opens = opens;
      (window as any).setHidden = (v: boolean) => { hidden = v; document.dispatchEvent(new Event('visibilitychange')); };
      createRoot(document.getElementById('root')!).render(<App initialApi={api as any} />);
    `,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
}).outputFiles[0].text;

test('學生進入課程記一次、換課各記一次、離開 30 分鐘回來再記；教師與示範不記；失敗不顯示', async (t) => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : undefined);
  t.after(() => browser.close());
  const visit = async (mode: string, hash = '') => {
    const page = await browser.newPage(), errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install({ time: new Date('2026-12-24T02:00:00Z') });
    await page.route('**/*', (route) => route.request().resourceType() === 'document'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' }) : route.abort());
    await page.goto(`https://app.test/?mode=${mode}${hash}`);
    await page.addScriptTag({ content: script });
    return { page, errors, opens: () => page.evaluate(() => (window as any).opens as any[]) };
  };
  const s = await visit('student');
  await s.page.getByLabel('選擇課程').waitFor();
  await s.page.waitForFunction(() => (window as any).opens.length === 1);
  const [first] = await s.opens();
  assert.deepEqual(Object.keys(first).sort(), ['courseId', 'device', 'elapsed', 'eventId'], '不送出瀏覽器識別字串或其他資料');
  assert.deepEqual(Object.keys(first.device).sort(), ['browser', 'device', 'system']);
  await s.page.clock.runFor(200000);
  const retried = await s.opens();
  assert.deepEqual([retried.length, new Set(retried.map((o) => o.eventId)).size], [4, 1], '重送三次，同一個識別碼');
  assert.equal(await s.page.getByText('記錄失敗訊息').count(), 0);
  await s.page.getByLabel('選擇課程').selectOption('second');
  await s.page.waitForFunction(() => (window as any).opens.length === 5);
  assert.equal((await s.opens())[4].courseId, 'second');
  await s.page.clock.runFor(200000);
  const before = (await s.opens()).length;
  await s.page.evaluate(() => (window as any).setHidden(true));
  await s.page.clock.runFor(29 * 60000);
  await s.page.evaluate(() => (window as any).setHidden(false));
  assert.equal((await s.opens()).length, before);
  await s.page.evaluate(() => (window as any).setHidden(true));
  await s.page.clock.runFor(30 * 60000);
  await s.page.evaluate(() => (window as any).setHidden(false));
  assert.equal((await s.opens()).length, before + 1);
  assert.deepEqual(s.errors, []);

  const linked = await visit('student', '#/attend?c=second');
  await linked.page.waitForFunction(() => (window as any).opens.length === 1);
  assert.equal((await linked.opens())[0].courseId, 'second', '從簽到連結進來記在該課程');
  for (const mode of ['teacher', 'demo']) {
    const v = await visit(mode);
    await v.page.waitForFunction(() => document.body.innerText.length > 50);
    await v.page.clock.runFor(5000);
    assert.deepEqual(await v.opens(), [], mode);
  }
});
