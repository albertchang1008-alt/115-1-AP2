import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCourseTime } from '../shared/model';
import { formatCountdown, formatOpensAt, openBySchedule, taipeiInputValue, type QuizControl } from '../shared/platformQuiz';

const at = Date.parse('2026-12-29T10:10:00+08:00');
const quiz: QuizControl = {
  courseId: 'c', examId: 'e', classId: 'k', title: 't', label: 'l', itemCount: 1, state: 'announced', round: 0, ctl: 3,
  baseSeconds: 900, extendSeconds: 0, openedAt: 0, deadline: 0, finalDeadline: 0, extensions: {}, makeupIds: [],
  releasedRound: -1, releasedAt: 0, releasedAtByRound: {}, closedAt: 0, opensAt: at,
};

test('scheduled quiz opens exactly on time and always counts from the scheduled time', () => {
  assert.equal(openBySchedule(quiz, at - 1), quiz);
  for (const now of [at, at + 59_000, at + 3_600_000]) {
    const open = openBySchedule(quiz, now);
    assert.deepEqual([open.state, open.ctl, open.openedAt, open.deadline, open.finalDeadline], ['open', 4, at, at + 900_000, at + 900_000]);
  }
  const { opensAt: _none, ...manual } = quiz;
  for (const other of [manual, { ...quiz, state: 'prepared' as const }, { ...quiz, state: 'released' as const }, { ...quiz, round: 1 }])
    assert.equal(openBySchedule(other, at + 1), other);
});

test('opening time is entered and shown in Taiwan time regardless of the device time zone', () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ['Asia/Taipei', 'America/New_York', 'UTC']) {
      process.env.TZ = tz;
      assert.equal(taipeiInputValue(at), '2026-12-29T10:10');
      assert.equal(parseCourseTime(taipeiInputValue(at)), at);
      assert.equal(formatOpensAt(at), '12/29（二）10:10');
      assert.equal(formatOpensAt(Date.parse('2027-01-01T00:05:00+08:00')), '1/1（五）00:05');
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('countdown text covers seconds, hours and days', () => {
  assert.deepEqual([0, 65, 3599.2, 3725, 90000].map(formatCountdown), ['00:00', '01:05', '1 小時 00 分', '1 小時 02 分', '1 天 1 小時']);
});
