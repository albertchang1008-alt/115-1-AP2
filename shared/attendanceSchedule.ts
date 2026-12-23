// 排程點名的純函式：前端預覽、後端執行與測試共用。日期與時間一律是台灣時間（UTC+8，沒有日光節約）。
import {
  attendanceLimits,
  intIn,
  onlyKeys,
  taipeiDate,
  validAttendanceDate,
  validateAttendanceClass,
} from './attendance';

export type ScheduleRule = {
  repeat: 'once' | 'weekly';
  startDate: string; // YYYY-MM-DD
  endDate: string; // 含當天；只有一次時等於 startDate
  weekday: number; // 0＝星期日；只有一次時由日期決定
  time: string; // HH:MM
  durationSec: number;
  codeSec: number;
  qrSec: number;
};
export type ScheduleResult = {
  /** 原訂時間。 */
  scheduledAt: number;
  at: number;
  outcome: 'opened' | 'skipped';
  reason?: string;
  sessionId?: string;
};
export type AttendanceSchedule = ScheduleRule & {
  id: string;
  courseId: string;
  classId: string;
  skipDates: string[];
  /** 下一次開啟時間；全部結束後沒有這個欄位。 */
  nextAt?: number;
  lastResult?: ScheduleResult;
  rev: number;
  createdBy: string;
};

/** 超過原訂時間這麼久還不能開，就略過這一次。 */
export const SCHEDULE_LATE_MS = 10 * 60000;
export const SCHEDULE_MAX_DAYS = 366;
export const SCHEDULES_MAX = 20;
const DAY_MS = 86400000;

const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const weekdayOf = (date: string) => new Date(dayMs(date)).getUTCDay();
export const scheduleTimeMs = (date: string, time: string) => Date.parse(`${date}T${time}:00+08:00`);

/** 規則涵蓋的所有日期（含已略過的），由早到晚。 */
export function scheduleDates(rule: Pick<ScheduleRule, 'startDate' | 'endDate' | 'weekday'>) {
  const first = dayMs(rule.startDate) + ((rule.weekday - weekdayOf(rule.startDate) + 7) % 7) * DAY_MS;
  const out: string[] = [];
  for (let day = first; day <= dayMs(rule.endDate); day += 7 * DAY_MS)
    out.push(new Date(day).toISOString().slice(0, 10));
  return out;
}
/** after 之後（不含）第一個沒有略過的時間；沒有就回 undefined。 */
export function nextOccurrence(rule: ScheduleRule, skipDates: readonly string[], after: number) {
  return scheduleDates(rule)
    .filter((date) => !skipDates.includes(date))
    .map((date) => scheduleTimeMs(date, rule.time))
    .find((at) => at > after);
}

export function validateScheduleInput(data: unknown, courseClassIds: string[]) {
  const d = onlyKeys(data, [
    'courseId', 'classId', 'scheduleId', 'rev', 'repeat', 'startDate', 'endDate', 'weekday', 'time',
    'durationSec', 'codeSec', 'qrSec', 'skipDates',
  ]);
  const [classId] = validateAttendanceClass([d.classId], courseClassIds);
  if (d.repeat !== 'once' && d.repeat !== 'weekly') throw new Error('請選擇只有一次或每週');
  if (!validAttendanceDate(d.startDate)) throw new Error('請輸入有效的日期');
  const endDate = d.repeat === 'once' ? d.startDate : d.endDate;
  if (!validAttendanceDate(endDate)) throw new Error('請輸入有效的結束日期');
  if (endDate < d.startDate) throw new Error('結束日期不能早於開始日期');
  if (dayMs(endDate) - dayMs(d.startDate) > SCHEDULE_MAX_DAYS * DAY_MS)
    throw new Error('排程最長一年');
  if (typeof d.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time))
    throw new Error('請輸入有效的時間');
  const rule: ScheduleRule = {
    repeat: d.repeat,
    startDate: d.startDate,
    endDate,
    weekday: d.repeat === 'once' ? weekdayOf(d.startDate) : intIn(d.weekday, { min: 0, max: 6 }, '星期'),
    time: d.time,
    durationSec: intIn(d.durationSec, attendanceLimits.durationSec, '開放秒數'),
    codeSec: intIn(d.codeSec, attendanceLimits.codeSec, '數字碼秒數'),
    qrSec: intIn(d.qrSec, attendanceLimits.qrSec, 'QR 秒數'),
  };
  const dates = scheduleDates(rule);
  if (!dates.length) throw new Error('開始到結束日期之間沒有這個星期幾');
  const skip = d.skipDates === undefined ? [] : d.skipDates;
  if (!Array.isArray(skip) || skip.length > SCHEDULE_MAX_DAYS) throw new Error('略過日期無效');
  // 改了日期或星期後，已不在排程內的略過日期一併清掉。
  return { classId, rule, skipDates: dates.filter((date) => skip.includes(date)) };
}

/** 畫面用：今天起還沒到的每一次（含已略過的）。 */
export function upcomingOccurrences(s: ScheduleRule & { skipDates: string[] }, now: number) {
  const today = taipeiDate(now);
  return scheduleDates(s)
    .filter((date) => date >= today)
    .map((date) => ({ date, at: scheduleTimeMs(date, s.time), skipped: s.skipDates.includes(date) }))
    .filter((x) => x.at > now);
}
