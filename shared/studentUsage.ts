// 學生開啟平台的紀錄（完成度看板第三階段）。前後端共用同一份設備代碼與計算規則。
import { taipeiDay } from './usageStats';

export const USAGE_SCHEMA = 1;
/** 設備分類規則改變時加一，舊紀錄不重算。 */
export const CLASSIFIER_VERSION = 1;
export const USAGE_WINDOW_DAYS = 7;
/** 離開滿這段時間再回來，才算另一次開啟。 */
export const AWAY_MS = 30 * 60000;
/** 同一次開啟最多重送到這個時間；後端拒收更舊的，去重資料保留得更久，所以重送不會重複加總。 */
export const RESEND_MS = 10 * 60000;
const DEDUPE_MS = 60 * 60000;
export const USAGE_WARN_BYTES = 512 * 1024;
export const USAGE_MAX_BYTES = 900 * 1024;

export const deviceTypes = ['phone', 'tablet', 'desktop', 'unknown'] as const;
export const deviceSystems = ['ios', 'ipados', 'android', 'windows', 'macos', 'chromeos', 'linux', 'unknown'] as const;
export const deviceBrowsers = ['safari', 'chrome', 'edge', 'firefox', 'samsung', 'line', 'inapp', 'unknown'] as const;
export type DeviceType = (typeof deviceTypes)[number];
export type DeviceInfo = {
  device: DeviceType;
  system: (typeof deviceSystems)[number];
  browser: (typeof deviceBrowsers)[number];
};
export const deviceTypeLabels: Record<DeviceType, string> = { phone: '手機', tablet: '平板', desktop: '電腦', unknown: '未知' };
const systemLabels: Record<DeviceInfo['system'], string> = {
  ios: 'iOS', ipados: 'iPadOS', android: 'Android', windows: 'Windows', macos: 'macOS', chromeos: 'ChromeOS', linux: 'Linux', unknown: '系統未知',
};
const browserLabels: Record<DeviceInfo['browser'], string> = {
  safari: 'Safari', chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', samsung: 'Samsung Internet',
  line: 'LINE 內建瀏覽器', inapp: '其他 App 內建瀏覽器', unknown: '瀏覽器未知',
};

/** 在學生的瀏覽器內推估大類；完整的瀏覽器識別字串不會送出。 */
export function classifyDevice(nav: { userAgent?: string; maxTouchPoints?: number }): DeviceInfo {
  const ua = nav.userAgent || '',
    touch = nav.maxTouchPoints || 0;
  // iPad 預設以 Mac 的名義上網；Mac 沒有多點觸控螢幕，所以用觸控點數分辨。
  const system: DeviceInfo['system'] = /iPhone|iPod/.test(ua) ? 'ios'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1) ? 'ipados'
    : /Android/.test(ua) ? 'android'
    : /CrOS/.test(ua) ? 'chromeos'
    : /Windows/.test(ua) ? 'windows'
    : /Macintosh/.test(ua) ? 'macos'
    : /Linux|X11/.test(ua) ? 'linux'
    : 'unknown';
  const device: DeviceType = system === 'ios' ? 'phone'
    : system === 'ipados' ? 'tablet'
    : system === 'android' ? (/Mobile/.test(ua) ? 'phone' : 'tablet')
    : system === 'unknown' ? 'unknown'
    : 'desktop';
  const browser: DeviceInfo['browser'] = /\bLine\//i.test(ua) ? 'line'
    : /FBAN|FBAV|Instagram|MicroMessenger|; wv\)/.test(ua) ? 'inapp'
    : /Edg(e|A|iOS)?\//.test(ua) ? 'edge'
    : /SamsungBrowser\//.test(ua) ? 'samsung'
    : /Firefox\/|FxiOS\//.test(ua) ? 'firefox'
    : /Chrome\/|CriOS\//.test(ua) ? 'chrome'
    : /Version\/.*Safari\//.test(ua) ? 'safari'
    : 'unknown';
  return { device, system, browser };
}
const pick = <T extends string>(list: readonly T[], value: unknown): T =>
  list.includes(value as T) ? (value as T) : ('unknown' as T);
/** 後端用：不在清單內的一律記為 unknown，學生端文字不會成為資料庫欄位名稱。 */
export function deviceCode(value: unknown) {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return [pick(deviceTypes, v.device), pick(deviceSystems, v.system), pick(deviceBrowsers, v.browser)].join('_');
}
export function deviceLabel(code: string) {
  const [device, system, browser] = code.split('_');
  if (device === 'unknown' && system === 'unknown' && browser === 'unknown') return '未知';
  return `${deviceTypeLabels[pick(deviceTypes, device)]}（${systemLabels[pick(deviceSystems, system)]}、${browserLabels[pick(deviceBrowsers, browser)]}）`;
}

export type UsageDay = { count: number; firstAt: number; lastAt: number; devices: Record<string, number> };
export type StudentUsage = {
  schema: number;
  classifierVersion: number;
  uid: string;
  classId: string;
  firstAt: number;
  lastAt: number;
  days: Record<string, UsageDay>;
  recentEvents: Record<string, number>;
};
/** 加上一次開啟；同一次已記過時回傳 null（不寫入）。 */
export function addOpen(
  old: StudentUsage | undefined,
  open: { uid: string; classId: string; eventId: string; device: string; at: number },
  now = open.at,
): StudentUsage | null {
  if (old?.recentEvents && Object.hasOwn(old.recentEvents, open.eventId)) return null;
  const date = taipeiDay(open.at),
    day = old?.days?.[date];
  return {
    schema: USAGE_SCHEMA,
    classifierVersion: CLASSIFIER_VERSION,
    uid: open.uid,
    classId: open.classId,
    firstAt: Math.min(old?.firstAt ?? open.at, open.at),
    lastAt: Math.max(old?.lastAt ?? 0, open.at),
    days: {
      ...old?.days,
      [date]: {
        count: (day?.count || 0) + 1,
        firstAt: Math.min(day?.firstAt ?? open.at, open.at),
        lastAt: Math.max(day?.lastAt ?? 0, open.at),
        devices: { ...day?.devices, [open.device]: (day?.devices?.[open.device] || 0) + 1 },
      },
    },
    recentEvents: {
      ...Object.fromEntries(Object.entries(old?.recentEvents || {}).filter(([, at]) => now - at < DEDUPE_MS)),
      [open.eventId]: open.at,
    },
  };
}

const DAY = 86400000;
/** 由舊到新的台灣日期，最後一天是 now 當天。 */
export const recentDays = (now: number, length = USAGE_WINDOW_DAYS) =>
  Array.from({ length }, (_, i) => taipeiDay(now - (length - 1 - i) * DAY));

/** 看板需要的近七天摘要；整學期的每日資料留在後端。 */
export type UsageSummary = { days: number; opens: number; lastAt: number; devices: Record<string, number> };
export function usageSummary(usage: StudentUsage | undefined, now: number): UsageSummary | null {
  if (!usage) return null;
  const devices: Record<string, number> = {};
  let days = 0,
    opens = 0;
  for (const date of recentDays(now)) {
    const day = usage.days?.[date];
    if (!day?.count) continue;
    days++;
    opens += day.count;
    for (const [code, n] of Object.entries(day.devices || {})) devices[code] = (devices[code] || 0) + n;
  }
  return { days, opens, lastAt: usage.lastAt, devices };
}
export type ClassUsage = {
  now: number;
  /** 本課程第一筆開啟紀錄的時間；沒有任何紀錄時為 null。 */
  startedAt: number | null;
  students: Record<string, UsageSummary>;
};

export type MainDevice = DeviceType | 'mixed';
export const mainDeviceLabels: Record<MainDevice, string> = { ...deviceTypeLabels, mixed: '多種設備' };
/** 期間內開啟次數最多的設備大類；最高次數相同時為多種設備。 */
export function mainDevice(devices: Record<string, number>): MainDevice | null {
  const totals = new Map<DeviceType, number>();
  for (const [code, n] of Object.entries(devices)) {
    const type = pick(deviceTypes, code.split('_')[0]);
    totals.set(type, (totals.get(type) || 0) + n);
  }
  const top = Math.max(0, ...totals.values());
  if (!top) return null;
  const winners = [...totals].filter(([, n]) => n === top);
  return winners.length > 1 ? 'mixed' : winners[0][0];
}
/** 常用設備的完整組合（設備、系統、瀏覽器），並列時全列。 */
export function commonDevices(devices: Record<string, number>) {
  const top = Math.max(0, ...Object.values(devices));
  return Object.entries(devices).filter(([, n]) => n === top && n > 0).map(([code]) => deviceLabel(code)).sort();
}
/** 近七天主要設備人數比例；分母只含期間內有紀錄的學生，百分比合計固定 100。 */
export function deviceShares(summaries: (UsageSummary | null | undefined)[]) {
  const counts = new Map<MainDevice, number>();
  for (const s of summaries) {
    const main = s && mainDevice(s.devices);
    if (main) counts.set(main, (counts.get(main) || 0) + 1);
  }
  const people = [...counts.values()].reduce((a, b) => a + b, 0);
  const rows = (Object.keys(mainDeviceLabels) as MainDevice[])
    .filter((type) => counts.has(type))
    .map((type) => ({ type, label: mainDeviceLabels[type], people: counts.get(type)!, exact: (counts.get(type)! * 100) / people }));
  const percent = new Map(rows.map((r) => [r.type, Math.floor(r.exact)]));
  let rest = 100 - [...percent.values()].reduce((a, b) => a + b, 0);
  for (const r of [...rows].sort((a, b) => (b.exact % 1) - (a.exact % 1))) {
    if (rest-- <= 0) break;
    percent.set(r.type, percent.get(r.type)! + 1);
  }
  return { people, total: summaries.length, rows: rows.map(({ type, label, people }) => ({ type, label, people, percent: percent.get(type)! })) };
}

/** 一位學生逐日的開啟與作答。起算日之前沒有開啟次數，opens 為 null，不能當成 0。 */
export type UsageDetailDay = { date: string; opens: number | null; answered: number };
export type UsageDetail = {
  startedAt: number | null;
  days: UsageDetailDay[];
  devices: Record<string, number>;
  /** 還能往前看時，下一段最後一天的日期。 */
  earlier: string | null;
  truncated: boolean;
};
