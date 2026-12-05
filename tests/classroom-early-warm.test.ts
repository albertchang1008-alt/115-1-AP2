import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium, type Page } from 'playwright';
import type { API } from '../src/service';
import {
  CLASSROOM_WARM_CALLABLES,
  CLASS_WARM_INTERVAL_MS,
  TEACHER_WARM_INTERVAL_MS,
  startClassroomWarmup,
  warmCallables,
} from '../src/warmCallables';

const EXPECTED_CALLABLES = [
  'attendanceSessions',
  'attendanceStart',
  'attendanceLive',
  'attendanceCheckIn',
  'zuvioListExams',
  'quizTeacherGet',
  'quizControl',
  'quizGet',
  'quizStart',
  'quizSave',
];

function mockDocument(initialState: DocumentVisibilityState = 'visible') {
  let state: DocumentVisibilityState = initialState;
  const listeners = new Set<() => void>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() {
        return state;
      },
      addEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') listeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') listeners.delete(fn);
      },
    },
  });
  return {
    setState(next: DocumentVisibilityState) {
      state = next;
      for (const fn of [...listeners]) fn();
    },
    listenerCount: () => listeners.size,
    restore() {
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
    },
  };
}

test('warmCallables：預熱 10 支函式、預覽不預熱、班級 5 分鐘節流不重複', () => {
  assert.deepEqual([...CLASSROOM_WARM_CALLABLES], EXPECTED_CALLABLES);

  const calls: { name: string; data: unknown; at: number }[] = [];
  let now = 10_000;
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    const previewApi: API = {
      preview: true,
      async call<T>(name: string, data?: unknown): Promise<T> {
        calls.push({ name, data, at: now });
        return { ok: true } as T;
      },
    };
    warmCallables(previewApi, 'teacher-dashboard', CLASSROOM_WARM_CALLABLES, TEACHER_WARM_INTERVAL_MS);
    assert.equal(calls.length, 0, '預覽模式不應預熱');

    const teacherApi: API = {
      preview: false,
      async call<T>(name: string, data?: unknown): Promise<T> {
        calls.push({ name, data, at: now });
        return { ok: true } as T;
      },
    };
    warmCallables(teacherApi, 'teacher-dashboard', CLASSROOM_WARM_CALLABLES, TEACHER_WARM_INTERVAL_MS);
    assert.deepEqual(
      calls.map((c) => c.name),
      EXPECTED_CALLABLES,
    );
    assert.ok(calls.every((c) => JSON.stringify(c.data) === JSON.stringify({ warm: true })));

    // 進班級現有預熱在 5 分鐘內不重複送出已被預熱的函式，且略過不影響滿 5 分鐘後進班預熱
    now += 30_000;
    warmCallables(teacherApi, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
    warmCallables(teacherApi, 'quiz-class', ['quizTeacherGet', 'quizControl', 'quizGet', 'quizStart', 'quizSave']);
    assert.equal(calls.length, 10);
    now += CLASS_WARM_INTERVAL_MS - 30_000;
    warmCallables(teacherApi, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
    assert.equal(calls.length, 13, '滿 5 分鐘進班級仍可預熱點名 3 支');

    // 獨立測試進班級 5 分鐘節流
    const classOnlyApi: API = {
      preview: false,
      async call<T>(name: string, data?: unknown): Promise<T> {
        calls.push({ name, data, at: now });
        return { ok: true } as T;
      },
    };
    const base = calls.length;
    warmCallables(classOnlyApi, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
    assert.equal(calls.length, base + 3);
    now += CLASS_WARM_INTERVAL_MS - 1;
    warmCallables(classOnlyApi, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
    assert.equal(calls.length, base + 3, '5 分鐘內不重複預熱進班級函式');
    now += 1;
    warmCallables(classOnlyApi, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
    assert.equal(calls.length, base + 6, '超過 5 分鐘可再次預熱進班級函式');
  } finally {
    Date.now = originalNow;
  }
});

test('startClassroomWarmup：可見每 8 分鐘重熱、8 分鐘內不重複、隱藏暫停、回可見逾時補發', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const doc = mockDocument('visible');
  t.after(() => doc.restore());

  const calls: { name: string; at: number }[] = [];
  const api: API = {
    preview: false,
    async call<T>(name: string, data?: unknown): Promise<T> {
      assert.deepEqual(data, { warm: true });
      calls.push({ name, at: Date.now() });
      return { ok: true } as T;
    },
  };

  const stop = startClassroomWarmup(api);
  t.after(stop);
  assert.equal(calls.length, 10, '載入立即預熱 10 支各一次');

  // 8 分鐘內不重複
  t.mock.timers.tick(TEACHER_WARM_INTERVAL_MS - 1);
  assert.equal(calls.length, 10);

  // 到 8 分鐘重熱一次
  t.mock.timers.tick(1);
  assert.equal(calls.length, 20);

  // 隱藏後切回未滿 8 分鐘：不觸發，直到滿 8 分鐘才發
  t.mock.timers.tick(2 * 60_000);
  doc.setState('hidden');
  t.mock.timers.tick(3 * 60_000);
  doc.setState('visible');
  assert.equal(calls.length, 20, '8 分鐘內回可見不重複預熱');
  t.mock.timers.tick(3 * 60_000 - 1);
  assert.equal(calls.length, 20);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 30, '補完剩餘時間後於第 8 分鐘準時預熱');

  // 隱藏超過 8 分鐘：隱藏期間不發，回可見立刻補一次
  t.mock.timers.tick(1 * 60_000);
  doc.setState('hidden');
  t.mock.timers.tick(12 * 60_000);
  assert.equal(calls.length, 30, '分頁隱藏期間暫停，不送預熱');
  doc.setState('visible');
  assert.equal(calls.length, 40, '回到可見超過 8 分鐘立刻補一次');

  // 下一次仍依 8 分鐘週期觸發
  t.mock.timers.tick(TEACHER_WARM_INTERVAL_MS);
  assert.equal(calls.length, 50);

  stop();
  assert.equal(doc.listenerCount(), 0);
  t.mock.timers.tick(TEACHER_WARM_INTERVAL_MS * 2);
  assert.equal(calls.length, 50, '停止後不再觸發');
});

test('交錯時序（持續可見）：第 5 分鐘進班預熱後，第 8 分鐘後台仍送齊 10 支，間隔不逾 8 分鐘', (t) => {
  const minute = 60_000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const doc = mockDocument('visible');
  t.after(() => doc.restore());

  const calls: { name: string; minute: number }[] = [];
  const api: API = {
    preview: false,
    async call<T>(name: string, data?: unknown): Promise<T> {
      assert.deepEqual(data, { warm: true });
      calls.push({ name, minute: Date.now() / minute });
      return { ok: true } as T;
    },
  };

  t.after(startClassroomWarmup(api));
  t.mock.timers.tick(5 * minute);
  warmCallables(api, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
  warmCallables(api, 'quiz-class', ['quizTeacherGet', 'quizControl', 'quizGet', 'quizStart', 'quizSave']);
  t.mock.timers.tick(3 * minute);
  t.mock.timers.tick(8 * minute);

  const byMinute = new Map<number, string[]>();
  for (const c of calls) {
    byMinute.set(c.minute, [...(byMinute.get(c.minute) || []), c.name]);
  }
  assert.deepEqual(byMinute.get(0), EXPECTED_CALLABLES);
  assert.equal(byMinute.get(5)?.length, 8);
  assert.deepEqual(byMinute.get(8), EXPECTED_CALLABLES, '第 8 分鐘不得因第 5 分鐘進班預熱而漏發');
  assert.deepEqual(byMinute.get(16), EXPECTED_CALLABLES);
  for (const name of EXPECTED_CALLABLES) {
    const times = calls.filter((c) => c.name === name).map((c) => c.minute);
    const maxGap = Math.max(...times.slice(1).map((m, i) => m - times[i]));
    assert.ok(maxGap <= 8, `${name} 最大間隔 ${maxGap} 分鐘（應 <= 8）：${times.join(', ')}`);
  }
});

test('交錯時序（隱藏後切回）：第 5 分鐘進班預熱、6–10 分鐘隱藏，切回可見立即補齊 10 支', (t) => {
  const minute = 60_000;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const doc = mockDocument('visible');
  t.after(() => doc.restore());

  const calls: { name: string; minute: number }[] = [];
  const api: API = {
    preview: false,
    async call<T>(name: string, data?: unknown): Promise<T> {
      assert.deepEqual(data, { warm: true });
      calls.push({ name, minute: Date.now() / minute });
      return { ok: true } as T;
    },
  };

  t.after(startClassroomWarmup(api));
  t.mock.timers.tick(5 * minute);
  warmCallables(api, 'attendance-class', ['attendanceStart', 'attendanceLive', 'attendanceCheckIn']);
  t.mock.timers.tick(1 * minute);
  doc.setState('hidden');
  t.mock.timers.tick(4 * minute);
  assert.deepEqual(calls.filter((c) => c.minute > 5), [], '隱藏期間不應發送');
  doc.setState('visible');
  t.mock.timers.tick(8 * minute);

  const at10 = calls.filter((c) => c.minute === 10).map((c) => c.name);
  assert.deepEqual(at10, EXPECTED_CALLABLES, '切回可見逾 8 分鐘應立即補齊全部 10 支');
  const starts = calls.filter((c) => c.name === 'attendanceStart').map((c) => c.minute);
  assert.deepEqual(starts, [0, 5, 10, 18]);
});

const appFixtureBundle = buildSync({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import App from './src/App';
      import { memoryApi, sampleCourse } from './src/service';

      let visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibility,
      });

      const params = new URLSearchParams(location.search);
      const mode = params.get('mode') || 'teacher';
      const warmCalls: { name: string; at: number; data: unknown }[] = [];

      const course = sampleCourse();
      course.features = { attendance: true, zuvioExams: true };
      const teacherProfile = {
        uid: 'teacher-1',
        email: 'teacher@ctcn.edu.tw',
        name: '測試教師',
        studentId: '',
        classId: 'example-class',
        teacher: true,
        enabled: true,
      };
      const studentProfile = {
        ...teacherProfile,
        uid: 'student-1',
        email: 'student@ctcn.edu.tw',
        name: '測試學生',
        studentId: '115001',
        teacher: false,
      };

      const makeApi = (preview: boolean, profile: typeof teacherProfile | null) => ({
        preview,
        async call(name: string, data: Record<string, unknown> = {}) {
          if (data?.warm === true) {
            warmCalls.push({ name, at: Date.now(), data });
            return { ok: true };
          }
          if (name === 'bootstrap') {
            if (!profile) throw new Error('尚未登入');
            return { profile, courses: [course], testEmails: [] };
          }
          if (name === 'getReports') return { rows: [], next: null, job: { updatedAt: null } };
          if (name === 'attendanceClassCards') {
            return { classes: [{ classId: 'example-class', name: '示範班', test: false }], active: null, now: Date.now() };
          }
          if (name === 'attendanceSessions') return { sessions: [], deleted: [], open: null };
          if (name === 'zuvioClassDirectory') {
            return [{ classId: 'example-class', name: '示範班', test: false }];
          }
          if (name === 'zuvioListExams') return [];
          if (name === 'getPublished') return course;
          if (name === 'getProgress') return { units: {}, activities: {} };
          if (name === 'getMyReflection') return { response: null };
          if (name === 'attendanceCurrent') return { active: null, now: Date.now() };
          return { ok: true };
        },
      });

      const api = mode === 'preview'
        ? memoryApi(course)
        : mode === 'student'
          ? makeApi(false, studentProfile)
          : mode === 'unauth'
            ? makeApi(false, null)
            : makeApi(false, teacherProfile);

      if (mode === 'preview') {
        const rawCall = api.call.bind(api);
        api.call = async (name: string, data?: Record<string, unknown>) => {
          if (data?.warm === true) warmCalls.push({ name, at: Date.now(), data });
          return rawCall(name, data);
        };
      }

      (window as any).__earlyWarmTest = {
        warmCalls,
        setHidden(hidden: boolean) {
          visibility = hidden ? 'hidden' : 'visible';
          document.dispatchEvent(new Event('visibilitychange'));
        },
      };

      createRoot(document.getElementById('root')!).render(<App initialApi={api} />);
    `,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
}).outputFiles[0].text;

type WarmRecord = { name: string; at: number; data: unknown };
const readWarmCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { __earlyWarmTest: { warmCalls: WarmRecord[] } }).__earlyWarmTest.warmCalls);

test('教師後台整合測試：載入即預熱 10 支、切頁不重發、可見 8 分鐘重熱、隱藏暫停與回可見補發；學生／預覽／未登入不預熱', async (t) => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : undefined);
  t.after(() => browser.close());

  const openMode = async (
    mode: 'teacher' | 'student' | 'preview' | 'unauth',
    check: (page: Page) => Promise<void>,
    hash = '',
  ) => {
    const page = await browser.newPage();
    try {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.clock.install({ time: new Date('2026-12-04T02:00:00Z') });
      await page.route('http://early-warm.test/**', (route) => {
        if (route.request().url().endsWith('/app.js')) {
          return route.fulfill({ contentType: 'text/javascript', body: appFixtureBundle });
        }
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html lang="zh-Hant"><div id="root"></div><script src="/app.js"></script></html>',
        });
      });
      await page.goto(`http://early-warm.test/?mode=${mode}${hash}`);
      await page.clock.runFor(50);
      await check(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  };

  await t.test('教師登入載入立即預熱 10 支，切分頁與進班級不重複，8 分鐘／隱藏恢復正確', () =>
    openMode('teacher', async (page) => {
      await page.getByText('今天，從學習現況開始。').waitFor();
      const first = await readWarmCalls(page);
      assert.deepEqual(
        first.map((c) => c.name),
        EXPECTED_CALLABLES,
      );

      // 切換不同後台分頁與進入班級，不觸發重複預熱
      await page.getByRole('button', { name: '點名' }).click();
      await page.clock.runFor(50);
      await page.getByRole('button', { name: '示範班' }).click();
      await page.clock.runFor(50);
      await page.getByRole('button', { name: '試務中心' }).click();
      await page.clock.runFor(50);
      await page.getByRole('button', { name: '示範班' }).click();
      await page.clock.runFor(50);
      await page.getByRole('button', { name: '課程與教材' }).click();
      await page.clock.runFor(50);
      assert.equal((await readWarmCalls(page)).length, 10, '切頁與 5 分鐘內進班級不應重複預熱');

      // 8 分鐘內不重發
      await page.clock.runFor(TEACHER_WARM_INTERVAL_MS - 5000);
      assert.equal((await readWarmCalls(page)).length, 10);

      // 滿 8 分鐘重熱一次
      await page.clock.runFor(5000);
      assert.equal((await readWarmCalls(page)).length, 20);

      // 隱藏時暫停，超過 8 分鐘都不發；回可見立刻補一次
      await page.evaluate(() => (window as unknown as { __earlyWarmTest: { setHidden: (h: boolean) => void } }).__earlyWarmTest.setHidden(true));
      await page.clock.runFor(10 * 60_000);
      assert.equal((await readWarmCalls(page)).length, 20, '分頁隱藏時應暫停預熱');
      await page.evaluate(() => (window as unknown as { __earlyWarmTest: { setHidden: (h: boolean) => void } }).__earlyWarmTest.setHidden(false));
      await page.clock.runFor(10);
      assert.equal((await readWarmCalls(page)).length, 30, '回到可見逾 8 分鐘應立刻補發');

      // 短時間內切換隱藏／可見不觸發
      await page.clock.runFor(60_000);
      await page.evaluate(() => (window as unknown as { __earlyWarmTest: { setHidden: (h: boolean) => void } }).__earlyWarmTest.setHidden(true));
      await page.clock.runFor(60_000);
      await page.evaluate(() => (window as unknown as { __earlyWarmTest: { setHidden: (h: boolean) => void } }).__earlyWarmTest.setHidden(false));
      await page.clock.runFor(10);
      assert.equal((await readWarmCalls(page)).length, 30, '未滿 8 分鐘切回可見不應觸發');

      // 進入預覽前台暫停背景預熱；逾 8 分鐘返回後台立刻補發
      await page.getByRole('button', { name: '教學總覽' }).click();
      await page.clock.runFor(50);
      await page.getByRole('button', { name: '預覽前台' }).click();
      await page.getByText('教師預覽，不計入紀錄').waitFor();
      await page.clock.runFor(10 * 60_000);
      assert.equal((await readWarmCalls(page)).length, 30, '教師預覽前台期間不應發預熱');
      await page.getByRole('button', { name: '返回教師後台' }).click();
      await page.clock.runFor(50);
      assert.equal((await readWarmCalls(page)).length, 40, '結束預覽返回後台逾 8 分鐘應補發');
    }));

  await t.test('學生身分不預熱', () =>
    openMode('student', async (page) => {
      await page.clock.runFor(TEACHER_WARM_INTERVAL_MS + 1000);
      assert.deepEqual(await readWarmCalls(page), []);
    }));

  await t.test('預覽模式（操作示例）不預熱', () =>
    openMode('preview', async (page) => {
      await page.getByText('這是操作示例').waitFor();
      await page.clock.runFor(TEACHER_WARM_INTERVAL_MS + 1000);
      assert.deepEqual(await readWarmCalls(page), []);
    }));

  await t.test('未登入不預熱', () =>
    openMode('unauth', async (page) => {
      await page.getByRole('button', { name: /使用 Google 帳號登入/ }).waitFor();
      await page.clock.runFor(TEACHER_WARM_INTERVAL_MS + 1000);
      assert.deepEqual(await readWarmCalls(page), []);
    }));

  await t.test('有效簽到連結 #/attend?c=… 不預熱', () =>
    openMode(
      'teacher',
      async (page) => {
        await page.clock.runFor(TEACHER_WARM_INTERVAL_MS + 1000);
        assert.deepEqual(await readWarmCalls(page), []);
      },
      '#/attend?c=example-course',
    ));

  await t.test('缺少課程參數的裸 #/attend 亦不預熱', () =>
    openMode(
      'teacher',
      async (page) => {
        await page.clock.runFor(TEACHER_WARM_INTERVAL_MS + 1000);
        assert.deepEqual(await readWarmCalls(page), []);
      },
      '#/attend',
    ));
});
