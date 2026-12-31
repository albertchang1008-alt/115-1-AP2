import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const SITTING_ID = '16d0d163-f284-4608-905d-19106c696047';
const SITTING_ID_2 = '26d0d163-f284-4608-905d-19106c696048';
const EXAM_ID = '22222222-2222-4222-8222-222222222222';
const COURSE_ID = 'C_PRESENCE';
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || path.join(os.tmpdir(), 'quiz-presence-shots');

test(
  '小考考完簽到 UI：收卷視窗遮名、連按防重、別班點名錯誤、LiveView 重用、不在場／取消、備註變更才送與失敗保留、清單警示、學生端文字與截圖',
  { timeout: 90_000 },
  async () => {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    const entry = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PlatformQuizTeacher, QuizClassDirectory } from './src/PlatformQuizTeacher';
      import { QuizStudentCard } from './src/PlatformQuizStudent';
      import './src/style.css';
      import './src/zuvio-exams.css';
      import './src/platform-quiz.css';
      import './src/attendance.css';

      const params = new URLSearchParams(location.search);
      const mode = params.get('mode') || 'teacher';
      const font = params.get('font') || 'default';
      document.documentElement.dataset.fontSize = font;
      document.documentElement.style.setProperty('--font-scale', font === 'xlarge' ? '1.35' : '1');

      const BASE_NOW = Date.parse('2026-12-31T15:13:00+08:00');
      const REAL_START = Date.now();
      const now = () => BASE_NOW + (Date.now() - REAL_START);

      const calls: { name: string; req: any }[] = [];
      const state: any = {
        reopenCount: 0,
        blockOtherClass: params.get('otherClass') === '1',
        failNoteSave: false,
        noteSaveCount: 0,
        liveOpen: false,
        rows: {
          SIM001: { studentId: 'SIM001', name: '示範甲生', startedAt: BASE_NOW - 600_000, result: 'signed', signedAt: BASE_NOW - 660_000 },
          SIM002: { studentId: 'SIM002', name: '示範乙生', startedAt: BASE_NOW - 580_000, result: 'pending' },
          SIM003: { studentId: 'SIM003', name: '示範丙生', startedAt: BASE_NOW - 560_000, result: 'pending' },
        },
        status: 'matched',
        dismissed: false,
        absentIds: [],
        pendingIds: ['SIM002', 'SIM003'],
      };
      (window as any).__TEST__ = { state, calls };

      const makeSummary = () => {
        const allRows = Object.values(state.rows) as any[];
        const pendingRows = allRows.filter((r) => r.result === 'pending' && !r.mark);
        const absentRows = allRows.filter((r) => r.mark === 'absent');
        return {
          status: state.status,
          pendingCount: pendingRows.length,
          absentCount: absentRows.length,
          responderCount: allRows.length,
          pendingPreview: pendingRows.slice(0, 5).map((r) => ({ studentId: r.studentId, name: r.name, startedAt: r.startedAt })),
          absentPreview: absentRows.slice(0, 5).map((r) => ({ studentId: r.studentId, name: r.name, ...(r.note ? { note: r.note } : {}) })),
          openedAt: BASE_NOW - 600_000,
          actualClosedAt: BASE_NOW,
          actualDate: '2026-12-31',
          dismissed: state.dismissed,
          attendanceSessionIds: state.status === 'matched' ? ['att-1'] : [],
          checkedAt: now(),
        };
      };

      const makeDetail = () => ({
        sittingId: '${SITTING_ID}', examId: '${EXAM_ID}', classId: 'N527',
        status: state.status, legacy: false,
        openedAt: BASE_NOW - 600_000, closedAt: BASE_NOW,
        windowStart: BASE_NOW - 4_200_000, windowEnd: BASE_NOW + 3_600_000,
        attendanceSessionIds: state.status === 'matched' ? ['att-1'] : [],
        rows: state.rows, checkedAt: now(), dismissed: state.dismissed,
      });

      const api: any = {
        preview: false,
        async call(name: string, req: any = {}) {
          calls.push({ name, req: JSON.parse(JSON.stringify(req)) });
          if (name === 'quizTeacherGet') {
            return {
              serverAt: now(),
              quiz: {
                courseId: '${COURSE_ID}', examId: '${EXAM_ID}', classId: 'N527',
                title: '生殖系統小考（合成）', label: '第1次', itemCount: 4,
                state: 'released', round: 0, ctl: 4, baseSeconds: 600,
                extendSeconds: 0, openedAt: BASE_NOW - 600_000, deadline: BASE_NOW, finalDeadline: BASE_NOW,
                extensions: {}, makeupIds: [], releasedRound: 0, releasedAt: BASE_NOW, releasedAtByRound: { 0: BASE_NOW }, closedAt: BASE_NOW,
                presence: { status: state.status, closedAt: BASE_NOW, openedAt: BASE_NOW - 600_000, actualClosedAt: BASE_NOW, absentIds: state.absentIds, pendingIds: state.pendingIds, dismissed: state.dismissed },
              },
              monitor: {
                state: 'released', round: 0, ctl: 4, deadline: BASE_NOW, finalDeadline: BASE_NOW, makeupIds: [], prep: 'complete',
                students: {
                  SIM001: { name: '示範甲生', startedRound: 0, submittedRound: 0 },
                  SIM002: { name: '示範乙生', startedRound: 0, submittedRound: 0 },
                  SIM003: { name: '示範丙生', startedRound: 0, submittedRound: 0 },
                },
              },
              scores: [
                { studentId: 'SIM001', score: 100, makeup: 0, extendedSeconds: 0, blankStart: false },
                { studentId: 'SIM002', score: 75, makeup: 0, extendedSeconds: 0, blankStart: false, ...(state.absentIds.includes('SIM002') ? { presenceAbsent: true } : {}) },
                { studentId: 'SIM003', score: 50, makeup: 0, extendedSeconds: 0, blankStart: false, ...(state.absentIds.includes('SIM003') ? { presenceAbsent: true } : {}) },
              ],
              events: [],
            };
          }
          if (name === 'quizPresenceGet') {
            return {
              enabled: true,
              presence: makeDetail(),
              summary: makeSummary(),
              attendanceSessions: [{
                id: 'att-1', date: '2026-12-31', period: 4, status: 'closed',
                startedAt: BASE_NOW - 720_000, closedAt: BASE_NOW - 660_000, endsAt: BASE_NOW - 660_000,
                confirmedAt: BASE_NOW - 650_000, canReopen: true,
              }],
              serverAt: now(),
            };
          }
          if (name === 'attendanceReopen') {
            state.reopenCount++;
            await new Promise((r) => setTimeout(r, 80));
            if (state.blockOtherClass) throw new Error('已有進行中的點名（他班），請先結束');
            state.liveOpen = true;
            return {
              session: {
                id: 'att-1', kind: 'roll', date: '2026-12-31', period: 4, classIds: ['N527'],
                status: 'open', startedAt: BASE_NOW - 720_000, endsAt: now() + 60_000,
                expected: 3, counts: { present: 1, absent: 2 }, backfilled: false, confirmedAt: 0,
                durationSec: 60, codeSec: 60, qrSec: 15, reopenCount: 1,
              },
            };
          }
          if (name === 'attendanceLive') {
            if (!state.liveOpen) return { session: null };
            return {
              session: {
                id: 'att-1', kind: 'roll', date: '2026-12-31', period: 4, classIds: ['N527'],
                status: 'open', startedAt: BASE_NOW - 720_000, endsAt: now() + 60_000,
                expected: 3, counts: { present: 2, absent: 1 }, backfilled: false, confirmedAt: 0,
                durationSec: 60, codeSec: 60, qrSec: 15, reopenCount: 1,
              },
              now: now(), remainingMs: 55_000, signed: 2, code: '1234', token: 'att-1.0.tok',
              nextCode: '5678', nextCodeAt: now() + 60_000, nextToken: 'att-1.1.tok', nextTokenAt: now() + 15_000,
            };
          }
          if (name === 'attendanceControl' && req.action === 'end') {
            state.liveOpen = false;
            state.rows.SIM002 = { ...state.rows.SIM002, result: 'late_signed', signedAt: BASE_NOW + 90_000 };
            state.pendingIds = ['SIM003'];
            return { session: { id: 'att-1', status: 'closed' } };
          }
          if (name === 'quizPresenceDismiss') {
            state.dismissed = true;
            return { ok: true };
          }
          if (name === 'quizPresenceMark') {
            if (req.note !== undefined) {
              state.noteSaveCount++;
              if (state.failNoteSave) throw new Error('網路中斷');
            }
            for (const sid of req.studentIds) {
              const prev = state.rows[sid];
              const next = { ...prev };
              if (req.mark === 'absent') {
                next.mark = 'absent';
                if (req.note === undefined && !next.note) { next.note = '教師現場點名未到'; next.noteAuto = true; }
              } else if (req.mark === 'present') {
                next.mark = 'present';
                if (req.note === undefined && next.noteAuto) { delete next.note; delete next.noteAuto; }
              }
              if (req.note !== undefined) {
                const t = req.note.trim();
                if (t !== (prev.note || '')) {
                  if (t) { next.note = t; next.noteAuto = false; }
                  else { delete next.note; delete next.noteAuto; }
                }
              }
              state.rows[sid] = next;
            }
            state.absentIds = Object.values(state.rows).filter((r: any) => r.mark === 'absent').map((r: any) => r.studentId);
            state.pendingIds = Object.values(state.rows).filter((r: any) => r.result === 'pending' && !r.mark).map((r: any) => r.studentId);
            return { presence: makeDetail(), summary: makeSummary(), changed: 1 };
          }
          return { ok: true };
        },
      };

      const live: any = {
        signal: () => () => () => {},
        recheck: async () => null,
        monitor: () => () => () => {},
        events: () => () => () => {},
      };

      const root = createRoot(document.getElementById('app')!);
      if (mode === 'teacher') {
        root.render(
          <div className="zuvio">
            <PlatformQuizTeacher
              api={api}
              live={live}
              courseId="${COURSE_ID}"
              sittingId="${SITTING_ID}"
              courseTitle="解剖生理學（合成）"
              className="示範甲班"
              classNames={{ N527: '示範甲班' }}
              attendanceEnabled={true}
              back={() => {}}
              reload={() => {}}
              report={() => null}
            />
          </div>
        );
      } else if (mode === 'class-list') {
        const listExams: any[] = [{
          id: '${EXAM_ID}', title: '生殖系統1', createdAt: BASE_NOW, answerMode: 'platform',
          sittings: [
            {
              id: '${SITTING_ID}', label: '第1次', date: '2026-12-20', classIds: ['N527'], platformState: 'released',
              results: { matched: 3, revision: 1, average: 75 },
              presence: {
                status: 'matched', pendingCount: 1, absentCount: 0, responderCount: 3,
                pendingPreview: [{ studentId: 'SIM003', name: '示範丙生', startedAt: BASE_NOW - 120_000 }],
                absentPreview: [], openedAt: BASE_NOW - 600_000, actualClosedAt: BASE_NOW, actualDate: '2026-12-31',
                dismissed: true, attendanceSessionIds: ['att-1'], checkedAt: BASE_NOW,
              },
            },
            {
              id: '${SITTING_ID_2}', label: '第2次', date: '2026-12-08', classIds: ['N527'], platformState: 'released',
              results: { matched: 48, revision: 1, average: 64 },
              presence: {
                status: 'matched', pendingCount: 0, absentCount: 1, responderCount: 49,
                pendingPreview: [],
                absentPreview: [{ studentId: 'SIM009', name: '示範丁生', note: '教師現場點名未到' }],
                openedAt: BASE_NOW - 86_400_000 * 5, actualClosedAt: BASE_NOW - 86_400_000 * 5, actualDate: '2026-12-26',
                dismissed: true, attendanceSessionIds: ['att-2'], checkedAt: BASE_NOW,
              },
            },
            {
              id: '36d0d163-f284-4608-905d-19106c696049', label: '第3次', date: '2026-12-31', classIds: ['N527'], platformState: 'released',
              results: { matched: 30, revision: 1, average: 80 },
              presence: {
                status: 'no_attendance', pendingCount: 0, absentCount: 0, responderCount: 30,
                pendingPreview: [], absentPreview: [],
                openedAt: BASE_NOW - 600_000, actualClosedAt: BASE_NOW, actualDate: '2026-12-31',
                dismissed: true, attendanceSessionIds: [], checkedAt: BASE_NOW,
              },
            },
          ],
        }];
        root.render(
          <div className="zuvio">
            <div className="z-tabs" role="tablist">
              <button className="active">班級小考</button>
              <button>出題</button>
              <button>考卷與場次</button>
              <button>成績總表與補考</button>
              <button>班級匯出</button>
            </div>
            <QuizClassDirectory
              classes={[{ classId: 'N527', name: '示範甲班', test: false }]}
              exams={listExams}
              selected="N527"
              attendanceEnabled={true}
              now={BASE_NOW + 60_000}
              select={() => {}}
              open={() => {}}
              back={() => {}}
              onCancelAbsent={async (row, sid) => {
                calls.push({ name: 'listCancelAbsent', req: { sittingId: row.sitting.id, studentId: sid } });
              }}
              onOpenSignin={(row) => calls.push({ name: 'listOpenSignin', req: { sittingId: row.sitting.id } })}
            />
          </div>
        );
      } else if (mode === 'student-waiting') {
        root.render(
          <QuizStudentCard
            screen="submitted"
            view={{
              sittingId: '${SITTING_ID}', title: '呼吸隨堂小考（合成）', label: '第1次',
              state: 'released', round: 0, serverAt: BASE_NOW, deadline: BASE_NOW, count: 4, canStart: false,
              session: { state: 'submitted', seq: 1, answers: {} },
              postExamSigninHint: true,
              presenceBlock: (params.get('block') as any) || 'signed_waiting_close',
            }}
            secondary={() => {}}
            primary={() => {}}
          />
        );
      }
    `;

    const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-presence-build-'));
    const bundle = await build({
      stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx' },
      bundle: true,
      format: 'iife',
      outdir: buildDir,
      entryNames: 'bundle',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    void bundle;
    const js = fs.readFileSync(path.join(buildDir, 'bundle.js'), 'utf8');
    const cssPath = path.join(buildDir, 'bundle.css');
    const css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : '';
    const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="app"></div><script>${js}</script></body></html>`;

    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/`;

    const launchOpts: Parameters<typeof chromium.launch>[0] = {};
    if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
    const browser = await chromium.launch(launchOpts);

    try {
      // 1) 別班點名進行中：不可默默失敗
      const ctxOther = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const pageOther = await ctxOther.newPage();
      pageOther.on('pageerror', (e) => { throw e; });
      await pageOther.goto(`${base}?mode=teacher&otherClass=1`);
      await pageOther.locator('[data-presence-modal]').waitFor();
      assert.equal(await pageOther.locator('[data-presence-names]').count(), 0, '預設不可顯示姓名');
      await pageOther.locator('[data-presence-modal]').getByRole('button', { name: '開放簽到 1 分鐘' }).click();
      await pageOther.locator('[data-presence-modal] [role="alert"]').waitFor();
      assert.match(await pageOther.locator('[data-presence-modal] [role="alert"]').innerText(), /他班/);
      await ctxOther.close();

      // 2) 主流程（1366x768 預設）
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      page.on('dialog', (d) => d.accept());
      await page.goto(`${base}?mode=teacher&font=default`);
      await page.locator('[data-presence-modal]').waitFor();
      assert.equal(await page.locator('[data-presence-names]').count(), 0, '視窗預設不可列出姓名');
      assert.match(await page.locator('[data-presence-modal]').innerText(), /有 2 人作答了，但還沒簽到/);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'teacher-modal-1366-default.png') });

      // 展開名單
      await page.getByRole('button', { name: '看名單' }).click();
      await page.locator('[data-presence-names]').waitFor();
      assert.match(await page.locator('[data-presence-names]').innerText(), /示範乙生/);

      // 連按兩次〔開放簽到 1 分鐘〕只開一次
      const openBtn = page.locator('[data-presence-modal]').getByRole('button', { name: '開放簽到 1 分鐘' });
      await openBtn.click();
      await openBtn.click({ force: true }).catch(() => {});
      await page.locator('.att-proj').waitFor();
      assert.equal(await page.evaluate(() => (window as any).__TEST__.state.reopenCount), 1, '連按不可開兩次');
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'teacher-liveview-1366-default.png') });

      // 提前結束 → 回到單場頁，1 人已補簽、1 人待確認
      await page.getByRole('button', { name: '提前結束' }).click();
      await page.locator('[data-presence-panel]').waitFor();
      assert.match(await page.locator('[data-presence-panel]').innerText(), /考完才簽到/);

      // 按〔不在場〕→ 自動填預設句
      await page.locator('.pq-row-pending').getByRole('button', { name: '不在場' }).click();
      const noteInput = page.locator('input[aria-label="示範丙生 的備註"]');
      await page.waitForFunction(() => (document.querySelector('input[aria-label="示範丙生 的備註"]') as HTMLInputElement | null)?.value === '教師現場點名未到');
      assert.equal(await noteInput.inputValue(), '教師現場點名未到');

      // 備註未變更就離開欄位 → 不可多送 API
      const savesBefore = await page.evaluate(() => (window as any).__TEST__.state.noteSaveCount);
      await noteInput.focus();
      await noteInput.blur();
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => (window as any).__TEST__.state.noteSaveCount), savesBefore, '備註未變不可送出');

      // 模擬儲存失敗 → 保留輸入文字並顯示錯誤
      await page.evaluate(() => { (window as any).__TEST__.state.failNoteSave = true; });
      await noteInput.fill('暫存測試備註');
      await noteInput.blur();
      await page.locator('.pq-presence-note-cell .pq-error').waitFor();
      assert.equal(await noteInput.inputValue(), '暫存測試備註');
      assert.match(await page.locator('.pq-presence-note-cell .pq-error').innerText(), /儲存失敗/);

      // 恢復成功並儲存
      await page.evaluate(() => { (window as any).__TEST__.state.failNoteSave = false; });
      await noteInput.fill('確認中途離場');
      await noteInput.blur();
      await page.locator('.pq-note-saved').waitFor();
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'teacher-panel-1366-default.png') });

      // 1366x768 特大字級截圖
      await page.goto(`${base}?mode=teacher&font=xlarge`);
      await page.locator('[data-presence-modal]').waitFor();
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'teacher-modal-1366-xlarge.png') });
      await ctx.close();

      // 3) 390x844 手機版班級小考清單＋分頁按鈕不直排拆字（預設＋特大）
      for (const font of ['default', 'xlarge']) {
        const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const mPage = await mCtx.newPage();
        mPage.on('dialog', (d) => d.accept());
        await mPage.goto(`${base}?mode=class-list&font=${font}`);
        await mPage.locator('[data-quiz-teacher="class-quizzes"]').waitFor();
        const text = await mPage.locator('.pq-quiz-list').innerText();
        assert.match(text, /12\/31 開考/, '清單須顯示實際開考日');
        assert.match(text, /1 人沒簽到卻作答/);
        assert.match(text, /不在場 1 人/);
        assert.match(text, /這場沒有點名紀錄/);
        // 確認分頁按鈕不拆字成直排（每顆按鈕高度 <= 80）
        const tabHeights = await mPage.locator('.z-tabs button').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
        assert.ok(tabHeights.every((h) => h <= 80), `tabs wrapped vertically: ${tabHeights}`);
        if (font === 'default') {
          await mPage.getByRole('button', { name: '取消不採計' }).click();
          await mPage.waitForTimeout(100);
          const cancelCalls = await mPage.evaluate(() => (window as any).__TEST__.calls.filter((c: any) => c.name === 'listCancelAbsent'));
          assert.equal(cancelCalls.length, 1);
        }
        await mPage.screenshot({ path: path.join(EVIDENCE_DIR, `class-list-390-${font}.png`), fullPage: true });
        await mCtx.close();
      }

      // 4) 學生端 390x844（signed_waiting_close＋absent，預設＋特大）
      for (const font of ['default', 'xlarge']) {
        const sCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const sPage = await sCtx.newPage();
        await sPage.goto(`${base}?mode=student-waiting&block=signed_waiting_close&font=${font}`);
        assert.match(await sPage.locator('.pq-student').innerText(), /已簽到，點名結束後顯示成績/);
        await sPage.screenshot({ path: path.join(EVIDENCE_DIR, `student-signed-waiting-390-${font}.png`) });
        await sPage.goto(`${base}?mode=student-waiting&block=absent&font=${font}`);
        const absentText = await sPage.locator('.pq-student').innerText();
        assert.match(absentText, /未到場考試，成績不採計/);
        assert.ok(!absentText.includes('教師現場點名未到'));
        await sPage.screenshot({ path: path.join(EVIDENCE_DIR, `student-absent-390-${font}.png`) });
        await sCtx.close();
      }
    } finally {
      await browser.close();
      server.close();
      fs.rmSync(buildDir, { recursive: true, force: true });
    }
  },
);
