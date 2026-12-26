import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AWAY_MS, RESEND_MS, addOpen, classifyDevice, commonDevices, deviceCode, deviceShares, mainDevice, recentDays, usageSummary,
  type StudentUsage,
} from '../shared/studentUsage';
import { createOpenRecorder } from '../src/platformOpen';

const at = (text: string) => Date.parse(text + '+08:00');
const open = (time: string, eventId: string, device = 'phone_ios_safari') => ({ uid: 'u', classId: 'A', eventId, device, at: at(time) });
const add = (...opens: ReturnType<typeof open>[]) =>
  opens.reduce<StudentUsage | undefined>((old, o) => addOpen(old, o) || old, undefined)!;

test('設備分類：iPad 自稱 Mac、LINE 內建瀏覽器、常見手機與電腦', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const android = 'Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko)';
  const cases: [string, number, string][] = [
    [mac, 5, 'tablet_ipados_safari'],
    [mac, 0, 'desktop_macos_safari'],
    [iphone + ' Version/18.0 Mobile/15E148 Safari/604.1', 5, 'phone_ios_safari'],
    [iphone + ' Mobile/15E148 Safari Line/14.20.0', 5, 'phone_ios_line'],
    [iphone + ' CriOS/130.0 Mobile/15E148 Safari/604.1', 5, 'phone_ios_chrome'],
    [iphone + ' Mobile/15E148 [FBAN/FBIOS;FBAV/480]', 5, 'phone_ios_inapp'],
    [android + ' Chrome/130.0 Mobile Safari/537.36', 5, 'phone_android_chrome'],
    [android + ' Version/4.0 Chrome/130.0 Mobile Safari/537.36 Line/14.19.1/IAB', 5, 'phone_android_line'],
    [android + ' SamsungBrowser/27.0 Chrome/125.0 Safari/537.36', 5, 'tablet_android_samsung'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 Edg/130.0', 10, 'desktop_windows_edge'],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', 0, 'desktop_chromeos_chrome'],
    ['', 0, 'unknown_unknown_unknown'],
  ];
  for (const [userAgent, maxTouchPoints, expected] of cases)
    assert.equal(deviceCode(classifyDevice({ userAgent, maxTouchPoints })), expected, userAgent);
});
test('後端只收允許的代碼，其他一律 unknown', () => {
  assert.equal(deviceCode({ device: 'phone', system: 'a.b/c', browser: '__proto__' }), 'phone_unknown_unknown');
  for (const bad of [null, 'phone', 3, []]) assert.equal(deviceCode(bad), 'unknown_unknown_unknown');
});
test('同一次開啟重送不重複；台灣午夜前後分屬兩天', () => {
  const first = add(open('2026-12-23T23:59:59', 'a'), open('2026-12-24T00:00:00', 'b', 'desktop_windows_edge'));
  assert.equal(addOpen(first, open('2026-12-24T00:05:00', 'a')), null);
  assert.deepEqual(Object.entries(first.days).map(([d, x]) => [d, x.count, x.devices]), [
    ['2026-12-23', 1, { phone_ios_safari: 1 }], ['2026-12-24', 1, { desktop_windows_edge: 1 }],
  ]);
  assert.equal(addOpen(first, open('2026-12-24T00:06:00', 'constructor'))!.days['2026-12-24'].count, 2, '識別碼與內建屬性同名仍正常');
});
test('去重資料會清理，但一定留得比可重送的時間久', () => {
  const t = at('2026-12-24T10:00:00');
  const one = addOpen(undefined, { ...open('2026-12-24T10:00:00', 'a') })!;
  const soon = addOpen(one, { ...open('2026-12-24T10:00:00', 'b'), at: t + RESEND_MS })!;
  assert.ok('a' in soon.recentEvents);
  const later = addOpen(soon, { ...open('2026-12-24T10:00:00', 'c'), at: t + 3 * 3600000 })!;
  assert.deepEqual(Object.keys(later.recentEvents), ['c']);
  assert.equal(later.days['2026-12-24'].count, 3);
});
test('近七天摘要：含今天共七個台灣日，更早的只留最後一次', () => {
  const now = at('2026-12-24T09:00:00');
  assert.deepEqual([recentDays(now)[0], recentDays(now).at(-1)], ['2026-12-18', '2026-12-24']);
  const s = usageSummary(add(open('2026-12-17T23:59:00', 'a'), open('2026-12-18T00:01:00', 'b'), open('2026-12-24T08:41:00', 'c'), open('2026-12-24T08:50:00', 'd')), now)!;
  assert.deepEqual([s.days, s.opens, s.lastAt, s.devices], [2, 3, at('2026-12-24T08:50:00'), { phone_ios_safari: 3 }]);
  assert.equal(usageSummary(undefined, now), null);
});
test('主要設備與班級比例：並列為多種設備、分母只含有紀錄的學生、合計 100', () => {
  assert.equal(mainDevice({ phone_ios_safari: 1, phone_ios_line: 1, desktop_windows_edge: 1 }), 'phone');
  assert.equal(mainDevice({ phone_ios_safari: 1, tablet_ipados_safari: 1 }), 'mixed');
  assert.equal(mainDevice({ unknown_unknown_unknown: 2 }), 'unknown');
  assert.equal(mainDevice({}), null);
  assert.deepEqual(commonDevices({ phone_ios_line: 3, desktop_windows_edge: 1 }), ['手機（iOS、LINE 內建瀏覽器）']);
  const s = (devices: Record<string, number>) => ({ days: 1, opens: 1, lastAt: 1, devices });
  const shares = deviceShares([s({ phone_ios_safari: 1 }), s({ tablet_ipados_safari: 1 }), s({ desktop_windows_edge: 1 }), s({}), null, undefined]);
  assert.deepEqual([shares.people, shares.total, shares.rows.map((r) => r.people)], [3, 6, [1, 1, 1]]);
  assert.equal(shares.rows.reduce((a, r) => a + r.percent, 0), 100);
  assert.deepEqual(deviceShares([null]).rows, []);
});

function harness(outcomes: (null | { code: string })[] = []) {
  let now = 0, n = 0;
  const sent: any[] = [], timers: [() => void, number][] = [];
  const r = createOpenRecorder(
    (o) => { sent.push(o); const e = outcomes.shift(); return e ? Promise.reject(e) : Promise.resolve(); },
    () => classifyDevice({}), () => now, () => 'event-' + ++n, (work, ms) => timers.push([work, ms]),
  );
  return { r, sent, timers, tick: (ms: number) => { now += ms; }, flush: () => new Promise((ok) => setImmediate(ok)) };
}
test('離開 29 分 59 秒不算、滿 30 分鐘算；平台內切換與重複進入不算', () => {
  const { r, sent, tick } = harness();
  r.enter('u', 'A'); r.enter('u', 'A');
  assert.equal(sent.length, 1);
  r.hide(); tick(AWAY_MS - 1000); r.show();
  assert.equal(sent.length, 1);
  tick(5 * AWAY_MS); r.show(); r.enter('u', 'A');
  assert.equal(sent.length, 1, '頁面一直開著不算');
  r.hide(); tick(AWAY_MS / 2); r.hide(); tick(AWAY_MS / 2); r.show();
  assert.equal(sent.length, 2);
  r.enter('u', 'B'); r.enter('u', 'A');
  assert.deepEqual(sent.map((x) => x.courseId), ['A', 'A', 'B'], '每門課各算一次，切回來不重複');
  r.enter('v', 'A');
  assert.equal(sent.length, 4, '換帳號另計');
  r.stop(); r.hide(); tick(AWAY_MS); r.show();
  assert.equal(sent.length, 4);
});
test('在背景分頁開啟時，等學生看到才記', () => {
  const { r, sent } = harness();
  r.hide(); r.enter('u', 'A');
  assert.equal(sent.length, 0);
  r.show();
  assert.equal(sent.length, 1);
});
test('連線失敗用同一個識別碼重送；權限錯誤不重送；失敗不外拋', async () => {
  const net = harness([{ code: 'functions/unavailable' }, null]);
  net.r.enter('u', 'A'); await net.flush();
  assert.equal(net.timers.length, 1);
  net.tick(5000); net.timers[0][0](); await net.flush();
  assert.deepEqual(net.sent.map((x) => [x.eventId, x.elapsed]), [['event-1', 0], ['event-1', 5000]]);
  assert.equal(net.timers.length, 1);
  const denied = harness([{ code: 'functions/permission-denied' }]);
  denied.r.enter('u', 'A'); await denied.flush();
  assert.equal(denied.timers.length, 0);
  const late = harness([{ code: 'functions/unavailable' }]);
  late.r.enter('u', 'A'); await late.flush();
  late.tick(RESEND_MS + 1); late.timers[0][0]();
  assert.equal(late.sent.length, 1, '太久以前的不再重送');
  const broken = createOpenRecorder(() => Promise.resolve(), () => { throw Error('x'); });
  assert.doesNotThrow(() => broken.enter('u', 'A'));
});
