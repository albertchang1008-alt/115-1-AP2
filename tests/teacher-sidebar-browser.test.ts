import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test(
  '側欄收合實機操作：未儲存編輯與捲動位置切換兩次仍保留、重整後維持收合，且夜間統計卡不使用白底',
  { timeout: 60000 },
  async () => {
    const entry = `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import App from './src/App';
      import { memoryApi, sampleCourse, sampleQuestions } from './src/service';
      import './src/style.css';
      const course = { ...sampleCourse(), id: 'sidebar-test', title: '側欄測試課', term: '115-1' };
      const base = memoryApi(course, sampleQuestions);
      const api = {
        preview: true,
        async call(name: string, data: any = {}) {
          if (name === 'bootstrap') {
            return {
              profile: { uid: 't1', email: 't@example.edu', name: '測試教師', studentId: 'T', classId: course.classIds[0], teacher: true, enabled: true },
              courses: [course],
            };
          }
          if (name === 'getReports') return { rows: [], job: null };
          return base.call(name, data);
        },
      };
      createRoot(document.getElementById('root')!).render(
        <App initialApi={api} signals={{ watch: () => () => {}, recheck: async () => null }} />,
      );
    `;
    const built = await build({
      stdin: { contents: entry, resolveDir: process.cwd(), loader: 'tsx', sourcefile: 'sidebar-browser.tsx' },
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
    const browser = await chromium.launch(
      process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : { channel: 'chrome' },
    ).catch(() => chromium.launch());

    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      await page.route('**/*', (r) => (r.request().url().startsWith(baseUrl) ? r.continue() : r.abort()));

      // D-13: 在課程與教材輸入未儲存文字並往下捲，切換側欄兩次，文字與捲動位置保留；重整後維持收合狀態。
      await page.goto(baseUrl + '#courses');
      const titleInput = page.locator('label.field:has-text("課程名稱") input');
      await titleInput.waitFor({ timeout: 10000 });
      await titleInput.fill('尚未儲存的編輯文字-保留測試');
      await page.evaluate(() => window.scrollTo(0, 420));
      await page.waitForTimeout(100);
      const scroll0 = await page.evaluate(() => window.scrollY);
      assert.ok(scroll0 > 200, `預期已往下捲動，實際 scrollY=${scroll0}`);

      // 第 1 次切換：展開 -> 收合
      await page.locator('.sidebar-collapse').click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.app.sidebar-collapsed').count(), 1);
      assert.equal(await titleInput.inputValue(), '尚未儲存的編輯文字-保留測試');
      assert.equal(await page.evaluate(() => window.scrollY), scroll0);

      // 第 2 次切換：收合 -> 展開
      await page.locator('.sidebar-collapse').click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator('.app.sidebar-collapsed').count(), 0);
      assert.equal(await titleInput.inputValue(), '尚未儲存的編輯文字-保留測試');
      assert.equal(await page.evaluate(() => window.scrollY), scroll0);

      // 再次收合後重整，確認還原收合狀態。
      await page.locator('.sidebar-collapse').click();
      await page.waitForTimeout(100);
      await page.reload();
      await page.locator('.app.sidebar-collapsed').waitFor({ timeout: 10000 });
      assert.equal(await page.locator('.sidebar-collapse').getAttribute('aria-expanded'), 'false');

      // D-12: 切換至夜間色系，確認首頁 .metric 不是白底且文字清楚。
      await page.goto(baseUrl + '#overview');
      await page.locator('.metric').first().waitFor({ timeout: 10000 });
      await page.locator('.topbar select[aria-label="系統色系"]').selectOption('night');
      await page.waitForTimeout(100);
      const metricColors = await page.evaluate(() => {
        const card = document.querySelector('.metric')!;
        const span = card.querySelector('span')!;
        const strong = card.querySelector('strong')!;
        const small = card.querySelector('small')!;
        return {
          bg: getComputedStyle(card).backgroundColor,
          span: getComputedStyle(span).color,
          strong: getComputedStyle(strong).color,
          small: getComputedStyle(small).color,
        };
      });
      assert.equal(metricColors.bg, 'rgb(29, 43, 56)'); // #1d2b38
      assert.notEqual(metricColors.span, metricColors.bg);
      assert.notEqual(metricColors.strong, metricColors.bg);
      assert.notEqual(metricColors.small, metricColors.bg);

      await ctx.close();
    } finally {
      await browser.close();
      server.close();
    }
  },
);
