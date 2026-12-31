import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  captureServerClock,
  clockSkewMs,
  clockWarningText,
  readServerClock,
  shouldResyncAfterHidden,
} from '../src/serverClock';

test('電腦時鐘快／慢 2 分鐘時，推算時間對齊伺服器並顯示指定提示', () => {
  const serverAt = Date.parse('2026-12-31T02:00:00Z');

  // 快 2 分鐘
  const fastSnap = captureServerClock(serverAt, () => 1000, () => serverAt + 120_000);
  assert.equal(readServerClock(fastSnap, () => 6000, () => serverAt + 125_000), serverAt + 5000);
  assert.equal(clockSkewMs(fastSnap), 120_000);
  assert.equal(
    clockWarningText(fastSnap),
    '這台電腦的時間快約 2 分 0 秒，平台已自動校正，以畫面倒數為準。',
  );

  // 慢 2 分鐘
  const slowSnap = captureServerClock(serverAt, () => 2000, () => serverAt - 120_000);
  assert.equal(readServerClock(slowSnap, () => 12_000, () => serverAt - 110_000), serverAt + 10_000);
  assert.equal(clockSkewMs(slowSnap), -120_000);
  assert.equal(
    clockWarningText(slowSnap),
    '這台電腦的時間慢約 2 分 0 秒，平台已自動校正，以畫面倒數為準。',
  );
});

test('時鐘差 10 秒不提示；達 30 秒才提示', () => {
  const serverAt = Date.parse('2026-12-31T02:00:00Z');
  const tenSec = captureServerClock(serverAt, () => 1000, () => serverAt + 10_000);
  assert.equal(clockWarningText(tenSec), '');

  const thirtySec = captureServerClock(serverAt, () => 1000, () => serverAt - 30_000);
  assert.equal(
    clockWarningText(thirtySec),
    '這台電腦的時間慢約 0 分 30 秒，平台已自動校正，以畫面倒數為準。',
  );
});

test('考試中途電腦時鐘跳回正確值時，校正後時間不跳動', () => {
  const serverAt = Date.parse('2026-12-31T02:00:00Z');
  const snap = captureServerClock(serverAt, () => 5000, () => serverAt + 120_000);

  // 1 秒後電腦 NTP 突然把本機時間調慢 2 分鐘回到正確值
  const t1 = readServerClock(snap, () => 6000, () => serverAt + 121_000);
  const t2 = readServerClock(snap, () => 7000, () => serverAt + 2000);
  assert.equal(t1, serverAt + 1000);
  assert.equal(t2, serverAt + 2000);
  assert.equal(t2 - t1, 1000);
});

test('頁面隱藏 ≥60 秒回來時會要求重新校正（含睡眠期間 performance.now 停住）', () => {
  assert.equal(shouldResyncAfterHidden(null, () => 100_000, () => 100_000), false);
  assert.equal(
    shouldResyncAfterHidden({ mono: 1000, local: 1000 }, () => 59_999, () => 59_999),
    false,
  );
  assert.equal(
    shouldResyncAfterHidden({ mono: 1000, local: 1000 }, () => 61_000, () => 61_000),
    true,
  );
  // 睡眠時 performance.now 只走 2 秒，但牆鐘走了 75 秒
  assert.equal(
    shouldResyncAfterHidden({ mono: 1000, local: 1000 }, () => 3000, () => 76_000),
    true,
  );
});

test('舊後端未提供 serverAt 時沿用本機時間，不出錯也不顯示提示', () => {
  assert.equal(captureServerClock(undefined), null);
  assert.equal(captureServerClock(Number.NaN), null);
  const fakeLocal = 1_700_000_123_456;
  assert.equal(readServerClock(null, () => 9999, () => fakeLocal), fakeLocal);
  assert.equal(clockSkewMs(null), null);
  assert.equal(clockWarningText(null), '');
});
