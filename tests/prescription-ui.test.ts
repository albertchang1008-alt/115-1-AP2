import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

test('處方首頁保留翻頁入口，補考依本人時間，清單重試後清除舊錯誤', async () => {
  const js = buildSync({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { RxHomeCard, RxListPage } from './src/Prescription';
        const cursor = { at: 1, id: 'page' };
        const candidates = [{ sittingId:'old', title:'補考剛結算的舊場', releasedAt:1 },
                            { sittingId:'new', title:'本人最新場', releasedAt:2 }];
        const api = (first) => ({ call: async () => first });
        let failed = false;
        const list = { call: async (_, d) => {
          if (!d.cursor) return { opened:[], candidates:[], next:{ candidates:cursor } };
          if (d.kind !== 'candidates' || d.cursor.id !== cursor.id) throw Error('分頁參數有誤');
          if (!failed) { failed = true; throw Error('暫時離線'); }
          return { candidates, next:{ candidates:null } };
        }};
        createRoot(document.querySelector('main')).render(<>
          <div id="gap"><RxHomeCard courseId="test" api={api({ opened:[], candidates:[], next:{ candidates:cursor } })}/></div>
          <div id="done"><RxHomeCard courseId="test" api={api({ opened:[{status:'submitted'}], next:{ opened:cursor } })}/></div>
          <div id="order"><RxHomeCard courseId="test" api={api({ candidates, next:{} })}/></div>
          <RxListPage courseId="test" api={list}/>
        </>);
      `,
      loader: 'tsx', resolveDir: process.cwd(),
    },
    bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const browser = await (process.env.CHROME_PATH
    ? chromium.launch({ executablePath: process.env.CHROME_PATH })
    : chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent('<main></main>');
    await page.addScriptTag({ content: js });
    const more = page.getByRole('button', { name: '載入更多' });
    await more.waitFor();
    assert.equal(await page.locator('#gap a').getAttribute('href'), '#/course/test/rx');
    assert.doesNotMatch(await page.locator('#done').innerText(), /都已完成/);
    assert.match(await page.locator('#order').innerText(), /本人最新場/);
    await more.click();
    await page.getByRole('alert').waitFor();
    await more.click();
    await page.locator('.rx-rows').waitFor();
    assert.equal(await page.getByRole('alert').count(), 0);
    assert.equal(await page.locator('.rx-rows li').count(), 2);
  } finally { await browser.close(); }
});
