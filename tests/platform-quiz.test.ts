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

const binCounts = (stats: ReturnType<typeof platformScoreDistribution>) =>
  Object.fromEntries(stats.bins.filter((bin) => bin.count).map((bin) => [bin.label, bin.count]));

test('platform distribution bins raw scores by 10 points from 0 up to the full score', () => {
  const stats = platformScoreDistribution([132, 100, 90, 89.5, 59, 0], 132);
  assert.deepEqual({ ...stats, bins: undefined }, {
    count: 6, maxScore: 132, mean: 78.42, median: 89.75, min: 0, max: 132, bins: undefined,
  });
  assert.deepEqual(stats.bins.map((bin) => bin.label), [
    '0–9', '10–19', '20–29', '30–39', '40–49', '50–59', '60–69', '70–79', '80–89', '90–99',
    '100–109', '110–119', '120–129', '130–132',
  ]);
  assert.deepEqual(binCounts(stats), { '0–9': 1, '50–59': 1, '80–89': 1, '90–99': 1, '100–109': 1, '130–132': 1 });
});

test('platform distribution keeps the axis at the full score even when nobody scores high', () => {
  const stats = platformScoreDistribution([20, 35], 132);
  assert.equal(stats.bins.length, 14);
  assert.equal(stats.bins.at(-1)?.label, '130–132');
  assert.deepEqual(binCounts(stats), { '20–29': 1, '30–39': 1 });
});

test('platform distribution puts a round full score into the last 10-point bin and floors fractions', () => {
  const stats = platformScoreDistribution([0, 9.5, 10, 89.5, 90, 99.5, 100], 100);
  assert.equal(stats.bins.length, 10);
  assert.equal(stats.bins.at(-1)?.label, '90–100');
  assert.deepEqual(binCounts(stats), { '0–9': 2, '10–19': 1, '80–89': 1, '90–100': 3 });
  assert.equal(platformScoreDistribution([4]).bins.map((bin) => bin.label).join(), '0–4');
  const empty = platformScoreDistribution([], 132);
  assert.deepEqual({ count: empty.count, mean: empty.mean, median: empty.median, min: empty.min, max: empty.max },
    { count: 0, mean: null, median: null, min: null, max: null });
  assert.deepEqual(empty.bins.map((bin) => bin.count), Array(14).fill(0));
  assert.deepEqual(platformScoreDistribution([]).bins.map((bin) => bin.label), ['0']);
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
