import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const SITTING_ID = '16d0d163-f284-4608-905d-19106c696047';
const EXAM_ID = '22222222-2222-4222-8222-222222222222';
const COURSE_ID = 'C_INLINE_QR';

test(
  '小考 QR 原地放大：點擊／鍵盤／Esc、尺寸下限、自動遮名還原、現在時間校正、背景重讀保留編輯與重算立即校時',
  { timeout: 60000 },
  async () => {
    const entry = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PlatformQuizTeacher } from './src/PlatformQuizTeacher';
      import { ExamCenterSummary } from './src/ExamCenterTeacher';
      import './src/style.css';
      import './src/zuvio-exams.css';
      import './src/platform-quiz.css';

      const params = new URLSearchParams(location.search);
      const mode = params.get('mode') || 'open';
      const SKEW_MS = 120_000; // 模擬電腦時鐘快 2 分鐘
      const BASE_SERVER = Date.parse('2026-12-31T03:30:00Z');
      const startMono = performance.now();
      const serverNow = () => BASE_SERVER + Math.round(performance.now() - startMono);
      const origDateNow = Date.now.bind(Date);
      Date.now = () => serverNow() + SKEW_MS;

      const state = {
        quizState: mode === 'announced' || mode === 'auto-open-mask' || mode === 'manual-open-mask' ? 'announced' : 'open',
        baseSeconds: 300,
        opensAt: mode === 'announced' || mode === 'auto-open-mask' || mode === 'manual-open-mask' ? BASE_SERVER + 900_000 : 0,
        deadline: BASE_SERVER + 720_000,
        teacherGets: 0,
        sittingId: '${SITTING_ID}',
      };
      (window as any).__TEST_STATE__ = state;
      (window as any).__SERVER_NOW__ = serverNow;
      (window as any).__SHIFT_DATE_NOW__ = (ms: number) => {
        const cur = Date.now;
        Date.now = () => cur() + ms;
      };

      const students = {
        s1: { name: '王小明' },
        s2: { name: '陳小華', startedRound: 0 },
        s3: { name: '林小美', startedRound: 0, submittedRound: 0 },
      };
      const makeView = () => ({
        serverAt: serverNow(),
        quiz: {
          courseId: '${COURSE_ID}', examId: '${EXAM_ID}', classId: '甲班',
          title: '呼吸隨堂小考', label: '第一場', itemCount: 5,
          state: state.quizState, round: 0, ctl: 1, baseSeconds: state.baseSeconds,
          extendSeconds: 0, opensAt: state.opensAt, openedAt: BASE_SERVER - 60_000,
          deadline: state.deadline, finalDeadline: state.deadline,
          extensions: {}, makeupIds: [], releasedRound: -1, releasedAt: 0, releasedAtByRound: {}, closedAt: 0,
        },
        monitor: {
          state: state.quizState, round: 0, ctl: 1,
          deadline: state.quizState === 'open' ? state.deadline : 0,
          finalDeadline: state.quizState === 'open' ? state.deadline : 0,
          makeupIds: [], prep: 'complete', students,
        },
      });
      const live = {
        signal: () => () => () => {},
        recheck: async () => null,
        monitor: () => (next: any) => {
          const id = setTimeout(() => next(makeView().monitor), 0);
          return () => clearTimeout(id);
        },
        events: () => (next: any) => {
          const id = setTimeout(() => next([]), 0);
          return () => clearTimeout(id);
        },
      };
      const api: any = {
        preview: false,
        async call(name: string, req: any = {}) {
          if (name === 'quizTeacherGet') {
            state.teacherGets++;
            return makeView();
          }
          if (name === 'quizControl' && req.action === 'duration') {
            state.baseSeconds = req.seconds;
            return { ok: true };
          }
          if (name === 'quizControl' && req.action === 'open') {
            state.quizState = 'open';
            state.opensAt = 0;
            return { ok: true };
          }
          if (name === 'quizControl' && req.action === 'end') {
            state.quizState = 'released';
            return { ok: true };
          }
          if (name === 'quizControl' && req.action === 'withdraw') {
            state.quizState = 'prepared';
            state.opensAt = 0;
            return { ok: true };
          }
          return { ok: true };
        },
      };
      function TeacherHost() {
        const [activeSittingId, setActiveSittingId] = React.useState('${SITTING_ID}');
        (window as any).__SWITCH_SITTING__ = (id: string) => {
          state.sittingId = id;
          setActiveSittingId(id);
        };
        return <PlatformQuizTeacher api={api} live={live} courseId="${COURSE_ID}" className="合成甲班"
          sittingId={activeSittingId} reload={() => {}} back={() => {}} report={() => null} />;
      }
      (window as any).__TRIGGER_AUTO_OPEN__ = () => {
        state.quizState = 'open';
        state.opensAt = 0;
      };

      if (mode === 'rebuild-clock') {
        const ecApi: any = {
          preview: false,
          async call(name: string) {
            if (name === 'zuvioClassDirectory') return [{ classId: 'demo-a', name: '示範甲班', test: false }];
            if (name === 'examCenterSummary') {
              return {
                serverAt: serverNow(),
                className: '示範甲班',
                summary: { classId: 'demo-a', updatedAt: 0, sittings: {}, cells: {}, pending: {} },
              };
            }
            if (name === 'examCenterRebuild') {
              // 模擬重算延遲 5 秒，且 rebuild 不回傳 serverAt
              await new Promise((r) => setTimeout(r, 5000));
              return {
                className: '示範甲班',
                summary: {
                  classId: 'demo-a',
                  updatedAt: serverNow(),
                  students: { T001: '示範補考甲' },
                  sittings: { '${SITTING_ID}': { id: '${SITTING_ID}', examId: '${EXAM_ID}', title: '測試小考', label: '第一場', date: '2026-12-31', mode: 'platform' } },
                  cells: {},
                  pending: { T001: { '${SITTING_ID}': true } },
                },
              };
            }
            return { ok: true };
          },
        };
        const makeupLive = {
          ...live,
          monitor: () => (next: any) => {
            const now = serverNow();
            const id = setTimeout(() => next({
              state: 'open', ctl: 1, round: 1, deadline: now + 3600_000, finalDeadline: now + 3600_000,
              baseSeconds: 300, itemCount: 5, makeupIds: ['T001'], prep: 'complete',
              students: { T001: { name: '示範補考甲', startedRound: 1, startedAt: BASE_SERVER, answered: 1 } },
            }), 0);
            return () => clearTimeout(id);
          },
        };
        createRoot(document.getElementById('root')!).render(
          <main className="zuvio"><ExamCenterSummary api={ecApi} courseId="${COURSE_ID}" notify={() => {}} live={makeupLive} /></main>,
        );
      } else if (mode === 'scroll-check') {
        createRoot(document.getElementById('root')!).render(
          <main className="zuvio" style={{ padding: 16 }}>
            <div style={{ height: 320 }}>頂部佔位內容</div>
            <TeacherHost />
            <div style={{ height: 600 }}>底部佔位內容</div>
          </main>,
        );
      } else {
        createRoot(document.getElementById('root')!).render(
          <main className="zuvio" style={{ padding: 16 }}>
            <TeacherHost />
            {/* 頁面須比視窗高，否則開放後內容變短，瀏覽器會自行把捲動歸零，量不到「不再捲動」。 */}
            {mode.endsWith('-open-mask') && <div style={{ height: 600 }}>底部佔位內容</div>}
          </main>,
        );
      }
      // 保留 origDateNow 避免 linting 誤報
      void origDateNow;
    `;
    const built = await build({
      stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx', sourcefile: 'inline-qr.tsx' },
      bundle: true,
      write: false,
      outfile: 'bundle.js',
      format: 'iife',
      platform: 'browser',
      define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
    });
    const js = built.outputFiles.find((f) => f.path.endsWith('.js'))!.text;
    const css = built.outputFiles.find((f) => f.path.endsWith('.css'))!.text;
    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`,
      );
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/`;
    const browser = await chromium
      .launch(
        process.env.CHROME_PATH
          ? { executablePath: process.env.CHROME_PATH }
          : { channel: 'chrome' },
      )
      .catch(() => chromium.launch());

    try {
      // 1. 開放中（1366×768）：點擊／鍵盤／Esc、400px 尺寸、自動遮名還原（未勾 & 已勾）、現在時間校正
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      await page.goto(baseUrl + '?mode=open');
      await page.locator('.pq-live').waitFor({ timeout: 10000 });

      // 現在時間 = 台灣 11:30:xx（非快 2 分的 11:32）
      const clockNow = page.locator('.pq-clock-now');
      assert.equal(await clockNow.getAttribute('aria-live'), 'off');
      assert.match((await clockNow.innerText()).trim(), /^現在 11:30:/);

      // 未勾遮名 -> 點擊放大 -> 自動勾選並遮名（含個別延長）-> 再點縮回 -> 恢復未勾
      const maskBox = page.locator('.pq-live-mask input[type="checkbox"]');
      assert.equal(await maskBox.isChecked(), false);
      await page.getByText('陳小華').waitFor();

      const qrBtn = page.getByRole('button', { name: '放大 QR' });
      assert.equal(await qrBtn.getAttribute('aria-expanded'), 'false');
      await qrBtn.click();
      await page.locator('.pq-qr-pane').waitFor();
      assert.equal(await maskBox.isChecked(), true);
      assert.equal(await maskBox.isDisabled(), true);
      await page.getByText('遮名（QR 放大時自動）').waitFor();
      assert.equal(await page.getByText('陳小華').count(), 0);
      await page.getByText('陳O華').waitFor();
      const box1366 = await page.locator('.pq-qr-pane .pq-live-qr-img').boundingBox();
      assert.ok(box1366 && Math.round(box1366.width) >= 400 && Math.round(box1366.width) <= 402, `1366 QR width=${box1366?.width}`);

      // 個別延長面板也遮名
      await page.getByRole('button', { name: /個別延長 陳O華/ }).click();
      await page.getByText('個別延長：陳O華').waitFor();

      // 再點一次縮回
      await page.getByRole('button', { name: '縮小 QR' }).click();
      assert.equal(await page.locator('.pq-qr-pane').count(), 0);
      assert.equal(await maskBox.isChecked(), false);
      await page.locator('.pq-chip-active', { hasText: '陳小華' }).waitFor();
      await page.getByText('個別延長：陳小華').waitFor();

      // 鍵盤 Enter 放大、Esc 縮回；原本已勾遮名 -> 縮回仍保留已勾
      await maskBox.check();
      assert.equal(await maskBox.isChecked(), true);
      await page.getByRole('button', { name: '放大 QR' }).focus();
      await page.keyboard.press('Enter');
      await page.locator('.pq-qr-pane').waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.pq-qr-pane').count(), 0);
      assert.equal(await maskBox.isChecked(), true);
      assert.equal(await page.getByText('陳小華').count(), 0);

      // 1920×1080 尺寸約為視窗高度 52%（≈562px）
      await page.setViewportSize({ width: 1920, height: 1080 });
      await page.getByRole('button', { name: '放大 QR' }).click();
      const box1920 = await page.locator('.pq-qr-pane .pq-live-qr-img').boundingBox();
      assert.ok(box1920 && box1920.width >= 550 && box1920.width <= 575, `1920 QR width=${box1920?.width}`);
      await ctx.close();

      // 2. 候考（announced）：未儲存限時與開放時間在隱藏 65 秒後保留，且確實重新校正；候考名冊自動遮名
      const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const p2 = await ctx2.newPage();
      await p2.goto(baseUrl + '?mode=announced');
      await p2.locator('[data-quiz-teacher="prepare"]').waitFor({ timeout: 10000 });
      assert.match((await p2.locator('.pq-clock-now-inline').innerText()).trim(), /^11:30:/);

      // 展開候考名冊 -> 放大 QR -> 姓名遮名 -> Esc 縮回還原
      await p2.locator('details summary:has-text("應考名冊")').click();
      await p2.getByText(/王小明/).waitFor();
      await p2.getByRole('button', { name: '放大 QR' }).click();
      await p2.locator('.pq-qr-pane').waitFor();
      assert.equal(await p2.getByText(/王小明/).count(), 0);
      await p2.getByText(/王O明/).waitFor();
      await p2.keyboard.press('Escape');
      await p2.getByText(/王小明/).waitFor();

      // 修改未儲存限時（改 12 分）與開放時間（改 2026-12-31T12:15）
      await p2.getByLabel('作答限時（分）').fill('12');
      await p2.getByLabel('開放時間（台灣時間）').fill('2026-12-31T12:15');
      const getsBefore = await p2.evaluate(() => (window as any).__TEST_STATE__.teacherGets);
      await p2.evaluate(`(() => {
        let hidden = true;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event('visibilitychange'));
        window.__SHIFT_DATE_NOW__(65000);
        hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      })()`);
      await p2.waitForTimeout(300);
      const getsAfter = await p2.evaluate(() => (window as any).__TEST_STATE__.teacherGets);
      assert.equal(getsAfter, getsBefore + 1, '隱藏 65 秒後應重新呼叫 quizTeacherGet 校時');
      assert.equal(await p2.getByLabel('作答限時（分）').inputValue(), '12', '未儲存限時不可被背景重讀覆蓋');
      assert.equal(await p2.getByLabel('開放時間（台灣時間）').inputValue(), '2026-12-31T12:15', '未儲存開放時間不可被背景重讀覆蓋');
      // 教師按儲存限時後照現況更新
      await p2.getByRole('button', { name: '儲存限時' }).click();
      await p2.waitForTimeout(200);
      assert.equal(await p2.getByText(/尚未儲存/).count(), 0);
      await ctx2.close();

      // 3. ExamCenterSummary 重算延遲 5 秒時，校時誤差 ≤1 秒
      const ctx3 = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const p3 = await ctx3.newPage();
      await p3.goto(baseUrl + '?mode=rebuild-clock');
      await p3.locator('select').first().selectOption('demo-a');
      await p3.locator('.ec-monitor-sitting tbody td').nth(3).waitFor({ timeout: 15000 });
      const { shownSec, expectedSec } = await p3.evaluate(() => {
        const text = document.querySelector('.ec-monitor-sitting tbody td:nth-child(5)')!.textContent || '';
        const m = text.match(/(\d+)\s*分\s*(\d+)\s*秒/);
        const shown = m ? Number(m[1]) * 60 + Number(m[2]) : -1;
        const expected = Math.max(0, Math.round((Date.parse('2026-12-31T03:35:00Z') - (window as any).__SERVER_NOW__()) / 1000));
        return { shownSec: shown, expectedSec: expected };
      });
      assert.ok(Math.abs(shownSec - expectedSec) <= 1, `rebuild 延遲 5 秒後校時誤差過大：shown=${shownSec}, expected=${expectedSec}`);
      await ctx3.close();

      // 4. 返修二：候考放大後「自動開放」與「手動開放」兩種，轉換過程逐次 MutationObserver 皆不可露出真名、QR 維持放大、且自動開放不再捲動
      for (const openMode of ['auto-open-mask', 'manual-open-mask'] as const) {
        const ctx4 = await browser.newContext({ viewport: { width: 1366, height: 768 } });
        const p4 = await ctx4.newPage();
        await p4.goto(baseUrl + '?mode=' + openMode);
        await p4.locator('[data-quiz-teacher="prepare"]').waitFor({ timeout: 10000 });
        await p4.getByRole('button', { name: '放大 QR' }).click();
        await p4.locator('.pq-qr-pane').waitFor();
        await p4.evaluate(`(() => {
          window.__LEAKED_REAL_NAMES__ = [];
          const realNames = ['王小明', '陳小華', '林小美'];
          const check = () => {
            const txt = document.querySelector('.pq-teacher')?.textContent || '';
            for (const n of realNames) {
              if (txt.includes(n)) window.__LEAKED_REAL_NAMES__.push(n);
            }
          };
          check();
          const obs = new MutationObserver(check);
          obs.observe(document.body, { childList: true, subtree: true, characterData: true });
          window.__STOP_LEAK_OBS__ = () => obs.disconnect();
        })()`);
        const scrollAfterZoom = await p4.evaluate(() => window.scrollY);
        if (openMode === 'manual-open-mask') {
          p4.once('dialog', (d) => void d.accept());
          await p4.getByRole('button', { name: /開放作答|提早開放/ }).click();
        } else {
          await p4.evaluate(`window.__TRIGGER_AUTO_OPEN__()`);
          await p4.evaluate(`(() => {
            let hidden = true;
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
            document.dispatchEvent(new Event('visibilitychange'));
            window.__SHIFT_DATE_NOW__(65000);
            hidden = false;
            document.dispatchEvent(new Event('visibilitychange'));
          })()`);
        }
        await p4.locator('.pq-live').waitFor({ timeout: 10000 });
        await p4.waitForTimeout(200);
        const leaked = await p4.evaluate(`(() => { window.__STOP_LEAK_OBS__(); return window.__LEAKED_REAL_NAMES__; })()`);
        assert.deepEqual(leaked, [], `${openMode} 轉開放過程不可露出真名`);
        assert.equal(await p4.locator('.pq-qr-pane').count(), 1, `${openMode} 轉開放後 QR 須維持放大`);
        assert.equal(await p4.locator('.pq-live-mask input[type="checkbox"]').isChecked(), true);
        assert.equal(await p4.evaluate(() => window.scrollY), scrollAfterZoom, `${openMode} 候考轉開放不可再捲動`);
        // 縮回後恢復原本未勾遮名
        await p4.getByRole('button', { name: '縮小 QR' }).click();
        assert.equal(await p4.locator('.pq-live-mask input[type="checkbox"]').isChecked(), false);
        await p4.locator('.pq-chip-active', { hasText: '陳小華' }).waitFor();
        await ctx4.close();
      }

      // 5. 返修二：換場次與結束測驗時自動縮回
      const ctx5 = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const p5 = await ctx5.newPage();
      await p5.goto(baseUrl + '?mode=open');
      await p5.locator('.pq-live').waitFor({ timeout: 10000 });
      await p5.getByRole('button', { name: '放大 QR' }).click();
      await p5.locator('.pq-qr-pane').waitFor();
      await p5.evaluate(`window.__SWITCH_SITTING__('16d0d163-f284-4608-905d-19106c699999')`);
      await p5.waitForTimeout(150);
      assert.equal(await p5.locator('.pq-qr-pane').count(), 0, '換場次應自動縮回 QR');

      await p5.getByRole('button', { name: '放大 QR' }).click();
      await p5.locator('.pq-qr-pane').waitFor();
      p5.once('dialog', (d) => void d.accept());
      await p5.getByRole('button', { name: '結束測驗', exact: true }).click();
      await p5.locator('[data-quiz-teacher="results"]').waitFor({ timeout: 10000 });
      assert.equal(await p5.locator('.pq-qr-pane').count(), 0, '結束測驗應自動縮回 QR');
      await ctx5.close();

      // 6. 返修二：放大時自動捲到場次標題列頂端附近（避開更新橫幅），縮回時還原原本捲動位置
      const ctx6 = await browser.newContext({ viewport: { width: 1366, height: 650 } });
      const p6 = await ctx6.newPage();
      await p6.goto(baseUrl + '?mode=scroll-check');
      await p6.locator('.pq-live').waitFor({ timeout: 10000 });
      await p6.evaluate(() => window.scrollTo(0, 120));
      await p6.waitForTimeout(100);
      const scrollBefore = await p6.evaluate(() => window.scrollY);
      assert.equal(scrollBefore, 120);
      await p6.getByRole('button', { name: '放大 QR' }).click();
      await p6.locator('.pq-qr-pane').waitFor();
      await p6.waitForTimeout(100);
      const headTopAfter = await p6.evaluate(() => Math.round(document.querySelector('.pq-live-head')!.getBoundingClientRect().top));
      assert.ok(headTopAfter >= 0 && headTopAfter <= 24, `放大後標題列應貼近視窗頂端，實際 top=${headTopAfter}`);
      await p6.getByRole('button', { name: '縮小 QR' }).click();
      await p6.waitForTimeout(100);
      const scrollRestored = await p6.evaluate(() => window.scrollY);
      assert.equal(scrollRestored, scrollBefore, '縮回後應還原原本的捲動位置');
      await ctx6.close();
    } finally {
      await browser.close();
      server.close();
    }
  },
);
