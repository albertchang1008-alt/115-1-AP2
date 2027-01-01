import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  SIDEBAR_COLLAPSED_KEY,
  readSidebarCollapsed,
  writeSidebarCollapsed,
} from '../src/sidebarPrefs';

test('側欄收合狀態可儲存與還原，預設為展開', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };

  assert.equal(SIDEBAR_COLLAPSED_KEY, 'course-sidebar-collapsed');
  assert.equal(readSidebarCollapsed(storage), false);

  writeSidebarCollapsed(true, storage);
  assert.equal(store.get(SIDEBAR_COLLAPSED_KEY), 'true');
  assert.equal(readSidebarCollapsed(storage), true);

  store.set(SIDEBAR_COLLAPSED_KEY, '1');
  assert.equal(readSidebarCollapsed(storage), true);

  writeSidebarCollapsed(false, storage);
  assert.equal(store.get(SIDEBAR_COLLAPSED_KEY), 'false');
  assert.equal(readSidebarCollapsed(storage), false);

  store.set(SIDEBAR_COLLAPSED_KEY, 'invalid');
  assert.equal(readSidebarCollapsed(storage), false);
});

test('localStorage 不可用時讀寫收合狀態不丟錯並預設展開', () => {
  const throwingStorage = {
    getItem: () => {
      throw new Error('SecurityError');
    },
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };

  assert.equal(readSidebarCollapsed(null), false);
  assert.equal(readSidebarCollapsed(throwingStorage), false);
  assert.doesNotThrow(() => writeSidebarCollapsed(true, null));
  assert.doesNotThrow(() => writeSidebarCollapsed(true, throwingStorage));
});

test('教師側欄所有頁籤圖示不重複且符合指定對應', async () => {
  const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const match = source.match(/const tabs = \[([\s\S]*?)\] as const;/);
  assert.ok(match, '找不到 tabs 定義');

  const entries = [...match[1].matchAll(/\['([^']+)',\s*'([^']+)',\s*([A-Za-z0-9_]+)\]/g)];
  assert.equal(entries.length, 16);

  const byId = new Map(entries.map(([, id, , icon]) => [id, icon]));
  assert.equal(byId.get('attendance'), 'UserCheck');
  assert.equal(byId.get('progress'), 'LockOpen');
  assert.equal(byId.get('classroom'), 'MessagesSquare');
  assert.equal(byId.get('zuvio'), 'ClipboardList');
  assert.equal(byId.get('diagnostics'), 'Stethoscope');
  assert.equal(byId.get('research'), 'FlaskConical');

  const icons = entries.map(([, , , icon]) => icon);
  assert.equal(new Set(icons).size, icons.length, `圖示不可重複：${icons.join(', ')}`);
});

test('側欄收合使用共用寬度變數、無寬度動畫，且不影響 ≤850px 抽屜', async () => {
  const [app, css] = await Promise.all([
    readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/style.css', import.meta.url), 'utf8'),
  ]);

  assert.match(app, /className=\{sidebarCollapsed \? 'app sidebar-collapsed' : 'app'\}/);
  assert.match(app, /aria-expanded=\{!sidebarCollapsed\}/);
  assert.match(app, /aria-label=\{sidebarCollapsed \? '展開側欄' : '收合側欄'\}/);
  assert.match(app, /className="sidebar-tooltip"/);
  assert.match(app, /onScroll=\{hideSidebarTip\}/);
  assert.match(app, /<main>[\s\S]*?<div className="topbar">/);
  assert.doesNotMatch(app, /<main key=\{[^>]*sidebarCollapsed/);

  assert.match(css, /\.app \{[\s\S]*?--sidebar-width:\s*244px;/);
  assert.match(css, /\.sidebar \{[\s\S]*?width:\s*var\(--sidebar-width\);/);
  assert.match(css, /\.app > main \{[\s\S]*?margin-left:\s*var\(--sidebar-width\);/);
  assert.match(css, /@media \(max-width: 1150px\) \{[\s\S]*?--sidebar-width:\s*215px;/);
  assert.match(
    css,
    /@media \(min-width: 851px\) \{[\s\S]*?\.app\.sidebar-collapsed \{[\s\S]*?--sidebar-width:\s*64px;/,
  );
  assert.match(
    css,
    /@media \(max-width: 850px\) \{[\s\S]*?\.sidebar \{[\s\S]*?width:\s*215px;[\s\S]*?\.sidebar-collapse,[\s\S]*?\.sidebar-tooltip \{[\s\S]*?display:\s*none;/,
  );
  assert.doesNotMatch(css, /\.sidebar \{[^}]*transition:[^}]*width/);
  assert.doesNotMatch(css, /\.app > main \{[^}]*transition:[^}]*margin-left/);
});

test('教師色系與字級位於頂端列內，學生端 student-guide-prefs 維持原狀', async () => {
  const [app, student, css, updateCss] = await Promise.all([
    readFile(new URL('../src/App.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/Student.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/style.css', import.meta.url), 'utf8'),
    readFile(new URL('../src/update-banner.css', import.meta.url), 'utf8'),
  ]);

  const topbar = app.slice(app.indexOf('<div className="topbar">'), app.indexOf('<div className="workspace">'));
  assert.match(topbar, /className="prefs-bar"/);
  assert.match(topbar, /<ThemePicker \/>/);
  assert.match(topbar, /<FontSizePicker \/>/);
  assert.match(student, /className="prefs-bar student-guide-prefs"/);
  assert.match(css, /\.student-guide-prefs \{ position: static; flex-wrap: wrap; margin-bottom: 18px; \}/);
  assert.doesNotMatch(css, /padding-right:\s*460px/);
  assert.doesNotMatch(css, /\.app > main > \.topbar \{ padding-top: 72px/);
  assert.match(updateCss, /html\[data-platform-update\] \.sidebar/);
  assert.doesNotMatch(updateCss, /html\[data-platform-update\] \.prefs-bar/);
});
