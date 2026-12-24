import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nextOccurrence, scheduleDates, scheduleTimeMs, upcomingOccurrences, validateScheduleInput, weekdayOf,
  type ScheduleRule,
} from '../shared/attendanceSchedule';

const rule = (over: Partial<ScheduleRule> = {}): ScheduleRule => ({
  repeat: 'weekly', startDate: '2026-12-23', endDate: '2027-01-20', weekday: 3, time: '08:10',
  durationSec: 180, codeSec: 60, qrSec: 15, ...over,
});
const input = (over = {}) => ({ courseId: 'C', classId: 'A', ...rule(), ...over });

test('每週：跨月跨年、含開始與結束當天、開始日不是該星期時往後找', () => {
  assert.deepEqual(scheduleDates(rule()), ['2026-12-23', '2026-12-30', '2027-01-06', '2027-01-13', '2027-01-20']);
  assert.deepEqual(scheduleDates(rule({ endDate: '2027-01-19' })).at(-1), '2027-01-13');
  assert.deepEqual(scheduleDates(rule({ startDate: '2027-02-25', endDate: '2027-03-08', weekday: 0 })), ['2027-02-28', '2027-03-07']);
  assert.deepEqual(scheduleDates(rule({ startDate: '2028-02-28', endDate: '2028-03-07', weekday: 2 })), ['2028-02-29', '2028-03-07']);
  assert.deepEqual(scheduleDates(rule({ startDate: '2026-12-24', endDate: '2026-12-29' })), []);
});

test('時間一律是台灣時間，與執行環境的時區無關', () => {
  assert.equal(new Date(scheduleTimeMs('2026-12-23', '07:30')).toISOString(), '2026-12-22T23:30:00.000Z');
  assert.equal(weekdayOf('2026-12-23'), 3);
});

test('下一次：剛好到點不重複、略過日期、超過結束日、改時間', () => {
  const at = (date: string, time = '08:10') => scheduleTimeMs(date, time);
  assert.equal(nextOccurrence(rule(), [], at('2026-12-23') - 1), at('2026-12-23'));
  assert.equal(nextOccurrence(rule(), [], at('2026-12-23')), at('2026-12-30'));
  assert.equal(nextOccurrence(rule(), ['2026-12-30', '2027-01-06'], at('2026-12-23')), at('2027-01-13'));
  assert.equal(nextOccurrence(rule(), [], at('2027-01-20')), undefined);
  assert.equal(nextOccurrence(rule({ time: '13:00' }), [], at('2026-12-23')), at('2026-12-23', '13:00'));
});

test('只有一次：日期決定星期與結束日，用完就沒有下一次', () => {
  const v = validateScheduleInput(input({ repeat: 'once', endDate: undefined, weekday: undefined }), ['A']);
  assert.deepEqual([v.rule.endDate, v.rule.weekday, scheduleDates(v.rule)], ['2026-12-23', 3, ['2026-12-23']]);
  assert.equal(nextOccurrence(v.rule, [], scheduleTimeMs('2026-12-23', '08:10')), undefined);
});

test('接下來的清單含已略過的日期；今天已過的時間不列', () => {
  const s = { ...rule(), skipDates: ['2026-12-30'] };
  const list = upcomingOccurrences(s, scheduleTimeMs('2026-12-23', '08:10'));
  assert.deepEqual(list.map((x) => [x.date, x.skipped]).slice(0, 2), [['2026-12-30', true], ['2027-01-06', false]]);
});
