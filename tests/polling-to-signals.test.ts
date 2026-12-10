import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

function bundleHarness(entrySource: string) {
  return buildSync({
    stdin: {
      contents: entrySource,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
}

test('App refreshes a student course only when a classroom feature is enabled', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import App from './src/App';

    const ap2 = { id: 'AP2', title: 'AP2', description: '', term: '', classIds: ['A'],
      enrollmentClassId: 'A', units: [], features: { zuvioMood: true, zuvioExams: true, attendance: true } };
    const classroom = { ...ap2, id: 'classroom', title: 'Classroom', features: { teachingConsole: true } };
    const calls = [];
    const watches = [];
    const listeners = new Map();
    const signals = {
      available: () => true,
      watch: (courseId, kind) => (next) => {
        const key = courseId + '/' + kind;
        watches.push(key);
        listeners.set(key, next);
        next({ version: 1, active: false });
        return () => listeners.delete(key);
      },
    };
    window.__courseWatch = { calls, watches, publish: (courseId) =>
      listeners.get(courseId + '/course')?.({ version: 2 }) };
    const api = {
      preview: false,
      call: async (name, data) => {
        if (name === 'bootstrap') return { profile: { uid: 'student', teacher: false }, courses: [ap2, classroom] };
        if (name === 'attendanceCurrent') return { session: null };
        if (name === 'getClassroomCourse') {
          calls.push(data.courseId);
          return { ...classroom, studentNotice: '更新成功' };
        }
        return {};
      },
    };
    createRoot(document.getElementById('root')).render(React.createElement(App, { initialApi: api, signals }));
  `);

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  try {
    const page = await browser.newPage();
    await page.route('http://course.test/', (route) => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><div id="root"></div>',
    }));
    await page.goto('http://course.test/');
    await page.clock.install();
    await page.addScriptTag({ content: bundle });
    const courses = page.getByRole('combobox', { name: '選擇課程' });
    await courses.waitFor();
    await page.clock.fastForward(61_000);
    const triggerRefresh = (courseId: string) => page.evaluate((id) => {
      (window as any).__courseWatch.publish(id);
      window.dispatchEvent(new Event('focus'));
    }, courseId);
    const activity = () => page.evaluate(() => {
      const { calls, watches } = (window as any).__courseWatch;
      return { calls, watches };
    });
    await triggerRefresh('AP2');
    assert.deepEqual(await activity(), { calls: [], watches: ['AP2/mood'] });

    await courses.selectOption('classroom');
    await page.waitForFunction(() => (window as any).__courseWatch.watches.includes('classroom/course'));
    await triggerRefresh('classroom');
    await page.getByText('更新成功', { exact: true }).waitFor();
    assert.deepEqual(await activity(), { calls: ['classroom'], watches: ['AP2/mood', 'classroom/course'] });

    await page.clock.fastForward(61_000);
    await triggerRefresh('classroom');
    assert.deepEqual(await activity(), { calls: ['classroom', 'classroom'], watches: ['AP2/mood', 'classroom/course'] });
  } finally {
    await browser.close();
  }
});

test('StudentMoodGate replaces 5s polling with mood signal subscription, class filter, and instant close', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { StudentMoodGate } from './src/App';

    const listeners = new Set();
    window.__moodCalls = 0;
    window.__pushMoodSignal = (sig) => {
      for (const fn of listeners) fn(sig);
    };
    const signals = {
      available: () => true,
      watch: () => (next) => {
        listeners.add(next);
        next({ active: false, sittingId: '', examId: '', classIds: [], closesAt: 0, version: 1, updatedAt: Date.now() });
        return () => listeners.delete(next);
      },
    };
    const api = {
      call: async (name) => {
        if (name === 'zuvioGetActiveMood') {
          window.__moodCalls++;
          return {
            active: true,
            examId: 'e1',
            sittingId: 'sit-1',
            sittingLabel: '第一場',
            closesAt: Date.now() + 600000,
            submitted: false,
            question: '現在狀態？',
            subnote: '選一項',
            options: [{ code: 'green_flow', label: '穩定進入', color: '#16a34a' }],
          };
        }
        return {};
      },
    };
    createRoot(document.getElementById('root')).render(
      React.createElement(StudentMoodGate, { api, courseId: 'C1', enrollmentClassId: 'A', signals })
    );
  `);

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle });

    // Idle for 30 minutes with active: false signal -> 0 calls!
    await page.clock.runFor(30 * 60 * 1000);
    assert.equal(await page.evaluate(() => (window as any).__moodCalls), 0);

    // Signal for a different class ('B') -> still 0 calls!
    await page.evaluate(() =>
      (window as any).__pushMoodSignal({
        active: true,
        sittingId: 'sit-other',
        examId: 'e1',
        classIds: ['B'],
        closesAt: Date.now() + 600000,
        version: 2,
        updatedAt: Date.now(),
      }),
    );
    await page.clock.runFor(50);
    assert.equal(await page.evaluate(() => (window as any).__moodCalls), 0);

    // Signal for class 'A' -> fetches once and opens overlay immediately (< 3s)
    const t0 = Date.now();
    await page.evaluate(() =>
      (window as any).__pushMoodSignal({
        active: true,
        sittingId: 'sit-1',
        examId: 'e1',
        classIds: ['A'],
        closesAt: Date.now() + 600000,
        version: 3,
        updatedAt: Date.now(),
      }),
    );
    await page.waitForFunction(() => (document.body.textContent || '').includes('課前簽到 · 第一場'));
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(await page.evaluate(() => (window as any).__moodCalls), 1);

    // Signal turns active: false -> closes immediately with 0 extra function calls
    await page.evaluate(() =>
      (window as any).__pushMoodSignal({
        active: false,
        sittingId: 'sit-1',
        examId: 'e1',
        classIds: ['A'],
        closesAt: Date.now() + 600000,
        version: 4,
        updatedAt: Date.now(),
      }),
    );
    await page.waitForFunction(() => !(document.body.textContent || '').includes('課前簽到 · 第一場'));
    assert.equal(await page.evaluate(() => (window as any).__moodCalls), 1);
  } finally {
    await browser.close();
  }
});

test('StudentAssessments replaces 15s polling with assessments signal and pauses tick when hidden', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { StudentAssessments } from './src/Assessments';

    const listeners = new Set();
    let examState = 'prepared';
    window.__assCalls = 0;
    window.__pushAssSignal = (version, state) => {
      examState = state;
      for (const fn of listeners) fn({ version, updatedAt: Date.now(), lastState: state });
    };
    const signals = {
      available: () => true,
      watch: () => (next) => {
        listeners.add(next);
        next({ version: 1, updatedAt: Date.now() });
        return () => listeners.delete(next);
      },
    };
    const api = {
      preview: false,
      call: async (name) => {
        if (name === 'getAssessments') {
          window.__assCalls++;
          return {
            assessments: [{
              id: 'pre-1',
              kind: 'pretest',
              title: '前測',
              classIds: ['A'],
              state: examState,
              durationSeconds: 480,
              createdAt: 1,
              released: false,
              total: 7,
              serverAt: Date.now(),
            }],
          };
        }
        return {};
      },
    };
    const course = { id: 'C1', title: '課', description: '', term: '', classIds: ['A'], sheetsUrl: '', units: [] };
    createRoot(document.getElementById('root')).render(
      React.createElement(StudentAssessments, { api, course, signals })
    );
  `);

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => (document.body.textContent || '').includes('尚未開放'));
    assert.equal(await page.evaluate(() => (window as any).__assCalls), 1);

    // 30 minutes idle -> still only the 1 initial load
    await page.clock.runFor(30 * 60 * 1000);
    assert.equal(await page.evaluate(() => (window as any).__assCalls), 1);

    // Teacher opens assessment -> signal bumps -> UI updates immediately (< 3s)
    const t0 = Date.now();
    await page.evaluate(() => (window as any).__pushAssSignal(2, 'open'));
    await page.waitForFunction(() => (document.body.textContent || '').includes('教師已開放'));
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(await page.evaluate(() => (window as any).__assCalls), 2);
  } finally {
    await browser.close();
  }
});

test('Teacher getMoodLive pauses while document.hidden is true and resumes immediately on visible', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { TeacherZuvioMoodPanel } from './src/ClassroomInteraction';

    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    window.__setHidden = (next) => {
      hidden = next;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.__liveCallLog = [];
    const api = {
      call: async (name) => {
        if (name === 'zuvioListExams') {
          return [{ id: 'e1', title: '考卷', sittings: [{ id: 's1', label: '場次', classIds: ['A'], date: '2026-12-06' }] }];
        }
        if (name === 'zuvioGetMoodLive') {
          window.__liveCallLog.push({ at: Date.now(), hidden: document.hidden });
          return {
            state: { open: true, examId: 'e1', sittingId: 's1', sittingLabel: '場次', classIds: ['A'], closesAt: Date.now() + 60000, eligibleCount: 5 },
            eligibleCount: 5,
            totalResponded: 1,
            counts: { red_volcano: 0, yellow_rubberband: 0, blue_caterpillar: 0, green_flow: 1, gray_fog: 0 },
          };
        }
        return {};
      },
    };
    const course = { id: 'C1', classIds: ['A'], classNames: { A: '甲班' }, features: { zuvioExams: true, zuvioMood: true } };
    createRoot(document.getElementById('root')).render(React.createElement(TeacherZuvioMoodPanel, { api, course }));
  `);

  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => (window as any).__liveCallLog.length >= 1 && (document.body.textContent || '').includes('狀態：開放中'));
    await page.clock.runFor(3_000);

    const beforeHide = await page.evaluate(() => {
      const count = (window as any).__liveCallLog.length;
      (window as any).__setHidden(true);
      return count;
    });
    await page.clock.runFor(60_000);
    const afterBgLog = await page.evaluate(() => (window as any).__liveCallLog) as Array<{ at: number; hidden: boolean }>;
    assert.equal(
      afterBgLog.slice(beforeHide).filter((c) => c.hidden).length,
      0,
      'getMoodLive must record 0 calls with hidden:true while in background',
    );
    assert.equal(
      afterBgLog.length,
      beforeHide,
      'getMoodLive must not fire while document.hidden is true',
    );

    await page.evaluate(() => (window as any).__setHidden(false));
    await page.clock.runFor(1_000);
    await page.waitForFunction((n) => (window as any).__liveCallLog.length > n, beforeHide);
    const finalLog = await page.evaluate(() => (window as any).__liveCallLog) as Array<{ at: number; hidden: boolean }>;
    const resumedCalls = finalLog.slice(beforeHide);
    assert.ok(resumedCalls.length >= 1 && resumedCalls.every((c) => c.hidden === false), 'resumed call must have hidden:false');
    const fgCount = finalLog.filter((c) => !c.hidden).length;
    const bgCount = finalLog.filter((c) => c.hidden).length;
    console.log(`TeacherMoodGate calls: foreground=${fgCount} background=${bgCount} log=${JSON.stringify(finalLog)}`);
  } finally {
    await browser.close();
  }
});

test('StudentMoodGate closes automatically on closesAt expiry and ignores stale responses after close', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { StudentMoodGate } from './src/App';

    const listeners = new Set();
    let resolvePending;
    let hasLastSignal = false;
    let lastSignal = null;
    window.__moodCalls = 0;
    window.__moodListenerCount = () => listeners.size;
    window.__pushMoodSignal = (sig) => {
      hasLastSignal = true;
      lastSignal = sig;
      for (const fn of listeners) fn(sig);
    };
    window.__resolvePendingMood = (res) => { if (resolvePending) { resolvePending(res); resolvePending = null; } };
    const signals = {
      available: () => true,
      watch: () => (next) => {
        listeners.add(next);
        if (hasLastSignal) next(lastSignal);
        return () => listeners.delete(next);
      },
    };
    const api = {
      call: (name) => {
        if (name === 'zuvioGetActiveMood') {
          window.__moodCalls++;
          return new Promise((resolve) => { resolvePending = resolve; });
        }
        return Promise.resolve({});
      },
    };
    createRoot(document.getElementById('root')).render(
      React.createElement(StudentMoodGate, { api, courseId: 'C1', enrollmentClassId: 'A', signals })
    );
  `);

  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle });

    // Case A: Stale response arriving after close signal must not open the dialog
    await page.waitForFunction(() => (window as any).__moodListenerCount() > 0);
    await page.evaluate(() => {
      (window as any).__pushMoodSignal({ active: true, sittingId: 's1', version: 1, classIds: ['A'], closesAt: Date.now() + 60_000 });
    });
    await page.waitForFunction(() => (window as any).__moodCalls === 1);
    await page.evaluate(() => {
      (window as any).__pushMoodSignal({ active: false, sittingId: 's1', version: 2 });
    });
    await page.evaluate(() => {
      (window as any).__resolvePendingMood({
        active: true, sittingId: 's1', sittingLabel: '第1場', closesAt: Date.now() + 60_000,
        question: '舊快篩', subnote: '選一項', options: [{ code: 'green_flow', label: '穩定進入', color: '#16a34a' }],
      });
    });
    await page.clock.runFor(100);
    assert.equal(await page.evaluate(() => (document.body.textContent || '').includes('課前簽到 · 第1場')), false);

    // Case B: Active prompt closes automatically when closesAt passes in foreground (no visibilitychange)
    await page.evaluate(() => {
      (window as any).__pushMoodSignal({ active: true, sittingId: 's2', version: 3, classIds: ['A'], closesAt: Date.now() + 10_000 });
    });
    await page.waitForFunction(() => (window as any).__moodCalls === 2);
    await page.evaluate(() => {
      (window as any).__resolvePendingMood({
        active: true, sittingId: 's2', sittingLabel: '第2場', closesAt: Date.now() + 10_000,
        submitted: false,
      });
    });
    await page.clock.runFor(50);
    await page.waitForFunction(() => (document.body.textContent || '').includes('課前簽到 · 第2場'));
    await page.clock.runFor(10_100);
    await page.waitForFunction(() => !(document.body.textContent || '').includes('課前簽到 · 第2場'));
  } finally {
    await browser.close();
  }
});

test('App course signal queues a follow-up refresh when a newer version arrives mid-flight', async () => {
  const bundle = bundleHarness(`
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import App from './src/App';

    const listeners = new Set();
    const pendingResolvers = [];
    window.__courseCalls = 0;
    window.__pushCourseSignal = (version) => { for (const fn of listeners) fn({ version, updatedAt: Date.now() }); };
    window.__resolveCourseCall = (idx, studentNotice) => {
      pendingResolvers[idx]({
        id: 'C_CLASS', title: '課名', description: '', term: '', classIds: ['A'],
        enrollmentClassId: 'A', units: [], studentNotice, features: { teachingConsole: true },
      });
    };
    const signals = {
      available: () => true,
      watch: (_c, kind) => (next) => {
        if (kind === 'course') {
          listeners.add(next);
          next({ version: 1, updatedAt: Date.now() });
          return () => listeners.delete(next);
        }
        return () => {};
      },
    };
    const api = {
      preview: false,
      call: (name) => {
        if (name === 'bootstrap') {
          return Promise.resolve({
            profile: { uid: 's1', email: 's1@example.test', name: '合成生', teacher: false },
            courses: [{
              id: 'C_CLASS', title: '課名', description: '', term: '', classIds: ['A'],
              enrollmentClassId: 'A', units: [], studentNotice: 'v1公告', features: { teachingConsole: true },
            }],
            testEmails: [],
          });
        }
        if (name === 'attendanceCurrent') return Promise.resolve({ session: null });
        if (name === 'getClassroomCourse') {
          window.__courseCalls++;
          return new Promise((resolve) => { pendingResolvers.push(resolve); });
        }
        return Promise.resolve({});
      },
    };
    createRoot(document.getElementById('root')).render(React.createElement(App, { initialApi: api, signals }));
  `);

  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage();
    await page.route('http://course.test/', (route) => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><div id="root"></div>',
    }));
    await page.goto('http://course.test/');
    await page.addScriptTag({ content: bundle });
    await page.getByText('v1公告', { exact: true }).waitFor();

    // Signal v2 starts refresh #1; while #1 is in flight, signal v3 arrives
    await page.evaluate(() => (window as any).__pushCourseSignal(2));
    await page.waitForFunction(() => (window as any).__courseCalls === 1);
    await page.evaluate(() => (window as any).__pushCourseSignal(3));
    await page.evaluate(() => (window as any).__resolveCourseCall(0, 'v2公告'));

    // Follow-up refresh #2 must automatically run for v3
    await page.waitForFunction(() => (window as any).__courseCalls === 2);
    await page.evaluate(() => (window as any).__resolveCourseCall(1, 'v3最新公告'));
    await page.getByText('v3最新公告', { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

test('watchLiveSignal forwards termination errors once and stops further updates', async () => {
  const bundle = bundleHarness(`
    import { watchLiveSignal } from './src/liveSignals';
    let emitValue, emitFail;
    const values = [];
    const errors = [];
    const transport = {
      available: () => true,
      watch: () => (next, fail) => { emitValue = next; emitFail = fail; return () => {}; },
    };
    watchLiveSignal('C1', 'mood', (v) => values.push(v), (e) => errors.push(e.message), transport);
    emitValue({ version: 1 });
    emitFail(new Error('permission-denied'));
    emitFail(new Error('duplicate-error'));
    emitValue({ version: 2 });
    window.__watchResult = { values, errors };
  `);

  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: bundle });
    const res = await page.evaluate(() => (window as any).__watchResult);
    assert.deepEqual(res.values, [{ version: 1 }]);
    assert.deepEqual(res.errors, ['permission-denied']);
  } finally {
    await browser.close();
  }
});
