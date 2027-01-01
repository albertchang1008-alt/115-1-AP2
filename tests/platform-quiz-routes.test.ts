import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const SITTING_ID = '16d0d163-f284-4608-905d-19106c696047';
const EXAM_ID = '22222222-2222-4222-8222-222222222222';
const ZUVIO_EXAM_ID = '77777777-7777-4777-8777-777777777777';
const ZUVIO_SITTING_ID = '88888888-8888-4888-8888-888888888888';
const MISSING_SITTING_ID = '99999999-9999-4999-8999-999999999999';
const COURSE_ID = 'C_SYNTH';

function buildFixtureAssets() {
  const outputFiles = buildSync({
    stdin: {
      contents: `
        import React, { useEffect, useMemo, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import ZuvioExams from './src/ZuvioExams';
        import { QuizLinkPage } from './src/PlatformQuizStudent';
        import { QuizTeacherLinkPage } from './src/PlatformQuizTeacher';
        import { parseQuizHash, parseTeacherQuizHash, teacherQuizHash } from './shared/platformQuiz';
        import './src/style.css';
        import './src/zuvio-exams.css';
        import './src/platform-quiz.css';

        const state = JSON.parse(sessionStorage.getItem('pqRouteFixture') || 'null') || {
          role: 'teacher',
          authorized: true,
          quizState: 'prepared',
          baseSeconds: 990,
          withdrawn: false,
          signedIn: true,
          authLoading: false,
          enrolled: true,
          studentClass: '甲班',
          includePlatformInList: true,
          studentCalls: [],
          platformCalls: [],
        };
        const save = (patch) => {
          Object.assign(state, patch);
          sessionStorage.setItem('pqRouteFixture', JSON.stringify(state));
        };
        save({});
        window.setPqFixture = save;

        const PLATFORM_CALLS = new Set(['quizTeacherGet', 'quizControl', 'quizGet', 'quizStart', 'quizSave']);
        const api = {
          preview: false,
          async call(name, data = {}) {
            if (PLATFORM_CALLS.has(name)) {
              state.platformCalls.push(name + (data && data.warm ? ':warm' : ''));
              save({ platformCalls: state.platformCalls });
            }
            if (data && data.warm) return { ok: true };
            if (name === 'zuvioClassDirectory') {
              return [
                { classId: '甲班', name: '合成甲班', test: false },
                { classId: '乙班', name: '合成乙班', test: false },
                { classId: '丙班', name: '合成丙班', test: false },
              ];
            }
            const platSitting = { id: '${SITTING_ID}', label: '甲班 第1次', date: '2026-12-07', classIds: ['甲班'], platformState: state.quizState };
            const zuvioSitting = { id: '${ZUVIO_SITTING_ID}', label: '丙班 Zuvio', date: '2026-12-05', classIds: ['乙班', '丙班'] };
            const platExam = { id: '${EXAM_ID}', title: '合成第一卷', createdAt: 1733500000000, count: 2, score: 5, archived: false, answerMode: 'platform', sittings: [platSitting] };
            const zuvioExam = { id: '${ZUVIO_EXAM_ID}', title: '合成Zuvio卷', createdAt: 1733400000000, count: 2, score: 5, archived: false, answerMode: 'zuvio', sittings: [zuvioSitting] };
            const items = [
              { questionId: 'q1', unitId: 'u1', version: 'v1', optionOrder: ['a', 'b'], text: '合成題1', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'a' },
              { questionId: 'q2', unitId: 'u1', version: 'v1', optionOrder: ['a', 'b'], text: '合成題2', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'a' },
            ];
            if (name === 'zuvioListExams') {
              const all = state.includePlatformInList ? [platExam, zuvioExam] : [zuvioExam];
              return data.classId ? all.filter((e) => e.sittings.some((s) => s.classIds.includes(data.classId))) : all;
            }
            if (name === 'zuvioGetExam') {
              if (data.examId === '${ZUVIO_EXAM_ID}') {
                return { summary: zuvioExam, view: { title: zuvioExam.title, score: 5, items }, csv: 'csv', classIds: ['丙班'] };
              }
              if (data.examId === '${EXAM_ID}') {
                return { summary: platExam, view: { title: platExam.title, score: 5, items }, csv: null, classIds: ['甲班', '乙班'] };
              }
              throw new Error('找不到考卷');
            }
            if (name === 'quizTeacherGet') {
              if (!state.authorized) throw new Error('未獲授權管理此課程');
              return {
                quiz: {
                  courseId: '${COURSE_ID}', examId: '${EXAM_ID}', classId: '甲班',
                  title: '合成第一卷', label: '甲班 第1次', itemCount: 2,
                  state: state.quizState, round: 0, ctl: 1, baseSeconds: state.baseSeconds,
                  extendSeconds: 0, openedAt: 0, deadline: Date.now() + state.baseSeconds * 1000,
                  finalDeadline: Date.now() + state.baseSeconds * 1000, extensions: {}, makeupIds: [],
                  releasedRound: -1, releasedAt: 0, releasedAtByRound: {}, closedAt: 0,
                },
                monitor: {
                  state: state.quizState, round: 0, ctl: 1,
                  deadline: state.quizState === 'open' ? Date.now() + state.baseSeconds * 1000 : 0,
                  finalDeadline: state.quizState === 'open' ? Date.now() + state.baseSeconds * 1000 : 0,
                  makeupIds: [], prep: 'none',
                  students: { S001: { name: '合成生一' }, S002: { name: '合成生二' } },
                },
              };
            }
            if (name === 'quizControl') {
              if (data.action === 'duration') save({ baseSeconds: data.seconds });
              if (data.action === 'announce') save({ quizState: 'announced', withdrawn: false });
              if (data.action === 'open') save({ quizState: 'open' });
              return { ok: true };
            }
            if (name === 'quizGet' || name === 'quizStart') {
              state.studentCalls.push(name);
              save({ studentCalls: state.studentCalls });
              if (state.studentClass !== '甲班') throw new Error('帳號或班級不符，此小考未開放給你的帳號');
              if (state.quizState === 'prepared') {
                throw new Error(state.withdrawn ? '此場小考公告已撤回，目前尚未開放' : '此場小考尚未公告，請等待老師公告後再試');
              }
              return {
                sittingId: '${SITTING_ID}', title: '合成第一卷', label: '甲班 第1次',
                state: state.quizState, round: 0, serverAt: Date.now(),
                deadline: Date.now() + state.baseSeconds * 1000, count: 2,
                canStart: state.quizState === 'open',
              };
            }
            throw new Error('Unexpected call: ' + name);
          },
        };

        const zApi = {
          sample: false,
          listExams: (includeArchived) => api.call('zuvioListExams', { ...(includeArchived ? { includeArchived } : {}) }),
          listClassExams: (classId) => api.call('zuvioListExams', { classId }),
          getExam: (examId) => api.call('zuvioGetExam', { examId }),
          fullReport: async () => ({
            report: { students: 0, questions: [], subunits: [], classes: [] }, compare: null, moodEnabled: true,
          }),
          careList: async () => ({ entries: [], threshold: 80 }),
        };

        function Host() {
          const [hash, setHash] = useState(() => location.hash);
          const [signedIn, setSignedIn] = useState(state.signedIn);
          useEffect(() => {
            const onHash = () => setHash(location.hash);
            window.addEventListener('hashchange', onHash);
            return () => window.removeEventListener('hashchange', onHash);
          }, []);
          const studentLink = parseQuizHash(hash);
          const teacherTab = hash.slice(1).split('?')[0] || 'overview';
          if (studentLink && state.role === 'teacher' && !state.authLoading) {
            return <QuizTeacherLinkPage api={api} courseId={studentLink.courseId} sittingId={studentLink.sittingId}
              courseTitle="合成課程" authorized={state.authorized}
              onOpenManage={(examId, classId) => {
                location.hash = teacherQuizHash({ courseId: studentLink.courseId, subTab: 'classes', classId, examId, sittingId: studentLink.sittingId, from: 'link' });
              }}
              onBackHome={() => { location.hash = 'overview'; }} />;
          }
          if (studentLink && (state.role === 'student' || state.authLoading)) {
            return <QuizLinkPage api={api} courseId={studentLink.courseId} sittingId={studentLink.sittingId}
              classId={!state.authLoading && state.enrolled ? state.studentClass : undefined}
              signedIn={!state.authLoading && signedIn} loading={state.authLoading} error="" accountEmail="sim@example.test"
              login={() => { save({ signedIn: true }); setSignedIn(true); }}
              onSwitchAccount={() => save({ switched: true })} />;
          }
          if (teacherTab !== 'zuvio') return <main data-teacher-overview><h1>教學總覽</h1></main>;
          const directory = {
            snapshot: () => [
              { classId: '甲班', name: '合成甲班', test: false },
              { classId: '丙班', name: '合成丙班', test: false },
            ],
            refresh: async () => ({ classes: [
              { classId: '甲班', name: '合成甲班', test: false },
              { classId: '丙班', name: '合成丙班', test: false },
            ] }),
          };
          return <main style={{ padding: 12 }}>
            <ZuvioExams api={zApi} moodEnabled={true} platform={{ api, courseId: '${COURSE_ID}', directory }} />
          </main>;
        }
        createRoot(document.getElementById('root')).render(<Host />);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    outfile: 'app.js',
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  }).outputFiles;
  return {
    js: outputFiles.find((f) => f.path.endsWith('.js'))!.text,
    css: outputFiles.find((f) => f.path.endsWith('.css'))!.text,
  };
}

test('第一段路由與開考流程：教師誤點學生連結不跳首頁、考卷列直入與重整定位、分秒編輯與學生各狀態', async () => {
  const { js, css } = buildFixtureAssets();
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url!, 'http://127.0.0.1').pathname;
    if (pathname === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }).end(js);
      return;
    }
    if (pathname === '/app.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
      '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><main id="root"></main><script src="/app.js"></script>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/`;
  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // 1. 教師帳號個人資料載入期間打開學生網址 -> 顯示確認身分中，學生作答 API 次數為 0；載入完成即進教師分流頁
    await page.goto(baseUrl);
    await page.evaluate(() => (window as any).setPqFixture({ role: 'teacher', authLoading: true, studentCalls: [] }));
    await page.goto(`${baseUrl}#/course/${COURSE_ID}/quiz/${SITTING_ID}`);
    await page.reload();
    await page.getByText('正在確認登入身分…').waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).studentCalls.length), 0);

    await page.evaluate(() => (window as any).setPqFixture({ authLoading: false }));
    await page.reload();
    await page.getByRole('heading', { name: '這是學生小考連結' }).waitFor();
    assert.equal(await page.locator('[data-teacher-overview]').count(), 0);
    await page.getByRole('button', { name: '返回本場管理' }).click();
    await page.locator('[data-quiz-teacher="prepare"]').waitFor();
    assert.ok(await page.getByText('16 分 30 秒').first().isVisible());

    // 2. 待公告（prepared）只顯示「預覽學生等待畫面」與作答時長，不顯示預估截止、複製連結、放大 QR；390 預設與特大通過
    await page.getByText('作答時長：16 分 30 秒').waitFor();
    assert.equal(await page.getByText(/現在開放將於/).count(), 0);
    assert.equal(await page.getByRole('button', { name: '複製學生連結' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: '放大 QR' }).count(), 0);
    for (const scale of ['default', 'xlarge'] as const) {
      await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s === 'xlarge' ? '1.3' : '1'), scale);
      const overflowPrep = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflowPrep <= 1, `prepare 390 ${scale} overflow=${overflowPrep}`);
      const btnH = await page.locator('.pq-teacher button').evaluateAll((els) => els.filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().height));
      assert.ok(btnH.every((h) => h >= 44));
      const outDir = process.env.PQ_EVIDENCE_DIR;
      if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: path.join(outDir, `prepare-390-${scale}.png`), animations: 'disabled' });
      }
    }
    await page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1'));

    await page.getByRole('button', { name: '預覽學生等待畫面' }).click();
    await page.getByRole('region', { name: '教師唯讀學生畫面預覽' }).getByRole('heading', { name: '等待老師開放' }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).studentCalls.length), 0);
    await page.getByRole('button', { name: '關閉學生畫面預覽' }).click();

    await page.getByLabel('作答限時（分）').fill('10');
    await page.getByLabel('作答限時（秒）').fill('0');
    await page.getByText('尚未儲存（將改為 10 分）').waitFor();
    assert.equal(await page.getByRole('button', { name: '公告給學生' }).isDisabled(), true);
    await page.getByRole('button', { name: '儲存限時' }).click();
    await page.getByRole('button', { name: '公告給學生' }).waitFor();
    assert.equal(await page.getByRole('button', { name: '公告給學生' }).isDisabled(), false);

    // 2b. 公告後（announced）才出現複製連結與小 QR（點一下原地放大並自動遮名，Esc 縮回）；開放後才出現實際截止
    await page.getByRole('button', { name: '公告給學生' }).click();
    await page.getByRole('button', { name: '開放作答' }).waitFor();
    await page.getByRole('button', { name: '複製學生連結' }).waitFor();
    const smallQr = page.getByRole('button', { name: '放大 QR' });
    assert.equal(await smallQr.getAttribute('aria-expanded'), 'false');
    await smallQr.click();
    const bigQr = page.getByRole('button', { name: '縮小 QR' });
    await bigQr.waitFor();
    assert.equal(await bigQr.getAttribute('aria-expanded'), 'true');
    await page.locator('.pq-qr-pane').waitFor();
    await page.getByText('遮名（QR 放大時自動）').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.pq-qr-pane').count(), 0);
    assert.equal(await page.getByRole('button', { name: '放大 QR' }).getAttribute('aria-expanded'), 'false');
    assert.equal(await page.getByText(/現在開放將於/).count(), 0);

    await page.getByRole('button', { name: '開放作答' }).click();
    await page.locator('[data-quiz-teacher="monitor"]').waitFor();
    await page.getByText(/剩餘・.*截止/).waitFor();
    await page.evaluate(() => (window as any).setPqFixture({ quizState: 'prepared', baseSeconds: 600 }));

    // 3. 重新整理後仍停在同一課程與場次
    await page.reload();
    await page.locator('[data-quiz-teacher="prepare"]').waitFor();
    assert.ok(page.url().includes(`sittingId=${SITTING_ID}`));

    // 4. 從「考卷與場次」場次列直接進入，重整後保留定位，返回回到考卷明細
    await page.getByRole('tab', { name: '考卷與場次' }).click();
    await page.getByRole('row').filter({ hasText: '合成第一卷' }).getByRole('button', { name: '開啟' }).click();
    await page.getByRole('row').filter({ hasText: '甲班 第1次' }).getByRole('button', { name: '管理本班場次' }).click();
    await page.locator('[data-quiz-teacher="prepare"]').waitFor();
    await page.reload();
    await page.locator('[data-quiz-teacher="prepare"]').waitFor();
    await page.getByRole('button', { name: '← 合成第一卷' }).click();
    await page.getByRole('heading', { name: '合成第一卷' }).waitFor();

    // 5. 從「班級小考」進入與返回保留原路徑
    await page.getByRole('tab', { name: '班級小考' }).click();
    await page.getByRole('button', { name: '合成甲班' }).click();
    await page.getByRole('button', { name: /合成第一卷・甲班 第1次/ }).click();
    await page.locator('[data-quiz-teacher="prepare"]').waitFor();
    await page.getByRole('button', { name: '← 合成甲班的小考' }).click();
    await page.getByRole('heading', { name: '合成甲班的小考' }).waitFor();

    // 5b. 阻擋 1：舊 Zuvio 場次（含 careList）班級／考卷四組合 + 缺 examId 舊連結 + 不存在場次，全程 0 次平台小考 API
    await page.evaluate(() => (window as any).setPqFixture({ includePlatformInList: false, platformCalls: [] }));
    await page.getByRole('button', { name: '← 班級列表' }).click();
    await page.getByRole('button', { name: '合成丙班' }).click();
    await page.getByRole('button', { name: /合成Zuvio卷・丙班 Zuvio/ }).click();
    await page.getByRole('button', { name: '匯入成績' }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).platformCalls.length), 0);
    await page.reload();
    await page.getByRole('button', { name: '匯入成績' }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).platformCalls.length), 0);
    await page.getByRole('button', { name: '← 合成丙班的小考' }).click();
    await page.getByRole('heading', { name: '合成丙班的小考' }).waitFor();

    await page.getByRole('tab', { name: '考卷與場次' }).click();
    await page.getByRole('row').filter({ hasText: '合成Zuvio卷' }).getByRole('button', { name: '開啟' }).click();
    await page.getByRole('button', { name: '匯入成績' }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: '匯入成績' }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).platformCalls.length), 0);

    // 缺 examId 舊網址（從班級列表找回）
    await page.goto(`${baseUrl}#zuvio?course=${COURSE_ID}&sub=classes&classId=${encodeURIComponent('丙班')}&sittingId=${ZUVIO_SITTING_ID}`);
    await page.reload();
    await page.getByRole('button', { name: '匯入成績' }).waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).platformCalls.length), 0);
    await page.getByRole('button', { name: '← 合成丙班的小考' }).click();
    await page.getByRole('heading', { name: '合成丙班的小考' }).waitFor();

    // 不存在的 sittingId（缺 examId）-> 顯示「找不到這場小考」且可返回班級列表，0 次平台 API
    await page.goto(`${baseUrl}#zuvio?course=${COURSE_ID}&sub=classes&classId=${encodeURIComponent('丙班')}&sittingId=${MISSING_SITTING_ID}`);
    await page.reload();
    await page.getByText('找不到這場小考').waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('pqRouteFixture')!).platformCalls.length), 0);
    await page.getByRole('button', { name: '← 班級列表' }).click();
    await page.getByRole('heading', { name: '合成丙班的小考' }).waitFor();
    await page.evaluate(() => (window as any).setPqFixture({ includePlatformInList: true }));

    // 6. 未授權教師打開學生連結 -> 顯示無權限提示，不進控制頁
    await page.evaluate(() => (window as any).setPqFixture({ role: 'teacher', authorized: false }));
    await page.goto(`${baseUrl}#/course/${COURSE_ID}/quiz/${SITTING_ID}`);
    await page.reload();
    await page.getByText(/沒有這門課的教師管理權限/).waitFor();

    // 7. 學生連結：登入前保留網址 -> 登入後顯示未公告 / 撤回 / 候考 / 可作答 / 結束 / 錯班
    await page.evaluate(() => (window as any).setPqFixture({ role: 'student', signedIn: false, enrolled: true, studentClass: '甲班', quizState: 'prepared', withdrawn: false }));
    await page.reload();
    await page.getByRole('button', { name: '使用學校 Google 帳號登入' }).click();
    await page.getByRole('heading', { name: '小考尚未公告' }).waitFor();
    assert.ok(page.url().includes(`#/course/${COURSE_ID}/quiz/${SITTING_ID}`));

    await page.evaluate(() => (window as any).setPqFixture({ withdrawn: true }));
    await page.getByRole('button', { name: '重新檢查' }).click();
    await page.getByRole('heading', { name: '公告已撤回' }).waitFor();

    await page.evaluate(() => (window as any).setPqFixture({ quizState: 'announced', withdrawn: false }));
    await page.getByRole('button', { name: '重新檢查' }).click();
    await page.getByRole('heading', { name: '等待老師開放' }).waitFor();

    await page.evaluate(() => (window as any).setPqFixture({ quizState: 'open' }));
    await page.getByRole('button', { name: '重新檢查' }).click();
    await page.getByRole('button', { name: '開始作答' }).waitFor();

    await page.evaluate(() => (window as any).setPqFixture({ quizState: 'released' }));
    await page.getByRole('button', { name: '重新檢查' }).click();
    await page.getByRole('heading', { name: '小考已結束' }).waitFor();

    // 錯班與未列入課程名冊
    await page.evaluate(() => (window as any).setPqFixture({ studentClass: '乙班' }));
    await page.getByRole('button', { name: '重新檢查' }).click();
    await page.getByRole('heading', { name: '帳號或班級不符' }).waitFor();
    await page.getByRole('button', { name: '切換帳號' }).waitFor();

    await page.evaluate(() => (window as any).setPqFixture({ enrolled: false }));
    await page.reload();
    await page.getByRole('heading', { name: '帳號或班級不符' }).waitFor();

    // 390px 預設＋特大（1.3x）閱讀規範檢查：文字字級、按鈕點擊高 >= 44px、無橫向溢出
    for (const scale of ['default', 'xlarge'] as const) {
      await page.evaluate((s) => {
        document.documentElement.style.setProperty('--font-scale', s === 'xlarge' ? '1.3' : '1');
      }, scale);
      const metrics = await page.evaluate((s) => {
        const minFactor = s === 'xlarge' ? 1.3 : 1;
        const root = document.querySelector('[data-quiz-screen]')!;
        const failed: string[] = [];
        for (const el of root.querySelectorAll('h1,p,button')) {
          const size = parseFloat(getComputedStyle(el).fontSize);
          const req = el.matches('h1') ? 21 : 18;
          if (size + 0.1 < req * minFactor) failed.push(`${el.tagName}:${size}`);
          if (el.matches('button') && el.getBoundingClientRect().height < 44) failed.push(`btnH:${el.getBoundingClientRect().height}`);
        }
        if (document.documentElement.scrollWidth - innerWidth > 1) failed.push(`overflow:${document.documentElement.scrollWidth - innerWidth}`);
        return failed;
      }, scale);
      assert.deepEqual(metrics, [], `390px ${scale} readability failed`);
      const outDir = process.env.PQ_EVIDENCE_DIR;
      if (outDir) {
        fs.mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: path.join(outDir, `student-error-390-${scale}.png`), animations: 'disabled' });
      }
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
