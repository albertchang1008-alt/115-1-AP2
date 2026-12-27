// 完成度看板 V2 畫面驗證：假資料、真實瀏覽器，1280 與 390 各跑一次。
// 截圖：node scripts/completion-board-verify.mjs --out <資料夾>
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import Papa from 'papaparse';
import { pathToFileURL } from 'node:url';
export async function verifyCompletionBoard(out = '') {
  if (out) await fs.mkdir(out, { recursive: true });
  const bundle = buildSync({
    entryPoints: ['tests/fixtures/completion-board.tsx'],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  // 字型由網路載入；測試不連外，改用系統字型。
  const css = (await fs.readFile('src/style.css', 'utf8')).replace(/@import url\([^)]*\);/g, '');
  const browser = await chromium.launch({ channel: 'chrome' });
  const check = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: out ? 2 : 1 }),
      errors = [],
      shots = [];
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await page.route('**/*', (r) =>
      r.request().url() === 'http://completion.test/'
        ? r.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>',
          })
        : r.abort(),
    );
    await page.goto('http://completion.test/');
    await page.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('course-completion-board-display', JSON.stringify({ statuses: ['inProgress'] }));
    });
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: bundle });
    const button = (name, exact = true) => page.getByRole('button', { name, exact });
    const calls = (name) =>
      page.evaluate((n) => window.completionTest.calls.filter((x) => !n || x.name === n).length, name);
    const layout = async (name, shoot = false) => {
      for (const scale of ['1', '1.3']) {
        await page.evaluate((s) => document.documentElement.style.setProperty('--font-scale', s), scale);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
          `${width}/${name}/字級${scale} 水平溢出`,
        );
      }
      await page.evaluate(() => document.documentElement.style.setProperty('--font-scale', '1'));
      if (out && shoot) {
        const file = `${name}-${width}.png`;
        await page.waitForTimeout(300); // 等按鈕變色動畫結束
        await page.screenshot({ path: path.join(out, file), fullPage: true });
        shots.push(file);
      }
    };
    const csv = async (target) => {
      const promise = page.waitForEvent('download');
      await target.click();
      const download = await promise;
      return {
        name: download.suggestedFilename(),
        rows: Papa.parse((await fs.readFile(await download.path(), 'utf8')).replace(/^\ufeff/, ''), {
          header: true,
          skipEmptyLines: true,
        }).data,
      };
    };
    const wide = width > 767;
    const table = page.getByRole('table', { name: '各班完成度比較' }),
      cards = page.getByRole('list', { name: '各班完成度比較卡片' });
    /** 畫面上看得到的各班數字：電腦讀表格，手機讀卡片。 */
    const shown = async () =>
      wide
        ? table.locator('tbody tr').evaluateAll((rs) =>
            rs.map((r) => [...r.querySelectorAll('td')].map((t) => t.textContent.trim())),
          )
        : cards.locator('li').evaluateAll((ls) =>
            ls.map((l) => [
              l.querySelector('h3 small')?.textContent.replace('人', '').trim(),
              ...[...l.querySelectorAll('dd')].map((d, i) => (i ? d.textContent.trim() : d.textContent.replace('人', '').trim())),
            ]),
          );
    const enter = (name) => button(wide ? `${name} ›` : name).click();

    // ---- 各班比較：打開即有數字 ----
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    assert.deepEqual([await calls(), await calls('getCompletionBoard')], [1, 1], '打開只呼叫一次摘要，不讀學生進度');
    assert.deepEqual([await table.isVisible(), await cards.isVisible()], [wide, !wide], '電腦表格、手機卡片');
    const comparison = await shown();
    assert.deepEqual(comparison.map((r) => r[0]), ['17', '7', '9', '1'], 'test 班與停用學生不計入');
    assert.deepEqual(comparison[3], ['1', '—', '—', '—', '—', '—', '—'], '沒有適用單元顯示「—」');
    assert.equal(comparison[2][5], '—', '護二乙沒有呼吸系統');
    assert.equal(await page.getByText('有逾期', { exact: true }).count(), 0, '各班比較不列逾期');
    assert.equal(await page.getByText('顯示已考完的單元', { exact: false }).count(), 0);
    for (const old of ['班級完成度摘要', '使用情況', '作答時間統計', '近 7 天使用', '一次性補登'])
      assert.equal(await page.getByText(old, { exact: false }).count(), 0, old);
    if (wide)
      assert.equal(
        await page.locator('.completion-compare').evaluate((el) => el.scrollWidth > el.clientWidth),
        false,
        '1280 寬的各班比較不得有欄位被擠到捲動區外',
      );
    await layout('各班比較', true);
    const first = await csv(button('匯出 CSV'));
    assert.deepEqual(first.rows.map((r) => [r.班級, r.人數, r.平均完成]), [
      ['全部班級', '17', comparison[0][2]],
      ['護二甲', '7', comparison[1][2]],
      ['護二乙', '9', comparison[2][2]],
      ['護二丙（只考試）', '1', '—'],
    ]);
    assert.ok(!Object.keys(first.rows[0]).some((k) => k.includes('逾期')), 'CSV 不含逾期');
    assert.equal(first.rows[1].血液, comparison[1][3]);

    // 部分班級失敗：沿用舊結果並標示；沒有舊結果不顯示 0%。
    await page.evaluate(() => (window.completionTest.setStale('護二乙'), window.completionTest.setMissing('護二丙')));
    await button('重新整理').click();
    await page.getByText('部分班級沒有更新', { exact: false }).waitFor();
    const visible = (text) => page.getByText(text, { exact: false }).filter({ visible: true });
    assert.equal(await visible('未更新，上次結果').count(), 1);
    assert.equal(await visible('無法取得').count(), 1);
    const partial = await csv(button('匯出 CSV'));
    assert.equal(partial.rows[0].資料時間, '不完整');
    assert.equal(partial.rows[3].人數, '無法取得');
    await page.evaluate(() => (window.completionTest.setStale(''), window.completionTest.setMissing('')));
    await page.evaluate(() => window.completionTest.setFail(true));
    await button('重新整理').click();
    await page.getByRole('alert').filter({ hasText: '測試：讀取失敗' }).waitFor();
    assert.equal((await shown()).length, 4, '失敗時保留上次數字');
    await page.evaluate(() => window.completionTest.setFail(false));
    await button('重新整理').click();
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    if (wide) {
      await button('各班期限不同').first().click();
      await page.getByRole('dialog').getByText('護二甲：', { exact: false }).waitFor();
      await page.keyboard.press('Escape');
    }

    // ---- 學生明細 ----
    await enter('護二甲');
    const matrix = page.getByRole('table', { name: '護二甲學生單元矩陣' });
    await matrix.waitFor();
    assert.equal(await calls('getCompletion'), 1, '只讀點進去的那一班');
    assert(await page.getByRole('heading', { name: '護二甲（7 人）', exact: true }).isVisible());
    const statusBoxes = ['● 完成', '◐ 進行中', '○ 未開始', '⊘ 未開放'];
    assert.deepEqual(
      await Promise.all(statusBoxes.map((n) => page.getByLabel(n, { exact: true }).isChecked())),
      [true, true, true, true],
      '一開始四種狀態全勾',
    );
    const fractions = () => matrix.locator('tbody tr .completion-fraction').allTextContents();
    const before = (await fractions()).length;
    assert.equal(before, 7, '一開始就列出全班，含還沒開始的學生');
    assert.equal(await page.getByLabel('顯示姓名', { exact: true }).isChecked(), false, '預設遮名');
    const html = await page.evaluate(() => document.body.outerHTML);
    assert.equal(/同學|王小明/.test(html), false, '遮名時 DOM 沒有完整姓名');
    assert(html.includes('林OO2') && html.includes('＊＊＊002'));
    const totals = await matrix.locator('tbody tr').first().locator('td').allTextContents();
    assert.deepEqual(totals.slice(0, 5), comparison[1].slice(2), '全班列與各班比較相同');
    assert.equal(await matrix.getByText('停用', { exact: false }).count(), 0, '停用學生不列出');
    assert.equal(await matrix.getByText('尚無帳號', { exact: false }).count(), 1);
    await matrix.locator('.completion-usage').first().waitFor();
    if (wide)
      assert.equal(
        await page.locator('.completion-detail').evaluate((el) => el.scrollWidth > el.clientWidth), false, '1280 寬的學生明細看得到「紀錄」欄');
    await layout('學生明細', true);
    // 遮名時按「查看」也不出現姓名與學號。
    await matrix.getByRole('button', { name: '查看', exact: true }).first().click();
    await page.getByRole('heading', { name: '王O明', exact: true }).waitFor();
    assert.equal(/王小明|999010001/.test(await page.evaluate(() => document.body.outerHTML)), false, '個人視窗跟著遮名');
    await button('關閉').click();
    await page.getByLabel('顯示姓名', { exact: true }).check();

    // 「完成 x／y」固定，不隨狀態篩選改變。
    const all = Object.fromEntries(
      await matrix.locator('tbody tr').evaluateAll((rs) =>
        rs.slice(1).map((r) => [r.querySelector('th small').textContent, r.querySelector('.completion-fraction').textContent.trim()]),
      ),
    );
    await page.getByLabel('● 完成', { exact: true }).uncheck();
    await page.getByLabel('○ 未開始', { exact: true }).uncheck();
    for (const [id, text] of await matrix.locator('tbody tr').evaluateAll((rs) =>
      rs.slice(1).map((r) => [r.querySelector('th small').textContent, r.querySelector('.completion-fraction').textContent.trim()]),
    ))
      assert.equal(text, all[id], id);
    assert.deepEqual(
      (await matrix.locator('tbody tr').first().locator('td').allTextContents())[0],
      totals[0],
      '全班平均不隨篩選改變',
    );
    // 匯出不受搜尋、篩選影響。
    await page.getByLabel('搜尋學生', { exact: true }).fill('王小明');
    const full = await csv(button('匯出 CSV'));
    assert.equal(full.rows.length, 7);
    assert.deepEqual(full.rows.map((r) => `${r.已完成}／${r.應完成}`), full.rows.map((r) => all[r.學號 + (r.學號.endsWith('006') ? '・尚無帳號' : '')]));
    await page.getByLabel('搜尋學生', { exact: true }).fill('');
    for (const n of statusBoxes) await page.getByLabel(n, { exact: true }).check();

    // 作答提醒：單位、只看有提醒、明細。
    assert.deepEqual(totals.slice(5, 7).map((x) => x.trim()), ['4 人來過', '2 人']);
    await page.getByLabel('只看有提醒', { exact: true }).check();
    assert.equal(await matrix.locator('tbody tr').count(), 3);
    assert.equal(await matrix.locator('tbody tr').first().locator('td').nth(6).textContent(), '2 人', '提醒人數以全班計算');
    await page.getByLabel('只看有提醒', { exact: true }).uncheck();
    assert.equal(await button('未列成績 2 次').count(), 1);
    await button('偏快 1 類').click();
    const dialog = page.getByRole('dialog');
    for (const text of ['只供查看，不代表作弊。', '第一次平均每題 5 秒', '全班中位數 30 秒'])
      assert(await dialog.getByText(text, { exact: false }).first().isVisible(), text);
    await layout('提醒明細');
    await page.keyboard.press('Escape');
    assert(await page.getByText('1 位學生的歷史時間尚待補算', { exact: false }).isVisible());

    // 格子明細：展開才讀細目。
    // 近 7 天使用：天數與最後一次、設備比例、逐日紀錄；讀不到與尚未開始都不寫 0。
    await page.getByRole('heading', { name: '近七天主要設備人數比例', exact: true }).waitFor();
    assert.equal(await page.getByText('有紀錄 4 人／全班 7 人', { exact: false }).count(), 1);
    assert.equal(
      (await page.locator('.completion-shares li strong').allTextContents()).reduce((n, x) => n + parseInt(x), 0), 100, '比例合計 100%');
    assert.equal(await matrix.locator('.completion-away').count(), 3, '記錄滿七天仍沒來過才標紅');
    assert.equal(await matrix.getByText('12 天前', { exact: true }).count(), 1);
    assert.deepEqual(Object.entries(full.rows[0]).filter(([k]) => k.includes('使用') || k.includes('設備')).map(([k, v]) => [k, k === '最後一次使用' ? !!v : v]),
      [['近7天使用天數', '5'], ['最後一次使用', true], ['近7天主要設備', '手機']]);
    await matrix.locator('button.completion-usage').first().click();
    await dialog.getByText('常用設備（近 7 天）：手機（iOS、LINE 內建瀏覽器）', { exact: true }).waitFor();
    assert.equal(await dialog.locator('.completion-usage-days li').count(), 7);
    for (const text of ['作答 12 題', '只開啟', '3 次']) assert(await dialog.getByText(text, { exact: true }).first().isVisible(), text);
    await layout('使用紀錄', true);
    for (let i = 0; i < 3; i++) await button('往前一週').click();
    assert.equal(await dialog.getByText('尚未開始記錄', { exact: true }).count(), 7, '起算前不寫 0 次');
    const once = await calls('getStudentPlatformUsage');
    await button('往前一週').click();
    await page.waitForFunction(() => window.completionTest.calls.filter((x) => x.name === 'getStudentPlatformUsage').length === 2);
    assert.equal(once, 1, '同四週內不重讀');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].find((b) => b.textContent === '往前一週')?.disabled === false);
    await button('往後一週').click();
    await page.keyboard.press('Escape');

    const cell = button('林同學2 血液：逾期未完成');
    await cell.click();
    await dialog.waitFor();
    assert(await dialog.getByText('開啟 3 次（含推估）', { exact: false }).first().isVisible());
    const n = await calls();
    await dialog.getByRole('button', { name: '展開互動教材細目', exact: true }).click();
    await dialog.getByText('停在第 4 關', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '展開血液成分細目', exact: true }).click();
    await dialog.getByText('85 ✓ 達標', { exact: true }).waitFor();
    assert.equal(await calls(), n + 2);
    await layout('格子明細');
    await page.keyboard.press('Escape');
    assert.equal(await cell.evaluate((el) => document.activeElement === el), true);
    await page.getByLabel('只看有逾期', { exact: true }).check();
    assert.equal(await matrix.locator('tbody tr .is-overdue').count(), (await matrix.locator('tbody tr').count()) - 1);
    await page.getByLabel('只看有逾期', { exact: true }).uncheck();
    await page.getByLabel('排序', { exact: true }).selectOption('done');
    assert.equal((await fractions())[0].trim(), '0／3');
    await matrix.getByRole('button', { name: '查看', exact: true }).last().click();
    await page.getByRole('heading', { name: '王小明', exact: true }).waitFor();
    await button('關閉').click();

    // ---- 單一活動：切換與匯出都不再讀取 ----
    const reads = await calls();
    await page.getByLabel('顯示姓名', { exact: true }).uncheck();
    await button('單一活動').click();
    const counts = () => page.locator('.completion-counts dd').allTextContents();
    const pick = (label) => page.getByLabel('活動', { exact: true }).selectOption({ label });
    assert.deepEqual(await page.getByLabel('活動', { exact: true }).locator('option').allTextContents(), [
      '互動教材｜互動教材', '血液影片｜影片（選做）', '衛教網頁｜連結', '血液成分｜測驗', '紅血球｜測驗',
    ]);
    assert.deepEqual(await counts(), ['3 人', '1 人', '3 人'], '只開啟教材算進行中');
    assert.equal(await page.getByRole('columnheader', { name: '最近開啟', exact: true }).count(), 1);
    await layout('單一活動', true);
    await pick('衛教網頁｜連結');

    assert.equal((await counts())[2], '0 人', '連結 position=0 也是已開啟');
    await pick('血液影片｜影片（選做）');
    assert.deepEqual(await counts(), ['1 人', '1 人', '5 人']);
    await page.getByLabel('只看未完成', { exact: true }).check();
    const open = await csv(button('匯出 CSV'));
    assert.equal(open.rows.length, 6);
    assert(open.name.includes('只看未完成') && open.rows.every((r) => r.匯出範圍 === '只看未完成'));
    await page.getByLabel('只看未完成', { exact: true }).uncheck();
    await pick('血液成分｜測驗');
    const quiz = await csv(button('匯出 CSV'));
    assert.equal(quiz.rows.length, 7);
    assert.ok('最高分' in quiz.rows[0] && '作答次數（含練習）' in quiz.rows[0]);
    await layout('單一活動測驗');
    await page.getByLabel('單元', { exact: true }).selectOption({ label: '呼吸系統' });
    assert(await page.getByText('此單元尚未開放', { exact: false }).isVisible());
    assert.equal(await calls(), reads, '單一活動不增加讀取');
    await button('報表與結算').last().click();
    assert.equal(await page.evaluate(() => window.completionTest.navigated()), 'reports');

    // ---- 換班、返回與重讀 ----
    await page.getByLabel('切換班級', { exact: true }).selectOption('護二乙');
    await button('單元總覽').click();
    await page.getByRole('table', { name: '護二乙學生單元矩陣' }).waitFor();
    assert.equal(await page.getByRole('columnheader', { name: /呼吸系統/ }).count(), 0);
    let detailReads = await calls('getCompletion');
    await page.getByLabel('切換班級', { exact: true }).selectOption('護二甲');
    await matrix.waitFor();
    await page.waitForFunction((k) => window.completionTest.calls.filter((x) => x.name === 'getCompletion').length === k, ++detailReads);
    // 換了人但人數與完成率都相同：再次進入要看到新名單。
    await page.evaluate(() => window.completionTest.swap('護二甲', 7));
    await page.getByLabel('切換班級', { exact: true }).selectOption('護二乙');
    await page.getByLabel('切換班級', { exact: true }).selectOption('護二甲');
    await matrix.getByText('＊＊＊777', { exact: true }).waitFor();
    detailReads = await calls('getCompletion');
    await page.evaluate(() => window.completionTest.submit('護二甲', 5));
    const boards = await calls('getCompletionBoard');
    await button('各班比較').click();
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    assert.equal(await calls('getCompletionBoard'), boards + 1, '回到各班比較時更新');
    const newer = await shown();
    assert.notDeepEqual(newer[1], comparison[1]);
    await enter('護二甲');
    await page.waitForFunction((k) => window.completionTest.calls.filter((x) => x.name === 'getCompletion').length === k, detailReads + 1);
    await page.waitForFunction((t) => document.querySelector('.completion-tablewrap .completion-total td')?.textContent === t, newer[1][2]);
    // 立即重算：先重算底，再讀明細；失敗時保留原資料。
    await button('立即重算本班').click();
    await page.waitForFunction(() => window.completionTest.calls.at(-1).name === 'getCompletion');
    assert.deepEqual(
      await page.evaluate(() => window.completionTest.calls.at(-2)),
      { name: 'getCompletionBoard', data: { courseId: 'completion-test', classId: '護二甲', rebuild: true } },
    );
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((b) => b.textContent.includes('立即重算本班')).disabled);
    await page.evaluate(() => window.completionTest.setFail(true));
    await button('立即重算本班').click();
    await page.getByRole('alert').filter({ hasText: '下方是上次讀到的資料' }).waitFor();
    await page.getByRole('alert').filter({ hasText: '近 7 天使用讀取失敗' }).waitFor();
    assert.equal(await matrix.locator('tbody tr').count(), 8);
    await page.evaluate(() => window.completionTest.setFail(false));

    // 尚未開始與剛開始記錄：不當成 0 天沒來。
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find((b) => b.textContent.includes('立即重算本班')).disabled);
    await page.evaluate(() => window.completionTest.setStarted(null));
    await button('重新讀取使用紀錄').click();
    await page.getByText('使用紀錄尚未開始', { exact: false }).waitFor();
    assert.equal(await matrix.getByText('0 天', { exact: true }).count(), 0);
    await page.evaluate(() => window.completionTest.setStarted(2));
    await button('立即重算本班').click();
    await page.getByRole('heading', { name: '近七天主要設備人數比例', exact: true }).waitFor();
    assert.equal(await matrix.locator('.completion-away').count(), 0, '記錄未滿七天不標紅');
    assert.equal(await matrix.locator('thead').getByText('起算', { exact: false }).count(), 1);
    await page.evaluate(() => window.completionTest.setStarted(30));

    // 較晚回來的舊回應不得蓋掉後來選的班。
    await button('各班比較').click();
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    await page.evaluate(() => window.completionTest.setPaused(true));
    await button('查看 test 班').click();
    await page.getByLabel('切換班級', { exact: true }).selectOption('護二丙');
    await page.evaluate(() => {
      window.completionTest.setPaused(false);
      while (window.completionTest.pending.length) window.completionTest.resolve();
    });
    await page.getByRole('heading', { name: '護二丙（只考試）（1 人）', exact: true }).waitFor();
    // ---- test 班另外點開 ----
    await button('各班比較').click();
    await button('查看 test 班').click();
    await page.getByRole('table', { name: 'test學生單元矩陣' }).waitFor();
    assert(await page.getByText('test 班不納入作答提醒', { exact: false }).isVisible());
    // 權限被收回：清掉畫面與已載入的名單，不能再進入或匯出。
    await button('各班比較').click();
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    await enter('護二乙');
    await page.getByRole('table', { name: '護二乙學生單元矩陣' }).waitFor();
    await page.evaluate(() => window.completionTest.setFail('functions/permission-denied'));
    await button('立即重算本班').click();
    await page.getByRole('alert').filter({ hasText: '測試：讀取失敗' }).first().waitFor();
    assert.equal(await page.locator('.completion-detail').count(), 0);
    assert.equal(await page.getByRole('button', { name: '匯出 CSV' }).filter({ visible: true }).and(page.locator(':enabled')).count(), 0, '不能再匯出');
    await page.evaluate(() => window.completionTest.setFail(false));
    await button('重新整理').click();
    await page.getByText('已更新到最新進度', { exact: false }).waitFor();
    await button('查看 test 班').click();
    await page.getByRole('table', { name: 'test學生單元矩陣' }).waitFor();
    await layout('test班');
    assert.deepEqual(errors, []);
    await page.close();
    return { width, comparison, shots, errors };
  };
  try {
    return await Promise.all([1280, 390].map(check));
  } finally {
    await browser.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--out');
  console.log(JSON.stringify(await verifyCompletionBoard(i < 0 ? '' : process.argv[i + 1]), null, 2));
}
