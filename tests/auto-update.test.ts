import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { build, type Plugin } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import {
  AUTO_UPDATE_AGED_AT_KEY,
  AUTO_UPDATE_STALE_KEY,
  AUTO_UPDATE_TOAST_MS,
  AUTO_UPDATE_TRIED_KEY,
  AUTO_UPDATE_UPDATED_KEY,
  canAutoUpdateTarget,
  canReloadAgedPage,
  canReloadStaleCourse,
  consumeAutoUpdatedTarget,
  PAGE_MAX_AGE_MS,
  readTriedAutoUpdates,
  recordAgedPageReload,
  recordAutoUpdateTarget,
  recordStaleCourseReload,
} from '../src/autoUpdate';
import {
  autoUpdateWhitelist,
  clearStaleCoursesForTest,
  flushPendingBeforeUpdate,
  getAutoUpdateCourseId,
  hasStaleCourse,
  markCourseMaterialStale,
  registerPendingSync,
} from '../src/updateActivity';
import {
  eventBatcher,
  flushActiveEventBatches,
  hasVolatileEventBatches,
} from '../src/EventBatcher';

function createMemoryStorage(options: { throwOnGet?: boolean; throwOnSet?: boolean } = {}): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      if (options.throwOnGet) throw new Error('storage read blocked');
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      if (options.throwOnSet) throw new Error('storage write blocked');
      map.set(key, value);
    },
  };
}

async function buildHarnessBundle(version: string): Promise<string> {
  const versionPlugin: Plugin = {
    name: 'mock-version',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /shared\/version$/ }, () => ({
        path: 'mock-shared-version',
        namespace: 'mock-shared-version',
      }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'mock-shared-version' }, () => ({
        contents: `export const VERSION = ${JSON.stringify(version)};`,
        loader: 'ts',
      }));
    },
  };
  const out = await build({
    entryPoints: ['tests/fixtures/auto-update.tsx'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    plugins: [versionPlugin],
    define: {
      'import.meta.env': JSON.stringify({ BASE_URL: '/course/' }),
      'process.env.NODE_ENV': '"production"',
    },
  });
  return out.outputFiles[0].text;
}

const bundlesPromise = Promise.all(['1.17.10', '1.17.11', '1.17.12', '1.17.13'].map(async (v) => [v, await buildHarnessBundle(v)] as const))
  .then((entries) => Object.fromEntries(entries) as Record<string, string>);

const cssPromise = Promise.all([
  fs.readFile(new URL('../src/style.css', import.meta.url), 'utf8').then((s) =>
    s.replace(/^@import[^;]+;\s*/, ''),
  ),
  fs.readFile(new URL('../src/update-banner.css', import.meta.url), 'utf8'),
]).then(([a, b]) => `${a}\n${b}`);

async function launchBrowser(): Promise<Browser> {
  return process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
}

interface TestServer {
  baseUrl: string;
  state: {
    appVersion: string;
    jsonVersion: string;
    appRequests: number;
    versionRequests: number;
    nextAppVersionOnce?: string;
  };
  close: () => Promise<void>;
}

async function startTestServer(initialApp: string, initialJson: string): Promise<TestServer> {
  const [css, bundles] = await Promise.all([cssPromise, bundlesPromise]);
  const state: TestServer['state'] = {
    appVersion: initialApp,
    jsonVersion: initialJson,
    appRequests: 0,
    versionRequests: 0,
  };
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname.endsWith('/version.json')) {
      state.versionRequests += 1;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ version: state.jsonVersion }));
      return;
    }
    if (reqUrl.pathname.endsWith('/app.js')) {
      const ver = state.nextAppVersionOnce ?? state.appVersion;
      if (state.nextAppVersionOnce) {
        state.appVersion = state.nextAppVersionOnce;
        delete state.nextAppVersionOnce;
      }
      state.appRequests += 1;
      res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(bundles[ver]);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
        `<style>${css}</style><div id="root"></div><script type="module" src="/course/app.js"></script>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/course/`,
    state,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** 假時鐘只推進頁面計時器；實際 HTTP 請求是非同步，需輪詢到伺服器收到為止。 */
async function waitForCount(read: () => number, expected: number, message?: string) {
  const deadline = Date.now() + 5_000;
  while (read() < expected && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.equal(read(), expected, message);
}

async function waitForAppVersion(page: Page, version: string) {
  await page.waitForFunction(
    (expected) => document.querySelector('[data-testid="bundle-version"]')?.textContent === expected,
    version,
  );
}

test('autoUpdate sessionStorage 單次保護、降版還原、與不可用時退回手動提示', () => {
  const storage = createMemoryStorage();
  assert.equal(canAutoUpdateTarget('1.17.11', '1.17.12', storage), true);
  assert.equal(recordAutoUpdateTarget('1.17.11', '1.17.12', storage), true);
  // 同方向目標不可重複自動更新（防無限迴圈）
  assert.equal(canAutoUpdateTarget('1.17.11', '1.17.12', storage), false);
  // 新版目標仍可更新
  assert.equal(canAutoUpdateTarget('1.17.11', '1.17.13', storage), true);
  // 降版還原（rollback）視為不同目標，也允許更新一次
  assert.equal(canAutoUpdateTarget('1.17.12', '1.17.11', storage), true);
  assert.equal(consumeAutoUpdatedTarget('1.17.12', storage), true);
  assert.equal(consumeAutoUpdatedTarget('1.17.12', storage), false);
  assert.deepEqual(readTriedAutoUpdates(storage), ['1.17.11->1.17.12']);

  // sessionStorage 不可讀寫時，必須回傳 false 改走手動橫幅
  assert.equal(canAutoUpdateTarget('1.17.11', '1.17.12', null), false);
  assert.equal(
    canAutoUpdateTarget('1.17.11', '1.17.12', createMemoryStorage({ throwOnGet: true })),
    false,
  );
  assert.equal(
    recordAutoUpdateTarget('1.17.11', '1.17.12', createMemoryStorage({ throwOnSet: true })),
    false,
  );
  assert.equal(AUTO_UPDATE_TOAST_MS, 3000);
});

test('過期課程與 6 小時長開 sessionStorage 次數限制，不可用時不重載且不寫更新提示', () => {
  const storage = createMemoryStorage();
  assert.equal(canReloadStaleCourse('c1', storage), true);
  assert.equal(recordStaleCourseReload('c1', storage), true);
  assert.equal(canReloadStaleCourse('c1', storage), false);
  assert.equal(canReloadStaleCourse('c2', storage), true);
  assert.equal(storage.getItem(AUTO_UPDATE_UPDATED_KEY), null);
  assert.match(storage.getItem(AUTO_UPDATE_STALE_KEY) || '', /c1/);

  const t0 = 1_700_000_000_000;
  assert.equal(canReloadAgedPage(t0, storage), true);
  assert.equal(recordAgedPageReload(t0, storage), true);
  assert.equal(canReloadAgedPage(t0 + PAGE_MAX_AGE_MS - 1, storage), false);
  assert.equal(canReloadAgedPage(t0 + PAGE_MAX_AGE_MS, storage), true);
  assert.equal(storage.getItem(AUTO_UPDATE_UPDATED_KEY), null);
  assert.equal(storage.getItem(AUTO_UPDATE_AGED_AT_KEY), String(t0));

  assert.equal(canReloadStaleCourse('c1', null), false);
  assert.equal(canReloadStaleCourse('c1', createMemoryStorage({ throwOnGet: true })), false);
  assert.equal(recordStaleCourseReload('c1', createMemoryStorage({ throwOnSet: true })), false);
  assert.equal(canReloadAgedPage(t0, null), false);
  assert.equal(canReloadAgedPage(t0, createMemoryStorage({ throwOnGet: true })), false);
  assert.equal(recordAgedPageReload(t0, createMemoryStorage({ throwOnSet: true })), false);
});

test('EventBatcher 已存本機可放行更新、setItem 失敗進 volatile 會阻擋，且 markCourseMaterialStale 正確追蹤', async () => {
  clearStaleCoursesForTest();
  markCourseMaterialStale('course-stale');
  assert.equal(hasStaleCourse('course-stale'), true);
  assert.equal(hasStaleCourse('course-ok'), false);
  clearStaleCoursesForTest();
  assert.equal(getAutoUpdateCourseId(), '');

  const flushes: string[] = [];
  const g = globalThis as { localStorage?: Storage; window?: unknown; document?: unknown };
  const origStorage = g.localStorage;
  const origWindow = g.window;
  const origDocument = g.document;
  const mem = createMemoryStorage();
  const fakeTarget = new EventTarget();
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeTarget, configurable: true });
  Object.defineProperty(globalThis, 'document', {
    value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    configurable: true,
  });
  let failSend = false;
  let batcher: ReturnType<typeof eventBatcher<{ id: string }>> | null = null;
  try {
    batcher = eventBatcher<{ id: string }>({
      key: 'learning-v1:test-persist',
      valid: (e) => Boolean(e?.id),
      send: async (items) => {
        flushes.push(String(items.length));
        if (failSend) throw Object.assign(new Error('offline'), { code: 'functions/unavailable' });
        return items.map((e) => e.id);
      },
    });
    // 1) 送出失敗但已確實寫入 localStorage：flushActiveEventBatches 仍回 true（不卡住更新）
    failSend = true;
    void batcher.enqueue([{ id: 'saved-locally' }]);
    assert.equal(await flushActiveEventBatches(), true);
    assert.equal(hasVolatileEventBatches(), false);
    assert.equal(mem.getItem('learning-v1:test-persist')?.includes('saved-locally'), true);

    // 2) 成功清空後轉為 setItem 失敗（僅存記憶體 volatile）：flushActiveEventBatches 回 false 阻擋更新
    failSend = false;
    assert.equal(await flushActiveEventBatches(), true);
    mem.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    failSend = true;
    void batcher.enqueue([{ id: 'volatile-only' }]);
    assert.equal(await flushActiveEventBatches(), false);
    assert.equal(hasVolatileEventBatches(), true);

    // 3) 恢復連線送出成功後清空 volatile 鎖
    failSend = false;
    assert.equal(await flushActiveEventBatches(), true);
    assert.equal(hasVolatileEventBatches(), false);
  } finally {
    batcher?.close();
    Object.defineProperty(globalThis, 'localStorage', { value: origStorage, configurable: true });
    if (origWindow === undefined) delete g.window;
    else Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
    if (origDocument === undefined) delete g.document;
    else Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true });
  }
});

test('autoUpdateWhitelist、registerPendingSync 與 flushActiveEventBatches 正常協調', async () => {
  let hits = 0;
  const unsub = autoUpdateWhitelist.subscribe(() => {
    hits += 1;
  });

  const rel1 = autoUpdateWhitelist.lock();
  const rel2 = autoUpdateWhitelist.lock();
  assert.equal(autoUpdateWhitelist.getSnapshot(), true);
  assert.equal(hits, 2);
  rel1();
  assert.equal(autoUpdateWhitelist.getSnapshot(), true);
  assert.equal(hits, 3);
  rel2();
  assert.equal(autoUpdateWhitelist.getSnapshot(), false);
  assert.equal(hits, 4);
  unsub();

  let synced = 0;
  const offSync = registerPendingSync(async () => {
    synced += 1;
    return true;
  });
  assert.equal(await flushPendingBeforeUpdate(), true);
  assert.equal(synced, 1);
  offSync();

  const offFail = registerPendingSync(async () => false);
  assert.equal(await flushPendingBeforeUpdate(), false);
  offFail();

  const flushes: string[] = [];
  const g = globalThis as { localStorage?: Storage; window?: unknown; document?: unknown };
  const origStorage = g.localStorage;
  const origWindow = g.window;
  const origDocument = g.document;
  const mem = createMemoryStorage();
  const fakeTarget = new EventTarget();
  Object.defineProperty(globalThis, 'localStorage', { value: mem, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeTarget, configurable: true });
  Object.defineProperty(globalThis, 'document', {
    value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    configurable: true,
  });
  let batcher: ReturnType<typeof eventBatcher<{ id: string }>> | null = null;
  try {
    batcher = eventBatcher<{ id: string }>({
      key: 'learning-v1:test-unit',
      valid: (e) => Boolean(e?.id),
      send: async (items) => {
        flushes.push(String(items.length));
        return items.map((e) => e.id);
      },
    });
    const ack = batcher.enqueue([{ id: 'evt1' }]);
    assert.equal(await flushActiveEventBatches(), true);
    assert.deepEqual(await ack, ['evt1']);
    assert.deepEqual(flushes, ['1']);
  } finally {
    batcher?.close();
    Object.defineProperty(globalThis, 'localStorage', { value: origStorage, configurable: true });
    if (origWindow === undefined) delete g.window;
    else Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
    if (origDocument === undefined) delete g.document;
    else Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true });
  }
});

test('學生端所有填寫／作答元件均已掛載 useUpdateProtection 與白名單守衛', async () => {
  const checks: Array<[string, RegExp]> = [
    ['src/Student.tsx', /useAutoUpdateWhitelist\(!preview && !api\.preview && !activityId && !activity && !taking, course\.id\)/],
    ['src/PracticeModes.tsx', /useUpdateProtection\(!!q\)/],
    ['src/PracticeModes.tsx', /useUpdateProtection\(rows\.length > 0 && \(!result \|\| busy\)\)/],
    ['src/Assessments.tsx', /useUpdateProtection\(current\?\.session\?\.state === 'active' \|\| busy\)/],
    ['src/ClassroomInteraction.tsx', /useUpdateProtection\(state\.round\?\.status === 'open' && !state\.submitted\)/],
    ['src/ReflectionPage.tsx', /useUpdateProtection\(/],
    ['src/PlatformQuizStudent.tsx', /useUpdateProtection\(/],
    ['src/Attendance.tsx', /useUpdateProtection\(/],
    ['src/ZuvioMoodCard.tsx', /useUpdateProtection\(/],
  ];
  for (const [rel, pattern] of checks) {
    const raw = await fs.readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
    assert.match(raw, pattern, `${rel} 缺少預期保護：${pattern}`);
  }
  const guideHtml = await fs.readFile(new URL('../public/guide/index.html', import.meta.url), 'utf8');
  assert.match(guideHtml, /把課序完全關掉/); // 「課序」是平台名稱，不是錯字
});

test(
  '瀏覽器整合測試：白名單自動更新、保留分頁網址、降版還原、迴圈保護與安全阻塞',
  { timeout: 120_000 },
  async () => {
    const bundles = await bundlesPromise;
    const browser = await launchBrowser();
    const server = await startTestServer('1.17.11', '1.17.12');
    const evidenceDir = process.env.AUTO_UPDATE_EVIDENCE || '';
    if (evidenceDir) await fs.mkdir(evidenceDir, { recursive: true });

    try {
      // 1) 單元頁白名單自動重載、保留網址與 tab、顯示「已更新到最新版」並於 3 秒後消失，順便存 390px 截圖
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        // 首次請求 app.js 給 1.17.11，重載給 1.17.12
        server.state.appVersion = '1.17.11';
        server.state.nextAppVersionOnce = undefined;
        server.state.jsonVersion = '1.17.12';
        let servedCount = 0;
        server.state.appRequests = 0;

        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.11' : '1.17.12';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });

        await page.goto(`${server.baseUrl}#/course/c1/unit/u1?tab=practice`);
        await waitForAppVersion(page, '1.17.12');
        assert.equal(servedCount, 2, '應僅自動重載一次');
        assert.equal(
          await page.evaluate(() => window.location.hash),
          '#/course/c1/unit/u1?tab=practice',
        );
        const doneBanner = page.locator('.platform-update-banner.platform-update-done [role="status"]');
        await doneBanner.waitFor({ state: 'visible' });
        assert.match((await doneBanner.textContent()) || '', /已更新到最新版/);

        // 390px 預設與特大字級「已更新到最新版」截圖與無溢位檢查
        for (const [label, scale] of [
          ['default', '1'],
          ['xlarge', '1.3'],
        ] as const) {
          await page.evaluate((s) => {
            document.documentElement.style.setProperty('--font-scale', s);
          }, scale);
          const layout = await page.evaluate(() => {
            const banner = document.querySelector('.platform-update-banner') as HTMLElement | null;
            const rect = banner?.getBoundingClientRect();
            return {
              overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
              height: rect?.height ?? 0,
            };
          });
          assert.equal(layout.overflowX, false, `已更新橫幅 ${label} 不可水平溢位`);
          assert.ok(layout.height >= 44, `已更新橫幅 ${label} 高度需 ≥ 44px`);
          if (evidenceDir) {
            await page.screenshot({ path: path.join(evidenceDir, `updated-390-${label}.png`) });
          }
        }

        // 等待超過 3000ms 後「已更新到最新版」應自動關閉
        await page.waitForSelector('.platform-update-banner', { state: 'detached', timeout: 6000 });
        await context.close();
      }

      // 2) 學生課程首頁 (#/course/c1) 也能自動更新，且單純勾選核取方塊不阻塞
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        server.state.jsonVersion = '1.17.12';
        let servedCount = 0;
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.11' : '1.17.12';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });
        await page.goto(`${server.baseUrl}#/course/c1`);
        await waitForAppVersion(page, '1.17.12');
        assert.equal(await page.evaluate(() => window.location.hash), '#/course/c1');
        await context.close();
      }

      // 3) 降版還原 (1.17.12 -> 1.17.11) 也會自動重載一次
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        server.state.jsonVersion = '1.17.11';
        let servedCount = 0;
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.12' : '1.17.11';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });
        await page.goto(`${server.baseUrl}#/course/c1`);
        await waitForAppVersion(page, '1.17.11');
        assert.equal(servedCount, 2);
        await context.close();
      }

      // 4) 重載後仍讀到舊版 bundle 時：不無限重載，記錄單次保護並退回手動提示＋拍 390px 預設/特大截圖
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        server.state.jsonVersion = '1.17.12';
        let servedCount = 0;
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          // 刻意重載後仍回舊版 1.17.11（模擬快取沒清到）
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles['1.17.11'],
          });
        });
        await page.goto(`${server.baseUrl}#/course/c1/unit/u1?tab=practice`);
        const promptBtn = page.getByRole('button', { name: '平台已更新，點這裡載入新版' });
        await promptBtn.waitFor({ state: 'visible' });
        await page.waitForTimeout(300);
        assert.equal(servedCount, 2, '重載一次仍舊版後不可再次重載');
        const tried = await page.evaluate((k) => sessionStorage.getItem(k), AUTO_UPDATE_TRIED_KEY);
        assert.match(tried || '', /1\.17\.11->1\.17\.12/);
        assert.equal(
          await page.evaluate((k) => sessionStorage.getItem(k), AUTO_UPDATE_UPDATED_KEY),
          null,
        );

        for (const [label, scale] of [
          ['default', '1'],
          ['xlarge', '1.3'],
        ] as const) {
          await page.evaluate((s) => {
            document.documentElement.style.setProperty('--font-scale', s);
          }, scale);
          const metrics = await page.evaluate(() => {
            const btn = document.querySelector('.platform-update-action') as HTMLButtonElement | null;
            const close = document.querySelector('.platform-update-close') as HTMLButtonElement | null;
            return {
              overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
              btnH: btn?.getBoundingClientRect().height ?? 0,
              closeH: close?.getBoundingClientRect().height ?? 0,
            };
          });
          assert.equal(metrics.overflowX, false, `退回手動橫幅 ${label} 不可水平溢位`);
          assert.ok(metrics.btnH >= 44 && metrics.closeH >= 44);
          if (evidenceDir) {
            await page.screenshot({ path: path.join(evidenceDir, `fallback-390-${label}.png`) });
          }
        }
        await context.close();
      }

      // 5) sessionStorage 讀寫拋錯時不自動重載，退回手動提示
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        server.state.jsonVersion = '1.17.12';
        server.state.appVersion = '1.17.11';
        server.state.appRequests = 0;
        await page.addInitScript(() => {
          Storage.prototype.setItem = function () {
            throw new Error('QuotaExceededError');
          };
        });
        await page.goto(`${server.baseUrl}#/course/c1`);
        await page.getByRole('button', { name: '平台已更新，點這裡載入新版' }).waitFor({ state: 'visible' });
        await page.waitForTimeout(300);
        assert.equal(server.state.appRequests, 1);
        await context.close();
      }

      // 6) 所有非白名單頁面一律不重載；教師後台維持手動橫幅
      {
        const nonWhitelistRoutes = [
          '#/course/c1/unit/u1/quiz',
          '#/course/c1/unit/u1/flashcards',
          '#/course/c1/unit/u1/wrong',
          '#/course/c1/unit/u1/mixed',
          '#/course/c1/unit/u1/reflection',
          '#/course/c1/unit/u1/reading',
          '#/course/c1/quiz/q1',
          '#/attend',
          '#/login',
          '#/teacher',
          '#/preview',
        ];
        server.state.appVersion = '1.17.11';
        server.state.jsonVersion = '1.17.12';
        for (const routeHash of nonWhitelistRoutes) {
          const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          server.state.appRequests = 0;
          await page.goto(`${server.baseUrl}${routeHash}`);
          await page.getByRole('button', { name: '平台已更新，點這裡載入新版' }).waitFor({ state: 'visible' });
          await page.waitForTimeout(200);
          assert.equal(server.state.appRequests, 1, `非白名單頁 ${routeHash} 不可自動重載`);
          await context.close();
        }
      }

      // 7) 進入白名單頁面觸發檢查 + 60 秒節流 + 30 分鐘定時檢查
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.clock.install();
        let servedCount = 0;
        server.state.versionRequests = 0;
        server.state.jsonVersion = '1.17.11';
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.11' : '1.17.12';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });

        await page.goto(`${server.baseUrl}#/course/c1/unit/u1/quiz`);
        await page.clock.runFor(50);
        await waitForCount(() => server.state.versionRequests, 1);

        // 60 秒內切回單元頁：受節流保護不重發請求
        server.state.jsonVersion = '1.17.12';
        await page.getByRole('button', { name: '單元頁' }).click();
        await page.clock.runFor(50);
        assert.equal(server.state.versionRequests, 1, '60 秒內進白名單不可多發請求');
        assert.equal(servedCount, 1);

        // 切回測驗頁、快轉 61 秒再回單元頁：進入白名單主動檢查並自動更新
        await page.getByRole('button', { name: '測驗頁' }).click();
        await page.clock.runFor(61_000);
        await page.getByRole('button', { name: '單元頁' }).click();
        await page.clock.runFor(200);
        await waitForAppVersion(page, '1.17.12');
        assert.equal(servedCount, 2);

        // 在單元頁再等 30 分鐘定時檢查應再抓 1.17.13（只切 JSON 驗證抓到）
        server.state.jsonVersion = '1.17.13';
        const before30m = server.state.versionRequests;
        await page.clock.runFor(30 * 60_000 + 200);
        await waitForCount(() => Number(server.state.versionRequests > before30m), 1, '30 分鐘定時應再次檢查 version.json');
        await context.close();
      }

      // 8) 白名單頁上的安全阻擋：useUpdateProtection、對話框/設定頁、輸入框、離線、未同步作答/事件
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        let servedCount = 0;
        server.state.jsonVersion = '1.17.11';
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.11' : '1.17.12';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });

        await page.clock.install();
        await page.goto(`${server.baseUrl}#/course/c1/unit/u1?tab=practice`);
        await page.clock.runFor(50);

        // 掛上所有安全鎖：protection + dialog + settings + 輸入框 + 待同步紀錄失敗 + 單純 checkbox（不該誤解鎖，也不該無鎖時阻塞）
        await page.evaluate(() => {
          window.__pendingSyncMode = 'fail';
          window.__eventBatchFail = true;
          window.__autoUpdateTestState?.queuePendingAttempt('att-1');
          window.__autoUpdateTestState?.queueBatchEvent('evt-1');
          window.__autoUpdateTestState?.setProtection(true);
          window.__autoUpdateTestState?.setDialogOpen(true);
          window.__autoUpdateTestState?.setSettingsOpen(true);
        });
        await page.getByLabel('作答輸入').fill('正在寫心得');

        // 離線時偵測不到或不得重載
        server.state.jsonVersion = '1.17.12';
        await context.setOffline(true);
        await page.clock.runFor(61_000);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.clock.runFor(100);
        assert.equal(servedCount, 1);

        // 恢復連線並過節流後，UI 鎖仍開著：看到受保護提示但不自動重載
        await context.setOffline(false);
        await page.clock.runFor(61_000);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.clock.runFor(100);
        await page.getByRole('button', { name: '平台已更新，交卷後再載入新版' }).waitFor({ state: 'visible' });
        assert.equal(servedCount, 1, '有保護鎖時不可自動重載');

        // 解開 UI 鎖後，因為待同步失敗＋localStorage 寫入失敗僅存記憶體（volatile）：阻擋重載，並退回手動提示
        await page.evaluate(async () => {
          window.__autoUpdateTestState?.setProtection(false);
          window.__autoUpdateTestState?.setDialogOpen(false);
          window.__autoUpdateTestState?.setSettingsOpen(false);
          localStorage.setItem = () => {
            throw new Error('QuotaExceededError');
          };
          window.__autoUpdateTestState?.queueBatchEvent('evt-volatile');
          await window.__autoUpdateTestState?.submitVolatileAttempt('att-volatile', 'c1');
        });
        await page.getByLabel('作答輸入').fill('');
        await page.getByLabel('作答輸入').blur();
        await page.clock.runFor(100);
        assert.equal(servedCount, 1, 'localStorage 寫入失敗／volatile 時不可自動重載');
        await page.getByRole('button', { name: '平台已更新，點這裡載入新版' }).waitFor({ state: 'visible' });

        // 失敗後連續 20 次 DOM 變動與 focusout 不得增加 submitAttempt / pendingSync 呼叫，60 秒內 online 也不重送
        const callsAfterFail = await page.evaluate(() => ({
          sync: window.__pendingSyncCalls ?? 0,
          submit: window.__submitAttemptCalls ?? 0,
        }));
        for (let i = 0; i < 20; i++) {
          await page.getByTestId('dom-nudge').click();
        }
        await page.getByLabel('作答輸入').focus();
        await page.getByLabel('作答輸入').blur();
        await page.clock.runFor(100);
        await page.clock.runFor(5_000);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await page.clock.runFor(100);
        const callsAfter20Dom = await page.evaluate(() => ({
          sync: window.__pendingSyncCalls ?? 0,
          submit: window.__submitAttemptCalls ?? 0,
        }));
        assert.equal(callsAfter20Dom.sync, callsAfterFail.sync, '失敗後 20 次 DOM 變動與 60 秒內重連不可重試');
        assert.equal(callsAfter20Dom.submit, callsAfterFail.submit);

        // 過 60 秒冷卻＋恢復同步與本機儲存後，由 online 再試一次並重載到 1.17.12
        await page.evaluate(() => {
          delete (localStorage as Partial<Storage>).setItem;
          window.__pendingSyncMode = 'ok';
          window.__eventBatchFail = false;
        });
        await page.clock.runFor(61_000);
        await Promise.all([
          waitForAppVersion(page, '1.17.12'),
          page.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {}),
        ]);
        assert.equal(servedCount, 2);
        assert.deepEqual(
          await page.evaluate(() => JSON.parse(localStorage.getItem('pending-v1:test-user') || '[]')),
          [],
          '恢復同步並重載後，待送紀錄應已送出清空',
        );
        await context.close();
      }

      // 9) 永久被拒的作答與其他課程／其他帳號的紀錄皆不阻擋自動更新，且紀錄完整保留不刪除
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        let servedCount = 0;
        server.state.jsonVersion = '1.17.12';
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          const ver = servedCount === 1 ? '1.17.11' : '1.17.12';
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles[ver],
          });
        });
        await page.addInitScript(() => {
          window.__pendingSyncMode = 'reject';
          if (!localStorage.getItem('pending-v1:test-user')) {
            localStorage.setItem(
              'pending-v1:test-user',
              JSON.stringify([
                { id: 'att-c1-rejected', courseId: 'c1', unitId: 'u1', kind: 'quiz', mode: 'full', answers: {}, score: 0, total: 1, correct: 0, startedAt: 1, submittedAt: 2 },
                { id: 'att-other-course', courseId: 'c-other', unitId: 'u2', kind: 'quiz', mode: 'full', answers: {}, score: 0, total: 1, correct: 0, startedAt: 1, submittedAt: 2 },
              ]),
            );
            localStorage.setItem(
              'pending-v1:other-user',
              JSON.stringify([
                { id: 'att-other-user', courseId: 'c1', unitId: 'u1', kind: 'quiz', mode: 'full', answers: {}, score: 0, total: 1, correct: 0, startedAt: 1, submittedAt: 2 },
              ]),
            );
            localStorage.setItem('learning-v1:test-user:c2:u1:a1:v1', JSON.stringify([{ id: 'evt-other-course' }]));
          }
        });
        await page.goto(`${server.baseUrl}#/course/c1/unit/u1?tab=practice`);
        await waitForAppVersion(page, '1.17.12');
        assert.equal(servedCount, 2, '已確實寫入 localStorage 的被拒作答與他課／他帳號紀錄不可阻擋更新');
        const kept = await page.evaluate(() => ({
          self: JSON.parse(localStorage.getItem('pending-v1:test-user') || '[]').map((a: { id: string }) => a.id),
          otherUser: JSON.parse(localStorage.getItem('pending-v1:other-user') || '[]').map((a: { id: string }) => a.id),
          otherLearning: localStorage.getItem('learning-v1:test-user:c2:u1:a1:v1'),
        }));
        assert.deepEqual(kept.self, ['att-c1-rejected', 'att-other-course'], '被拒紀錄與他課紀錄必須保留');
        assert.deepEqual(kept.otherUser, ['att-other-user'], '他帳號紀錄必須保留');
        assert.match(kept.otherLearning || '', /evt-other-course/);
        await context.close();
      }

      // 10) saveLearningEvents 回「教材版本已更新」→ 回白名單重載 1 次（無「已更新到最新版」提示）、同課程限 1 次不迴圈
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        let servedCount = 0;
        server.state.jsonVersion = '1.17.11';
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles['1.17.11'],
          });
        });
        await page.goto(`${server.baseUrl}#/course/c1/unit/u1/reading`);
        await waitForAppVersion(page, '1.17.11');
        // 在閱讀頁收到「教材版本已更新」不可重載
        await page.evaluate(async () => {
          await window.__autoUpdateTestState?.triggerStaleMaterial('c1');
        });
        await page.waitForTimeout(200);
        assert.equal(servedCount, 1, '在非白名單閱讀頁收到教材版本已更新不可重載');

        // 回到 c1 單元頁：重載一次並保留網址，且不顯示「已更新到最新版」
        await page.evaluate(() => {
          (window as unknown as Record<string, unknown>).__preReloadMarker = true;
        });
        await page.getByRole('button', { name: '單元頁' }).click();
        await page.waitForFunction(
          () =>
            !(window as unknown as Record<string, unknown>).__preReloadMarker &&
            document.querySelector('[data-testid="bundle-version"]')?.textContent === '1.17.11',
        );
        assert.equal(servedCount, 2);
        assert.equal(await page.evaluate(() => window.location.hash), '#/course/c1/unit/u1?tab=practice');
        assert.equal(await page.locator('.platform-update-done').count(), 0, '課程過期重載不應顯示已更新到最新版');

        // 同一分頁同一課程再遇「教材版本已更新」回白名單不再重載
        await page.evaluate(() => {
          window.location.hash = '#/course/c1/unit/u1/reading';
          (window as unknown as Record<string, unknown>).__preReloadMarker = true;
        });
        await page.waitForFunction(() => document.querySelector('[data-testid="whitelist-flag"]')?.textContent === 'blocked-route');
        await page.evaluate(async () => {
          await window.__autoUpdateTestState?.triggerStaleMaterial('c1');
        });
        await page.getByRole('button', { name: '單元頁' }).click();
        await page.waitForFunction(() => document.querySelector('[data-testid="whitelist-flag"]')?.textContent === 'whitelist');
        await page.waitForTimeout(200);
        assert.equal(servedCount, 2, '同一課程過期事件同分頁只可重載 1 次');

        // 換成另一門課 c2 仍可各觸發 1 次
        await page.evaluate(async () => {
          await window.__autoUpdateTestState?.triggerStaleMaterial('c2');
          window.location.hash = '#/course/c2';
        });
        await page.waitForFunction(
          () =>
            !(window as unknown as Record<string, unknown>).__preReloadMarker &&
            document.querySelector('[data-testid="bundle-version"]')?.textContent === '1.17.11',
        );
        assert.equal(servedCount, 3);
        await context.close();
      }

      // 11) 頁面載入超過 6 小時從背景切回白名單重載 1 次（無「已更新到最新版」提示），且每 6 小時最多 1 次不迴圈
      {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.clock.install({ time: 1_700_000_000_000 });
        let servedCount = 0;
        server.state.jsonVersion = '1.17.11';
        await page.route('**/app.js', async (route) => {
          servedCount += 1;
          await route.fulfill({
            status: 200,
            contentType: 'application/javascript; charset=utf-8',
            body: bundles['1.17.11'],
          });
        });
        await page.goto(`${server.baseUrl}#/course/c1/unit/u1?tab=practice`);
        await page.clock.runFor(50);
        assert.equal(servedCount, 1);

        // 未滿 6 小時從背景切回：不重載
        await page.clock.fastForward(5 * 60 * 60_000);
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: false, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.clock.runFor(100);
        assert.equal(servedCount, 1, '未滿 6 小時不應重載');

        // 超過 6 小時但未切背景回來：不主動重載
        await page.clock.fastForward(61 * 60_000);
        await page.clock.runFor(100);
        assert.equal(servedCount, 1, '超過 6 小時未從背景切回前不可直接重載');

        // 從背景切回白名單：重載一次且不顯示「已更新到最新版」
        await Promise.all([
          page.waitForNavigation(),
          page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
          }),
        ]);
        await page.clock.runFor(50);
        await waitForAppVersion(page, '1.17.11');
        assert.equal(servedCount, 2);
        assert.equal(await page.locator('.platform-update-done').count(), 0, '逾時重載不應顯示已更新到最新版');

        // 6 小時內再切背景回來（例如 1 小時後）：不可重複重載
        await page.clock.fastForward(60 * 60_000);
        await page.evaluate(() => {
          Object.defineProperty(document, 'hidden', { value: false, configurable: true });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await page.clock.runFor(100);
        assert.equal(servedCount, 2, '6 小時內不可再次重載');

        // 再滿 6 小時從背景切回：允許下一個 6 小時重載一次
        await page.clock.fastForward(5 * 60 * 60_000 + 60_000);
        await Promise.all([
          page.waitForNavigation(),
          page.evaluate(() => {
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
          }),
        ]);
        await page.clock.runFor(50);
        assert.equal(servedCount, 3);
        await context.close();
      }
    } finally {
      await server.close();
      await browser.close();
    }
  },
);
