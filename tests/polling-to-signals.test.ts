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
    window.__liveCalls = 0;
    const api = {
      call: async (name) => {
        if (name === 'zuvioListExams') {
          return [{ id: 'e1', title: '考卷', sittings: [{ id: 's1', label: '場次', classIds: ['A'], date: '2026-12-06' }] }];
        }
        if (name === 'zuvioGetMoodLive') {
          window.__liveCalls++;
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

  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
  try {
    const page = await browser.newPage();
    await page.clock.install();
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => (window as any).__liveCalls >= 1);

    const beforeHide = await page.evaluate(() => (window as any).__liveCalls);
    await page.evaluate(() => (window as any).__setHidden(true));
    await page.clock.runFor(60_000);
    assert.equal(
      await page.evaluate(() => (window as any).__liveCalls),
      beforeHide,
      'getMoodLive must not fire while document.hidden is true',
    );

    await page.evaluate(() => (window as any).__setHidden(false));
    await page.waitForFunction((n) => (window as any).__liveCalls > n, beforeHide);
  } finally {
    await browser.close();
  }
});
