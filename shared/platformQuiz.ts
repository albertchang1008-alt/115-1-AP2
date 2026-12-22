import type { MoodCode } from './zuvioExt';

export type QuizState = 'prepared' | 'announced' | 'open' | 'closing' | 'released';
export type QuizSignal = { sittingId: string; state: QuizState; deadline: number };
export type QuizAnswerMode = 'zuvio' | 'platform';
export const quizSittingId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const quizSignalKey = (courseId: string, classId: string) => courseId + '_' + classId;

export interface QuizControl {
  courseId: string;
  examId: string;
  classId: string;
  title: string;
  label: string;
  itemCount: number;
  state: QuizState;
  round: number;
  ctl: number;
  baseSeconds: number;
  extendSeconds: number;
  openedAt: number;
  deadline: number;
  finalDeadline: number;
  extensions: Record<string, number>;
  makeupIds: string[];
  /** 補考學生的信箱（學號→小寫 Email），結算時清收件匣用；只存在教師限定的控制文件。 */
  makeupEmails?: Record<string, string>;
  releasedRound: number;
  releasedAt: number;
  releasedAtByRound: Record<string, number>;
  closedAt: number;
  withdrawnAt?: number;
}

/** 情緒快篩補填期限：該輪公布後 30 分鐘。 */
export const MOOD_WINDOW = 30 * 60_000;

export interface ResultVisibility { released: boolean; moodRequired: boolean; visible: boolean }

/**
 * 學生看得到本場逐題對錯與詳解的條件（小考結果頁與錯題處方籤共用，不可另寫一套）。
 * session.state 必須是資料庫裡的狀態，不可用畫面推算的 expired。
 */
export function resultVisible(
  quiz: Pick<QuizControl, 'releasedRound' | 'releasedAt'> & { releasedAtByRound?: Record<string, number> },
  session: { round: number; state: 'active' | 'submitted' | 'expired'; moodRequired?: boolean },
  ctx: { moodEnabled: boolean; moodRecorded: boolean; now: number },
): ResultVisibility {
  const released = session.round <= quiz.releasedRound && session.state !== 'active';
  const at = quiz.releasedAtByRound?.[session.round] || quiz.releasedAt;
  const moodRequired = ctx.moodEnabled && session.moodRequired === true && !ctx.moodRecorded &&
    (session.state === 'submitted' || (released && ctx.now < at + MOOD_WINDOW));
  return { released, moodRequired, visible: released && !moodRequired };
}

export interface QuizMonitorStudent {
  name: string;
  startedRound?: number;
  submittedRound?: number;
  extendedSeconds?: number;
  /** 補考輪的開始時間（個人計時）。 */
  startedAt?: number;
  /** 補考輪已作答題數（只在補考輪更新，供補考監看）。 */
  answered?: number;
  /** 作答中被其他視窗取代的次數。 */
  multiWindow?: number;
}

export interface QuizMonitor {
  state: QuizState;
  round: number;
  ctl: number;
  deadline: number;
  finalDeadline: number;
  makeupIds: string[];
  baseSeconds?: number;
  itemCount?: number;
  prep: 'none' | 'pending' | 'complete' | 'incomplete';
  students: Record<string, QuizMonitorStudent>;
}

export interface QuizLeaveEvent {
  studentId: string;
  round: number;
  episode: number;
  kind: 'leave' | 'return';
  at: number;
  seconds?: number;
}

export interface QuizQuestion {
  id: string;
  text: string;
  options: { id: string; text: string }[];
}

export interface QuizStudentView {
  sittingId: string;
  title: string;
  label: string;
  state: QuizState;
  round: number;
  serverAt: number;
  deadline: number;
  count: number;
  canStart: boolean;
  session?: { state: 'active' | 'submitted' | 'expired'; seq: number; answers: Record<string, string> };
  questions?: QuizQuestion[];
  moodRequired?: boolean;
  result?: {
    score: number;
    max: number;
    correct: number;
    makeup: number;
    extendedSeconds: number;
    questions: (QuizQuestion & { answer: string; selected: string; explanation: string })[];
  };
}

export interface QuizMoodResponse { mood: MoodCode; feedback: string }

export type TeacherQuizSubTab = 'classes' | 'make' | 'exams' | 'report' | 'summary' | 'export';
export type TeacherQuizOrigin = 'classes' | 'exams' | 'link';
export interface TeacherQuizRoute {
  courseId?: string;
  subTab?: TeacherQuizSubTab;
  classId?: string;
  examId?: string;
  sittingId?: string;
  from?: TeacherQuizOrigin;
}

export function teacherQuizHash(route: TeacherQuizRoute) {
  const q = new URLSearchParams();
  if (route.courseId) q.set('course', route.courseId);
  if (route.subTab) q.set('sub', route.subTab);
  if (route.classId) q.set('classId', route.classId);
  if (route.examId) q.set('examId', route.examId);
  if (route.sittingId) q.set('sittingId', route.sittingId);
  if (route.from) q.set('from', route.from);
  const qs = q.toString();
  return qs ? '#zuvio?' + qs : '#zuvio';
}

export function parseTeacherQuizHash(hash: string): TeacherQuizRoute | null {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const [path, query = ''] = raw.split('?');
  if (path !== 'zuvio') return null;
  const q = new URLSearchParams(query);
  const sub = q.get('sub');
  const from = q.get('from');
  const examId = q.get('examId') || '';
  const sittingId = q.get('sittingId') || '';
  return {
    ...(q.get('course') ? { courseId: q.get('course')! } : {}),
    ...(sub === 'classes' || sub === 'make' || sub === 'exams' || sub === 'report' || sub === 'summary' || sub === 'export' ? { subTab: sub } : {}),
    ...(q.get('classId') ? { classId: q.get('classId')! } : {}),
    ...(examId && !/[/?#]/.test(examId) ? { examId } : {}),
    ...(sittingId && quizSittingId.test(sittingId) ? { sittingId } : {}),
    ...(from === 'classes' || from === 'exams' || from === 'link' ? { from } : {}),
  };
}

export function formatQuizDurationText(totalSeconds: number) {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  if (minutes === 0) return `${seconds} 秒`;
  if (seconds === 0) return `${minutes} 分`;
  return `${minutes} 分 ${seconds} 秒`;
}

export function quizHash(courseId: string, sittingId: string) {
  return '#/course/' + encodeURIComponent(courseId) + '/quiz/' + encodeURIComponent(sittingId);
}

export function parseQuizHash(hash: string): { courseId: string; sittingId: string } | null {
  const match = /^#\/course\/([^/]+)\/quiz\/([^/?]+)$/.exec(hash);
  if (!match || !quizSittingId.test(match[2])) return null;
  try {
    return { courseId: decodeURIComponent(match[1]), sittingId: match[2] };
  } catch {
    return null;
  }
}

/** 成績分布（教師 2026-12-10）：X 軸為原始分數，每 10 分一組，固定從 0 排到滿分，不看本場最高分。 */
export function platformScoreDistribution(scores: number[], maxScore?: number) {
  const sorted = [...scores].sort((a, b) => a - b);
  const count = sorted.length;
  const top = Math.max(0, maxScore ?? 0, sorted.at(-1) ?? 0);
  const binCount = Math.max(1, Math.ceil(top / 10));
  const bins = Array.from({ length: binCount }, (_, i) => {
    const from = i * 10;
    const to = i === binCount - 1 ? Math.max(from, Math.floor(top)) : from + 9;
    return { label: from === to ? String(from) : `${from}–${to}`, from, to, count: 0 };
  });
  for (const score of sorted) bins[Math.min(binCount - 1, Math.max(0, Math.floor(score / 10)))].count++;
  return {
    count,
    maxScore: top,
    mean: count ? Math.round((sorted.reduce((sum, score) => sum + score, 0) / count) * 100) / 100 : null,
    median: count ? (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2 : null,
    min: sorted[0] ?? null,
    max: sorted.at(-1) ?? null,
    bins,
  };
}

export interface QuizLeaveSummary {
  count: number;
  seconds: number;
  /** 最近一次離開還沒回來時，離開的時刻。 */
  awaySince?: number;
  episodes: { at: number; seconds?: number }[];
}

/** 依學生彙整切出畫面紀錄（#73）。round 未給時彙整所有輪次。 */
export function summarizeQuizLeaves(
  events: (QuizLeaveEvent & { visit?: string })[], round?: number,
): Record<string, QuizLeaveSummary> {
  const inRound = events.filter((event) => round === undefined || event.round === round);
  const key = (event: QuizLeaveEvent & { visit?: string }) =>
    [event.studentId, event.round, event.visit ?? '', event.episode].join('/');
  const back = new Map<string, number>();
  for (const event of inRound) if (event.kind === 'return') back.set(key(event), event.seconds ?? 0);
  const out: Record<string, QuizLeaveSummary> = {};
  for (const event of inRound.filter((row) => row.kind === 'leave').sort((a, b) => a.at - b.at)) {
    const row = out[event.studentId] ??= { count: 0, seconds: 0, episodes: [] };
    row.count++;
    const seconds = back.get(key(event));
    if (seconds === undefined) {
      row.awaySince = event.at;
      row.episodes.push({ at: event.at });
    } else {
      row.seconds += seconds;
      delete row.awaySince;
      row.episodes.push({ at: event.at, seconds });
    }
  }
  return out;
}

/** 切出紀錄 CSV（教師端下載）：姓名、次數、總秒數、各次時間。 */
export function quizLeaveCsv(
  rows: { name: string; summary: QuizLeaveSummary }[], time: (at: number) => string,
) {
  const cell = (value: string | number) => {
    const text = String(value);
    return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  const lines = [['姓名', '離開次數', '離開總秒數', '各次（時間／秒數）'].join(',')];
  for (const { name, summary } of rows) lines.push([
    cell(name), summary.count, summary.seconds,
    cell(summary.episodes.map((row) => time(row.at) + '／' + (row.seconds ?? '未回')).join('；')),
  ].join(','));
  return '﻿' + lines.join('\n') + '\n';
}
