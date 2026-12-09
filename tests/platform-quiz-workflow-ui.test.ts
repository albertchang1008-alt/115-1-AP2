import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const EXAM_PLAT = '33333333-3333-4333-8333-333333333333';
const EXAM_ZUVIO = '44444444-4444-4444-8444-444444444444';
const EXAM_EMPTY = '55555555-5555-4555-8555-555555555555';
const SITTING_ZUVIO = '66666666-6666-4666-8666-666666666666';

function buildUiBundle() {
  const outputFiles = buildSync({
    stdin: {
      contents: `
        import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import ZuvioExams from './src/ZuvioExams';
        import { sampleZuvioApi } from './src/zuvioApi';
        import { SAMPLE_POOL } from './shared/zuvioSamplePool';
        import './src/style.css';
        import './src/zuvio-exams.css';
        import './src/platform-quiz.css';

        const base = sampleZuvioApi(SAMPLE_POOL);
        const exams = new Map();
        const items = SAMPLE_POOL.slice(0, 2).map((e) => ({
          questionId: e.question.id, unitId: e.unitId, version: e.version,
          optionOrder: e.question.options.map((o) => o.id), text: e.question.text, options: e.question.options, answer: e.question.answer,
        }));
        exams.set('${EXAM_PLAT}', {
          summary: { id: '${EXAM_PLAT}', title: '合成多班卷', createdAt: 1733500000000, count: 2, score: 5, archived: false, answerMode: 'platform', sittings: [] },
          view: { title: '合成多班卷', score: 5, items },
          classIds: ['甲班', '乙班'],
        });
        exams.set('${EXAM_EMPTY}', {
          summary: { id: '${EXAM_EMPTY}', title: '誤建空卷', createdAt: 1733500001000, count: 2, score: 5, archived: false, answerMode: 'platform', sittings: [] },
          view: { title: '誤建空卷', score: 5, items },
          classIds: ['甲班'],
        });
        exams.set('${EXAM_ZUVIO}', {
          summary: { id: '${EXAM_ZUVIO}', title: '舊Zuvio匯入卷', createdAt: 1733400000000, count: 2, score: 5, archived: true, answerMode: 'zuvio',
            sittings: [{ id: '${SITTING_ZUVIO}', label: '甲班 Zuvio場', date: '2026-12-01', classIds: ['甲班'], results: { importedAt: 1733400100000, revision: 1, matched: 10, counts: { notInRoster: 0, disabled: 0, wrongClass: 0, needTextId: 0, duplicate: 0 } } }] },
          view: { title: '舊Zuvio匯入卷', score: 5, items },
          classIds: ['甲班'],
        });

        const zApi = {
          ...base,
          sample: false,
          async pool() {
            return {
              entries: SAMPLE_POOL.slice(0, 4),
              excluded: {},
              usage: {},
              classes: ['甲班', '乙班', '丙班', 'test'],
              unitClasses: Object.fromEntries(SAMPLE_POOL.slice(0, 4).map((e) => [e.unitId, ['甲班', '乙班', '丙班', 'test']])),
            };
          },
          async listExams(includeArchived = false) {
            return [...exams.values()].map((x) => x.summary).filter((e) => includeArchived || !e.archived);
          },
          async listClassExams(classId) {
            return [...exams.values()].filter((x) => x.classIds.includes(classId) && !x.summary.archived).map((x) => x.summary);
          },
          async getExam(id) {
            const x = exams.get(id);
            if (!x) throw new Error('找不到考卷');
            return { summary: structuredClone(x.summary), view: x.view, csv: x.summary.answerMode === 'zuvio' ? 'csv' : null, classIds: [...x.classIds] };
          },
          async addExamClasses(id, addClassIds) {
            const x = exams.get(id);
            const added = addClassIds.filter((c) => !x.classIds.includes(c));
            x.classIds.push(...added);
            return { classIds: [...x.classIds], added };
          },
          async issueBatchToken() {
            const seq = ((window as any).__tokSeq = ((window as any).__tokSeq || 0) + 1);
            const now = Date.now();
            return { requestId: 'bt1.' + seq + '.' + now + '.' + (now + 604800000) + '.00000000000000000000000000000000.11111111111111111111111111111111', issuedAt: now, expiresAt: now + 604800000 };
          },
          async createSittingBatch(id, input) {
            if (!String(input.requestId || '').startsWith('bt1.')) throw Error('批次請求憑證無效，請重新取得');
            ((window as any).__batchReqs = (window as any).__batchReqs || []).push(input.requestId);
            const x = exams.get(id);
            const created = input.items.map((it, idx) => ({
              id: '00000000-0000-4000-8000-' + String(100 + idx).padStart(12, '0'),
              label: it.label, date: it.date, classIds: [it.classId], platformState: 'prepared',
            }));
            x.summary.sittings.push(...created);
            return { sittings: created };
          },
          async deleteSitting(id, sittingId) {
            const x = exams.get(id);
            x.summary.sittings = x.summary.sittings.filter((s) => s.id !== sittingId);
            return { ok: true };
          },
          async deleteExam(id) {
            exams.delete(id);
            return { ok: true };
          },
          async archive(id, archived) {
            exams.get(id).summary.archived = archived;
          },
          async fullReport() {
            return {
              report: { students: 10, questions: items.map((it) => ({ questionId: it.questionId, text: it.text, rate: 0.8, ok: 8 })), subunits: [{ unitId: items[0].unitId, title: '次單元', rate: 0.8 }], classes: [] },
              compare: null, moodEnabled: false,
            };
          },
        };

        const platformApi = {
          preview: false,
          async call(name, data = {}) {
            if (data && data.warm) return { ok: true };
            if (name === 'zuvioClassDirectory') {
              return [
                { classId: '甲班', name: '甲班', test: false },
                { classId: '乙班', name: '乙班', test: false },
                { classId: '丙班', name: '丙班', test: false },
                { classId: 'test', name: '測試班', test: true },
              ];
            }
            if (name === 'quizTeacherGet') {
              const found = [...exams.values()].flatMap((x) => x.summary.sittings.map((s) => ({ x, s }))).find((r) => r.s.id === data.sittingId);
              return {
                quiz: {
                  courseId: 'C', examId: found.x.summary.id, classId: found.s.classIds[0],
                  title: found.x.summary.title, label: found.s.label, itemCount: 2,
                  state: found.s.platformState || 'prepared', round: 0, ctl: 1, baseSeconds: 600,
                  extendSeconds: 0, openedAt: 0, deadline: 0, finalDeadline: 0, extensions: {}, makeupIds: [],
                  releasedRound: -1, releasedAt: 0, releasedAtByRound: {}, closedAt: 0,
                },
                monitor: {
                  state: found.s.platformState || 'prepared', round: 0, ctl: 1, deadline: 0, finalDeadline: 0,
                  makeupIds: [], prep: 'none', students: { S1: { name: '合成甲' } },
                },
              };
            }
            if (name === 'quizControl') {
              const found = [...exams.values()].flatMap((x) => x.summary.sittings.map((s) => ({ x, s }))).find((r) => r.s.id === data.sittingId);
              if (data.action === 'announce') found.s.platformState = 'announced';
              if (data.action === 'withdraw') found.s.platformState = 'prepared';
              return { ok: true };
            }
            return { ok: true };
          },
        };

        function Host() {
          const [toast, setToast] = useState('');
          const directory = {
            snapshot: () => [{ classId: '甲班', name: '甲班', test: false }],
            refresh: async () => ({ classes: [{ classId: '甲班', name: '甲班', test: false }] }),
          };
          return <main style={{ padding: 12 }}>
            {toast && <div role="status">{toast}</div>}
            <ZuvioExams api={zApi} notify={setToast} moodEnabled={false} platform={{ api: platformApi, courseId: 'C', directory }} />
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

test('第二段 UI：追加班級、三班批次建場與覆寫、撤回公告、刪除場次與空卷、封存篩選還原與舊Zuvio回歸', async () => {
  const { js, css } = buildUiBundle();
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url!, 'http://127.0.0.1').pathname;
    if (pathname === '/app.js') return res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' }).end(js);
    if (pathname === '/app.css') return res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(css);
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

    await page.goto(baseUrl);
    await page.getByRole('tab', { name: '考卷與場次' }).click();

    // 1. 刪除誤建空卷（確認對話框列出範圍）
    await page.getByRole('row').filter({ hasText: '誤建空卷' }).getByRole('button', { name: '刪除考卷' }).click();
    await page.getByRole('alertdialog', { name: '確認刪除未使用考卷' }).getByRole('button', { name: '確認刪除考卷' }).click();
    await page.getByRole('row').filter({ hasText: '合成多班卷' }).waitFor();
    assert.equal(await page.getByRole('row').filter({ hasText: '誤建空卷' }).count(), 0);

    // 2. 開啟合成多班卷 -> 追加丙班（確認測試班被禁用）
    await page.getByRole('row').filter({ hasText: '合成多班卷' }).getByRole('button', { name: '開啟' }).click();
    await page.getByRole('button', { name: '追加可使用班級' }).click();
    assert.equal(await page.getByLabel(/test/).isDisabled(), true);
    await page.getByLabel('丙班').check();
    await page.getByRole('button', { name: '確認追加（1 班）' }).click();
    await page.getByText('可使用班級：甲班、乙班、丙班').waitFor();

    // 3. 選一班後全選、清除、再全選班級，逐班覆寫乙班限時為 16 分 30 秒，確認實際送出使用伺服器憑證（非舊 UUID）
    await page.getByLabel('甲班').check();
    await page.getByRole('button', { name: '全選班級' }).click();
    await page.getByRole('button', { name: '清除' }).click();
    await page.getByRole('button', { name: '全選班級' }).click();
    await page.getByLabel('乙班 限時（分）').fill('16');
    await page.getByLabel('乙班 限時（秒）').fill('30');
    await page.getByText('16 分 30 秒').waitFor();
    await page.getByRole('button', { name: '批次建立場次（3 班）' }).click();
    await page.getByRole('row').filter({ hasText: '丙班 第1次' }).waitFor();
    assert.equal(await page.evaluate(() => (window as any).__batchReqs.length), 1);
    assert.ok(await page.evaluate(() => String((window as any).__batchReqs[0]).startsWith('bt1.')));

    // 4. 進入甲班場次 -> 公告 -> 撤回公告 -> 返回刪除此場次（乙、丙場次保留）
    await page.getByRole('row').filter({ hasText: '甲班 第1次' }).getByRole('button', { name: '管理本班場次' }).click();
    await page.getByRole('button', { name: '公告給學生' }).click();
    await page.getByRole('button', { name: '撤回公告' }).waitFor();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: '撤回公告' }).click();
    await page.getByRole('button', { name: '公告給學生' }).waitFor();
    await page.getByRole('button', { name: '← 合成多班卷' }).click();

    await page.getByRole('row').filter({ hasText: '甲班 第1次' }).getByRole('button', { name: '刪除場次' }).click();
    await page.getByRole('alertdialog', { name: '確認刪除場次' }).getByRole('button', { name: '確認刪除場次' }).click();
    assert.equal(await page.getByRole('row').filter({ hasText: '甲班 第1次' }).count(), 0);
    assert.equal(await page.getByRole('row').filter({ hasText: '乙班 第1次' }).count(), 1);
    assert.equal(await page.getByRole('row').filter({ hasText: '丙班 第1次' }).count(), 1);

    // 5. 切換「已封存」篩選 -> 開啟舊 Zuvio 匯入卷並查看報表與匯入按鈕回歸 -> 還原考卷
    await page.getByRole('button', { name: '← 考卷列表' }).click();
    await page.getByRole('button', { name: /已封存/ }).click();
    await page.getByRole('row').filter({ hasText: '舊Zuvio匯入卷' }).getByRole('button', { name: '開啟' }).click();
    await page.getByRole('button', { name: '查看本卷報表' }).click();
    await page.getByRole('heading', { name: /場次摘要/ }).waitFor();
    await page.getByRole('button', { name: '還原考卷' }).click();
    await page.getByRole('button', { name: '封存考卷' }).waitFor();
    await page.getByRole('row').filter({ hasText: '甲班 Zuvio場' }).getByRole('button', { name: '重新匯入' }).waitFor();

    // 390px 畫面無橫向溢位
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, `unexpected 390px overflow: ${overflow}`);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
