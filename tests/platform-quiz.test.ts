import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatQuizDurationText, parseQuizHash, parseTeacherQuizHash, platformScoreDistribution,
  quizHash, quizLeaveCsv, summarizeQuizLeaves, teacherQuizHash,
} from '../shared/platformQuiz';
import { researchCsv } from '../shared/zuvioExt';

test('teacher quiz hash round-trips course, tab, exam, sitting and return origin', () => {
  const sittingId = '16d0d163-f284-4608-905d-19106c696047';
  const examId = '22222222-2222-4222-8222-222222222222';
  const hash = teacherQuizHash({
    courseId: 'AP2-115',
    subTab: 'exams',
    classId: '甲班',
    examId,
    sittingId,
    from: 'exams',
  });
  assert.deepEqual(parseTeacherQuizHash(hash), {
    courseId: 'AP2-115',
    subTab: 'exams',
    classId: '甲班',
    examId,
    sittingId,
    from: 'exams',
  });
  assert.deepEqual(parseTeacherQuizHash('#zuvio'), {});
  assert.equal(parseTeacherQuizHash('#overview'), null);
  assert.deepEqual(parseTeacherQuizHash(`#zuvio?sittingId=not-a-uuid&sub=bad`), {});
});

test('formatQuizDurationText formats minutes and seconds clearly', () => {
  assert.equal(formatQuizDurationText(990), '16 分 30 秒');
  assert.equal(formatQuizDurationText(600), '10 分');
  assert.equal(formatQuizDurationText(45), '45 秒');
  assert.equal(formatQuizDurationText(0), '0 秒');
});

test('platform quiz deep link only carries valid scope and sitting identifiers', () => {
  const sittingId = '16d0d163-f284-4608-905d-19106c696047';
  const hash = quizHash('合成課_一', sittingId);
  assert.deepEqual(parseQuizHash(hash), { courseId: '合成課_一', sittingId });
  assert.equal(parseQuizHash(hash + '?token=x'), null);
  assert.equal(parseQuizHash('#/course/%zz/quiz/' + sittingId), null);
});

test('platform distribution uses raw scores and includes every score of 90 or higher in the last bin', () => {
  const scores = [132, 100, 90, 89.5, 59, 0];
  assert.deepEqual(platformScoreDistribution(scores), {
    count: 6,
    mean: 78.42,
    median: 89.75,
    min: 0,
    max: 132,
    bins: [
      { label: '0–59 分', count: 2 },
      { label: '60–69 分', count: 0 },
      { label: '70–79 分', count: 0 },
      { label: '80–89 分', count: 1 },
      { label: '90 分以上', count: 3 },
    ],
  });
});

test('platform distribution counts fractional scores below the next threshold without rounding', () => {
  const scores = [0, 59.5, 60, 69.5, 70, 79.5, 80, 89.5, 90];
  assert.deepEqual(platformScoreDistribution(scores).bins.map(({ count }) => count), [2, 2, 2, 2, 1]);
  const { count, mean, median, min, max, bins } = platformScoreDistribution([]);
  assert.deepEqual({ count, mean, median, min, max }, { count: 0, mean: null, median: null, min: null, max: null });
  assert.deepEqual(bins.map((bin) => bin.count), [0, 0, 0, 0, 0]);
});

test('research CSV appends makeup and leaves legacy field order intact', () => {
  const example = { classId: 'fixture', sittingLabel: '練習', startsAt: null, mood: null,
    preExamStatus: 'none' as const, correct: 1, score: 132, percentage: 66, answers: {} };
  const csv = researchCsv({ title: '示範', score: 4, items: [] }, [example, { ...example, makeup: 2 }], true);
  const [header, noMakeup, makeup] = csv.trimEnd().split(/\r?\n/);
  assert.match(header, /答對題數.*,.*補考/);
  assert.match(noMakeup, /,132,66,1,""$/);
  assert.match(makeup, /,2$/);
});

test('leave summary counts episodes per student, tracks who is away now, and keeps rounds apart (#73)', () => {
  const ev = (studentId: string, round: number, episode: number, kind: 'leave' | 'return', at: number, seconds?: number) =>
    ({ studentId, round, episode, kind, at, visit: 'v', ...(seconds === undefined ? {} : { seconds }) });
  const events = [
    ev('a', 0, 1, 'leave', 100), ev('a', 0, 1, 'return', 112, 12),
    ev('a', 0, 2, 'leave', 200), ev('a', 0, 2, 'return', 204, 4),
    ev('b', 0, 1, 'leave', 300),
    ev('c', 0, 1, 'leave', 50), ev('c', 0, 2, 'leave', 400), ev('c', 0, 2, 'return', 409, 9),
    ev('a', 1, 1, 'leave', 900),
  ];
  const round0 = summarizeQuizLeaves(events, 0);
  assert.deepEqual(round0.a, { count: 2, seconds: 16, episodes: [{ at: 100, seconds: 12 }, { at: 200, seconds: 4 }] });
  assert.equal(round0.b.awaySince, 300);
  // 較早的離開沒有記到返回，但之後又完整離開並回來：不算離開中
  assert.equal(round0.c.awaySince, undefined);
  assert.equal(round0.c.count, 2);
  assert.equal(summarizeQuizLeaves(events, 1).a.count, 1);
  assert.equal(summarizeQuizLeaves(events).a.count, 3);
  assert.deepEqual(summarizeQuizLeaves([], 0), {});
  const csv = quizLeaveCsv([{ name: '合成, 甲', summary: round0.a }, { name: '合成乙', summary: round0.b }], (at) => 't' + at);
  assert.ok(csv.startsWith('\ufeff姓名,離開次數,離開總秒數,'));
  assert.ok(csv.includes('"合成, 甲",2,16,t100／12；t200／4'));
  assert.ok(csv.includes('合成乙,1,0,t300／未回'));
});
