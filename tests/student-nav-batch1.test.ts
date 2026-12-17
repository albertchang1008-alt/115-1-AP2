import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { chromium, type Page } from 'playwright';
import { phases, studentPhaseLabel, type Activity } from '../shared/model';
import { parseStudentRoute } from '../src/studentRoute';
import { defaultTab, resolveUnitTab } from '../src/Student';

const bundle = buildSync({
  entryPoints: ['tests/fixtures/student-nav-batch1.tsx'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;

const cssPromise = fs.readFile(new URL('../src/style.css', import.meta.url), 'utf8')
  .then((raw) => raw.replace(/^@import[^;]+;\s*/, ''));

async function launchBrowser() {
  return process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
}

async function openApp(page: Page, mode: 'student' | 'preview' = 'student', initialHash = '') {
  page.setDefaultTimeout(8_000);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'student-nav.test') {
      if (url.pathname.endsWith('.html')) {
        return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1>測試教材</h1>' });
      }
      return route.fulfill({
        contentType: 'text/html',
        body: '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
      });
    }
    return route.abort();
  });
  await page.goto(`https://student-nav.test/${initialHash}`);
  await page.addStyleTag({ content: await cssPromise });
  await page.addScriptTag({ type: 'module', content: bundle });
  if (mode === 'preview') {
    await page.waitForFunction(() => !!(window as any).navBatch1Test);
    await page.evaluate(() => (window as any).navBatch1Test.mount('preview'));
  }
  await page.locator('.progress-unit, .unit-tabs').first().waitFor();
}

test('studentPhaseLabel 與教師階段文案：全圖表顯示資訊圖表、混雜類型顯示課後', () => {
  assert.equal(phases.after, '課後（學生端顯示：資訊圖表）');
  const htmlOnly: Activity[] = [
    { id: 'a1', title: '圖表1', type: 'html', tracking: 'interactive', phase: 'after', url: '', description: '' },
    { id: 'a2', title: '閱讀2', type: 'html', phase: 'after', url: '', description: '' },
  ];
  const mixedWithYoutube: Activity[] = [
    ...htmlOnly,
    { id: 'v1', title: '影片', type: 'youtube', phase: 'after', url: 'https://youtu.be/abcdefghijk', description: '' },
  ];
  const mixedWithLink: Activity[] = [
    ...htmlOnly,
    { id: 'l1', title: '連結', type: 'link', phase: 'after', url: 'https://example.com', description: '' },
  ];
  const mixedWithReflection: Activity[] = [
    ...htmlOnly,
    { id: 'r1', title: '反思', type: 'reflection', phase: 'after', url: '', description: '' },
  ];
  assert.equal(studentPhaseLabel('before', htmlOnly), '課前');
  assert.equal(studentPhaseLabel('during', htmlOnly), '課堂');
  assert.equal(studentPhaseLabel('after', htmlOnly), '資訊圖表');
  assert.equal(studentPhaseLabel('post', htmlOnly), '資訊圖表');
  assert.equal(studentPhaseLabel('after', mixedWithYoutube), '課後');
  assert.equal(studentPhaseLabel('after', mixedWithLink), '課後');
  assert.equal(studentPhaseLabel('after', mixedWithReflection), '課後');
  assert.equal(studentPhaseLabel('after', []), '課後');
});

test('parseStudentRoute 與 resolveUnitTab：不帶 tab 走 defaultTab，空階段舊網址改走 defaultTab', () => {
  assert.deepEqual(parseStudentRoute('#/course/c/unit/u', 'c'), { kind: 'unit', unitId: 'u' });
  assert.deepEqual(parseStudentRoute('#/course/c/unit/u?tab=class', 'c'), { kind: 'unit', unitId: 'u', tab: 'class' });
  assert.deepEqual(parseStudentRoute('#/course/c/unit/u?tab=practice&focus=cat1', 'c'), { kind: 'unit', unitId: 'u', tab: 'practice', focus: 'cat1' });

  const noClassChapter = {
    activities: [
      { id: 'pre1', title: '課前', type: 'html' as const, phase: 'before' as const, url: '', description: '' },
      { id: 'post1', title: '圖表', type: 'html' as const, phase: 'after' as const, url: '', description: '' },
    ],
  };
  const progressDonePre = { units: {}, activities: { 'chapter:DG_pre1': { position: 1, completed: true, updatedAt: 1 } } };
  assert.equal(defaultTab(noClassChapter, progressDonePre, 'chapter:DG'), 'pre');
  assert.equal(resolveUnitTab(noClassChapter, progressDonePre, 'chapter:DG', 'class'), 'pre');
  assert.equal(resolveUnitTab(noClassChapter, progressDonePre, 'chapter:DG', 'practice'), 'practice');
});

test('首頁清單整列可點、無空心圓圈、課後改名、鎖定不可點、分頁與 focus 行為', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openApp(page, 'student');

    // 展開「消化」單元卡（含已達標、進行中、未開始分類，以及已完成課前、純圖表課後、選做閱讀）
    const dgCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '消化', exact: true }) });
    await dgCard.getByRole('button', { name: '展開消化' }).click();

    // 拿掉空心圓圈；已達標、進行中仍有圖示與文字
    assert.equal(await dgCard.locator('.progress-item svg.lucide-circle, .progress-item svg.lucide-circle-dashed').count(), 0);
    const partialItem = dgCard.getByRole('button', { name: /^胃與消化酶.*去練習/ });
    assert.equal(await partialItem.locator('.partial-circle').count(), 1);
    assert.match(await partialItem.innerText(), /最高 65・還差 15 分/);
    assert.match(await partialItem.innerText(), /去練習 ›/);

    // 收合在「已達標 1 個」內的分類也可點，右側文字「再練習 ›」，有 CheckCircle2 圖示
    await dgCard.locator('.completed-items summary').filter({ hasText: '已達標 1 個' }).click();
    const doneItem = dgCard.getByRole('button', { name: /消化系統總覽.*再練習/ });
    assert.equal(await doneItem.locator('svg.lucide-check-circle-2, svg.lucide-circle-check').count(), 1);
    assert.match(await doneItem.innerText(), /已達標/);
    assert.match(await doneItem.innerText(), /再練習 ›/);

    // 學習活動（含選做）整列可點，右側「開啟 ›」；純 html 課後顯示「資訊圖表」
    assert.match(await dgCard.locator('.activity-phase h5').innerText(), /^資訊圖表・0 \/ 1 完成$/);
    const infoBtn = dgCard.getByRole('button', { name: /口腔與吞嚥圖表.*開啟/ });
    assert.match(await infoBtn.innerText(), /開啟 ›/);
    await dgCard.locator('.optional-activities summary').click();
    const optBtn = dgCard.getByRole('button', { name: /胃酸調節閱讀.*開啟/ });
    assert.match(await optBtn.innerText(), /開啟 ›/);

    // 混有影片的「內分泌」仍顯示「課後」
    const enCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '內分泌', exact: true }) });
    await enCard.getByRole('button', { name: '展開內分泌' }).click();
    assert.match(await enCard.locator('.activity-phase h5').innerText(), /^課後・0 \/ 1 完成$/);

    // 未開放（鎖定）項目不可點
    const lockedCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '選看鎖定', exact: true }) });
    await lockedCard.getByRole('button', { name: '展開選看鎖定' }).click();
    assert.equal(await lockedCard.locator('button.progress-item').count(), 0);
    assert.equal(await lockedCard.locator('.progress-item.locked').count(), 2);

    // 點「消化」的「胃與消化酶」進練習：該主題在最上方並展開，其他收在「其他主題（2）」，保留亮起 2 秒
    await partialItem.click();
    await page.locator('.practice-row').first().waitFor();
    assert.match(page.url(), /\?tab=practice&focus=dg-partial$/);
    assert.deepEqual(await page.locator('.practice-row-title strong').allTextContents(), ['胃與消化酶']);
    assert(await page.locator('#practice-dg-partial').evaluate((el) => el.classList.contains('focus-pulse')));
    assert(await page.locator('#practice-dg-partial .practice-action-group').evaluate((el) => el.classList.contains('mobile-open')));
    await page.getByRole('button', { name: /展開其他主題（2）/ }).click();
    assert.deepEqual(await page.locator('.practice-row-title strong').allTextContents(), ['胃與消化酶', '肝膽胰功能', '消化系統總覽']);

    // 無課堂內容的「消化」不顯示「課堂」分頁，純圖表顯示「資訊圖表」分頁
    const tabLabels = await page.locator('.unit-tabs button').allInnerTexts();
    assert(tabLabels.some((t) => t.startsWith('課前')));
    assert(!tabLabels.some((t) => t.startsWith('課堂')));
    assert(tabLabels.some((t) => t.startsWith('資訊圖表')));
    assert(tabLabels.some((t) => t.startsWith('練習')));

    // 自行點「練習」分頁（無 focus）維持現有清單（手機上已達標預設收合）
    await page.getByRole('tab', { name: /^練習/ }).click();
    assert.deepEqual(await page.locator('.practice-row-title strong').allTextContents(), ['胃與消化酶', '肝膽胰功能']);

    // 回到首頁，測試從「已達標」主題點進練習在手機也看得到（卡片展開狀態會保留）
    await page.getByRole('button', { name: '返回課程' }).click();
    if ((await dgCard.locator('.expand').getAttribute('aria-expanded')) !== 'true') await dgCard.locator('.expand').click();
    await dgCard.locator('.completed-items summary').filter({ hasText: '已達標 1 個' }).click();
    await dgCard.getByRole('button', { name: /消化系統總覽.*再練習/ }).click();
    await page.locator('#practice-dg-done').waitFor();
    assert.deepEqual(await page.locator('.practice-row-title strong').allTextContents(), ['消化系統總覽']);

    // 回到首頁，測試「血液」有課堂活動時仍顯示「課堂」分頁；點標題不帶 tab 走 defaultTab
    await page.getByRole('button', { name: '返回課程' }).click();
    const bloodCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '血液', exact: true }) });
    await bloodCard.locator('.progress-unit-title').click();
    await page.locator('.unit-tabs').waitFor();
    assert(!page.url().includes('?tab='));
    const bloodTabs = await page.locator('.unit-tabs button').allInnerTexts();
    assert(bloodTabs.some((t) => t.startsWith('課堂')));
    assert.equal(await page.getByRole('tab', { name: /^課堂/ }).getAttribute('aria-selected'), 'true');

    // 藍色「還沒完成：…」按鈕指向活動時直接開該活動
    await page.getByRole('button', { name: '返回課程' }).click();
    await bloodCard.getByRole('button', { name: /還沒完成：血流課堂互動圖/ }).click();
    await page.locator('.reading-page').waitFor();
    assert.match(page.url(), /\/unit\/rbc\/activity\/blood-class$/);

    // 點選做活動整列也能直接開活動
    await page.getByRole('button', { name: '離開閱讀' }).click();
    await page.getByRole('button', { name: '返回課程' }).click();
    if ((await dgCard.locator('.expand').getAttribute('aria-expanded')) !== 'true') await dgCard.locator('.expand').click();
    await dgCard.locator('.optional-activities summary').click();
    await dgCard.getByRole('button', { name: /胃酸調節閱讀.*開啟/ }).click();
    await page.locator('.reading-page').waitFor();
    assert.match(page.url(), /\/unit\/dg-done\/activity\/dg-info-2$/);

    // 舊網址 ?tab=class 在無課堂活動的單元導回 defaultTab，不顯示空白頁
    await openApp(page, 'student', '#/course/nav-batch1/unit/dg-done?tab=class');
    // 只換 hash 不會重新載入文件：先等前一頁換掉、進度載入並導到「資訊圖表」，再檢查沒有空白頁
    await page.getByRole('tab', { name: /^資訊圖表/, selected: true }).waitFor();
    assert.equal(await page.locator('.unit-tabs ~ [role="tabpanel"] .empty').count(), 0);

    // 預覽模式與學生行為一致（focus 到主題置頂、單元標題走 defaultTab）
    await openApp(page, 'preview');
    const previewDg = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '消化', exact: true }) });
    if ((await previewDg.locator('.expand').getAttribute('aria-expanded')) !== 'true') await previewDg.locator('.expand').click();
    await previewDg.getByRole('button', { name: /^胃與消化酶.*去練習/ }).click();
    await page.locator('#practice-dg-partial').waitFor();
    assert.deepEqual(await page.locator('.practice-row-title strong').allTextContents(), ['胃與消化酶']);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('寬度 320–1024px 與預設／特大字級無水平溢出、按鈕不被切掉且點擊高度 ≥44px', async () => {
  const browser = await launchBrowser();
  const evidenceDir = process.env.STUDENT_NAV_EVIDENCE;
  if (evidenceDir) await fs.mkdir(evidenceDir, { recursive: true });
  try {
    const widths = evidenceDir ? [360, 390, 640, 768, 1024] : [320, 360, 390, 640, 768, 850, 1024];
    for (const width of widths) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await openApp(page, 'student');

      for (const [scaleName, scale] of [['default', '1'], ['xlarge', '1.3']] as const) {
        await page.getByLabel('文字大小').selectOption(scaleName);
        await page.waitForFunction((s) => document.documentElement.style.getPropertyValue('--font-scale') === s, scale);

        // 首頁展開「消化」
        const dgCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '消化', exact: true }) });
        const expandBtn = dgCard.getByRole('button', { name: /消化/ }).first();
        if ((await expandBtn.getAttribute('aria-expanded')) !== 'true') await expandBtn.click();
        await dgCard.locator('.progress-item-button').first().waitFor();

        const homeCheck = await page.evaluate(() => {
          const doc = document.documentElement;
          const items = [...document.querySelectorAll('.progress-item-button')];
          const itemBoxes = items.map((el) => el.getBoundingClientRect());
          return {
            overflow: doc.scrollWidth > doc.clientWidth,
            minHeight: Math.min(...itemBoxes.map((b) => b.height)),
            allInViewport: itemBoxes.every((b) => b.left >= 0 && b.right <= doc.clientWidth + 0.5),
          };
        });
        assert.equal(homeCheck.overflow, false, `home ${width} ${scaleName} overflow`);
        assert(homeCheck.minHeight >= 44, `home ${width} ${scaleName} minHeight=${homeCheck.minHeight}`);
        assert(homeCheck.allInViewport, `home ${width} ${scaleName} clipped`);
        if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, `home-${width}-${scaleName}.png`), fullPage: true });

        // 從主題點進練習（每次先確保在首頁再點進）
        await dgCard.getByRole('button', { name: /^胃與消化酶.*去練習/ }).click();
        await page.locator('#practice-dg-partial').waitFor();

        const practiceCheck = await page.evaluate((w) => {
          const doc = document.documentElement;
          const tabList = document.querySelector('.unit-tabs')!;
          const tabs = [...tabList.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
          const settingsBox = document.querySelector('.student-settings-button')?.getBoundingClientRect();
          const tabsOverlapSettings = !!settingsBox && tabs.some((t) => !(t.right <= settingsBox.left || t.left >= settingsBox.right || t.bottom <= settingsBox.top || t.top >= settingsBox.bottom));
          const sameRow = w > 600 || tabs.every((t) => Math.abs(t.top - tabs[0].top) <= 2);
          const equalWidth = w > 600 || tabs.every((t) => Math.abs(t.width - tabs[0].width) <= 2);
          const rowButtons = [...document.querySelectorAll<HTMLButtonElement>('#practice-dg-partial button')].filter((b) => getComputedStyle(b).display !== 'none' && b.offsetParent !== null).map((b) => b.getBoundingClientRect());
          return {
            overflow: doc.scrollWidth > doc.clientWidth,
            tabOverflow: tabList.scrollWidth > tabList.clientWidth + 1,
            tabsFit: tabs.every((b) => b.left >= 0 && b.right <= doc.clientWidth + 0.5 && b.height >= 44),
            tabsOverlapSettings,
            sameRow,
            equalWidth,
            buttonsFit: rowButtons.every((b) => b.left >= 0 && b.right <= doc.clientWidth + 0.5),
          };
        }, width);
        assert.equal(practiceCheck.overflow, false, `practice ${width} ${scaleName} overflow`);
        assert.equal(practiceCheck.tabOverflow, false, `practice ${width} ${scaleName} tabOverflow`);
        assert(practiceCheck.tabsFit, `practice ${width} ${scaleName} tabsFit`);
        assert.equal(practiceCheck.tabsOverlapSettings, false, `practice ${width} ${scaleName} tabsOverlapSettings`);
        assert(practiceCheck.sameRow, `practice ${width} ${scaleName} sameRow`);
        assert(practiceCheck.equalWidth, `practice ${width} ${scaleName} equalWidth`);
        assert(practiceCheck.buttonsFit, `practice ${width} ${scaleName} buttonsFit`);
        if (evidenceDir) await page.screenshot({ path: path.join(evidenceDir, `practice-${width}-${scaleName}.png`), fullPage: true });

        await page.getByRole('button', { name: '返回課程' }).click();
        await page.locator('.progress-unit').first().waitFor();

        // 驗證 4 個分頁（血液：課前、課堂、資訊圖表、練習）在 320–600px 也維持單排等寬不溢出
        if (width <= 600) {
          const bloodCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '血液', exact: true }) });
          await bloodCard.locator('.progress-unit-title').click();
          await page.locator('.unit-tabs').waitFor();
          const fourTabCheck = await page.evaluate(() => {
            const doc = document.documentElement;
            const tabList = document.querySelector('.unit-tabs')!;
            const tabs = [...tabList.querySelectorAll('button')].map((b) => b.getBoundingClientRect());
            return {
              count: tabs.length,
              overflow: doc.scrollWidth > doc.clientWidth,
              sameRow: tabs.every((t) => Math.abs(t.top - tabs[0].top) <= 2),
              equalWidth: tabs.every((t) => Math.abs(t.width - tabs[0].width) <= 2),
            };
          });
          assert.equal(fourTabCheck.count, 4);
          assert.equal(fourTabCheck.overflow, false, `4-tab ${width} ${scaleName} overflow`);
          assert(fourTabCheck.sameRow, `4-tab ${width} ${scaleName} sameRow`);
          assert(fourTabCheck.equalWidth, `4-tab ${width} ${scaleName} equalWidth`);
          await page.getByRole('button', { name: '返回課程' }).click();
          await page.locator('.progress-unit').first().waitFor();
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('所有色系下清單右側動作文字對比 ≥4.5:1，且主按鈕懸停維持高對比白字', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    await openApp(page, 'student');
    const dgCard = page.locator('.progress-unit').filter({ has: page.getByRole('heading', { name: '消化', exact: true }) });
    await dgCard.getByRole('button', { name: '展開消化' }).click();

    const themes = ['blossom', 'blossom-rose', 'blossom-violet', 'ocean', 'forest', 'violet', 'night'];
    const parse = (rgb: string) => (rgb.match(/\d+/g) || []).slice(0, 3).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    for (const theme of themes) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      if (theme === 'night') {
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.progress-item-button')!).backgroundColor === 'rgb(18, 28, 38)');
      }
      const colors = await page.evaluate(() => {
        const btn = document.querySelector('.progress-item-button')!;
        const action = btn.querySelector('.progress-item-action')!;
        return { fg: getComputedStyle(action).color, bg: getComputedStyle(btn).backgroundColor };
      });
      const l1 = Math.max(lum(parse(colors.fg)), lum(parse(colors.bg)));
      const l2 = Math.min(lum(parse(colors.fg)), lum(parse(colors.bg)));
      const contrast = (l1 + 0.05) / (l2 + 0.05);
      assert(contrast >= 4.5, `${theme} contrast ${contrast.toFixed(2)} < 4.5`);
    }

    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'blossom'));
    await dgCard.getByRole('button', { name: /^胃與消化酶.*去練習/ }).click();
    await page.locator('#practice-dg-partial').waitFor();
    const primaryBtn = page.locator('#practice-dg-partial .practice-full.primary');
    await primaryBtn.hover();
    const hoverColors = await primaryBtn.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { color: cs.color, bg: cs.backgroundColor };
    });
    assert.equal(hoverColors.color, 'rgb(255, 255, 255)');
  } finally {
    await browser.close();
  }
});
