import type { MoodCode } from './zuvioExt';
import type { Scene } from './scene';
import {
  presenceStudentBlock,
  type QuizPresenceControl,
  type QuizPresenceStudentBlock,
} from './quizPresence';

export type QuizState = 'prepared' | 'announced' | 'open' | 'closing' | 'released';
export type QuizSignal = { sittingId: string; state: QuizState; deadline: number; opensAt?: number };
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
  /** 預定開放時間（毫秒）。只有排定自動開放的正式場才有；手動開放的場次沒有這個欄位。 */
  opensAt?: number;
  /** 由排定場次開放：公告後才加入名冊的學生也能作答。 */
  rosterLive?: boolean;
  /** 開放後尚待背景補做的事（名冊補入、考前練習快取）。 */
  followUp?: boolean;
  /** 考完簽到比對的精簡控制狀態（學生端不可直接讀）。 */
  presence?: QuizPresenceControl;
}

/** 預定開放時間最多可排到幾天後。 */
export const SCHEDULE_MAX_DAYS = 60;

export function scheduleDue(quiz: Pick<QuizControl, 'state' | 'round' | 'opensAt'>, now: number) {
  return quiz.state === 'announced' && quiz.round === 0 && !!quiz.opensAt && quiz.opensAt <= now;
}

/**
 * 時間已到的排定場次視為開放。起算點一律是預定時間，不是觸發的時刻，
 * 因此由學生、教師畫面或排程觸發，截止時間都相同。未到時間或非排定場次原樣傳回。
 */
export function openBySchedule(quiz: QuizControl, now: number): QuizControl {
  if (!scheduleDue(quiz, now)) return quiz;
  const openedAt = quiz.opensAt!;
  const deadline = openedAt + quiz.baseSeconds * 1000;
  return { ...quiz, state: 'open', ctl: quiz.ctl + 1, openedAt, deadline, finalDeadline: deadline, rosterLive: true, followUp: true };
}

const taipeiParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
/** <input type="datetime-local"> 的值，一律為台灣時間；讀回請用 parseCourseTime。 */
export function taipeiInputValue(at: number) {
  const p = Object.fromEntries(taipeiParts.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
/** 倒數文字：一小時內用 mm:ss，更久則用小時或天。 */
export function formatCountdown(totalSeconds: number) {
  const s = Math.max(0, Math.ceil(totalSeconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (s >= 86400) return `${Math.floor(s / 86400)} 天 ${Math.floor(s % 86400 / 3600)} 小時`;
  if (s >= 3600) return `${Math.floor(s / 3600)} 小時 ${pad(Math.floor(s % 3600 / 60))} 分`;
  return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
}
/** 例：12/29（二）10:10 */
export function formatOpensAt(at: number) {
  const [date, time] = taipeiInputValue(at).split('T');
  const [, month, day] = date.split('-').map(Number);
  const weekday = '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];
  return `${month}/${day}（${weekday}）${time}`;
}

/** 情緒快篩補填期限：該輪公布後 30 分鐘。 */
export const MOOD_WINDOW = 30 * 60_000;

export interface ResultVisibility {
  released: boolean;
  moodRequired: boolean;
  presenceBlock?: Exclude<QuizPresenceStudentBlock, null>;
  visible: boolean;
}

/**
 * 學生看得到本場逐題對錯與詳解的條件（小考結果頁與錯題處方籤共用，不可另寫一套）。
 * session.state 必須是資料庫裡的狀態，不可用畫面推算的 expired。
 */
export function resultVisible(
  quiz: Pick<QuizControl, 'releasedRound' | 'releasedAt' | 'presence'> & { releasedAtByRound?: Record<string, number> },
  session: { round: number; state: 'active' | 'submitted' | 'expired'; moodRequired?: boolean; studentId?: string },
  ctx: { moodEnabled: boolean; moodRecorded: boolean; now: number; attendanceEnabled?: boolean; studentId?: string },
): ResultVisibility {
  const released = session.round <= quiz.releasedRound && session.state !== 'active';
  const at = quiz.releasedAtByRound?.[session.round] || quiz.releasedAt;
  const moodRequired = ctx.moodEnabled && session.moodRequired === true && !ctx.moodRecorded &&
    (session.state === 'submitted' || (released && ctx.now < at + MOOD_WINDOW));
  const studentId = ctx.studentId ?? session.studentId ?? '';
  const block = released && !moodRequired && studentId
    ? presenceStudentBlock(quiz.presence, session.round, studentId, {
        attendanceEnabled: ctx.attendanceEnabled === true,
        now: ctx.now,
      })
    : null;
  return {
    released,
    moodRequired,
    ...(block ? { presenceBlock: block } : {}),
    visible: released && !moodRequired && !block,
  };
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
  /** 情境題組；圖片另用 quizImage 取得。 */
  scene?: Scene;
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
  /** 預定開放時間；手動開放的場次沒有。 */
  opensAt?: number;
  session?: { state: 'active' | 'submitted' | 'expired'; seq: number; answers: Record<string, string> };
  questions?: QuizQuestion[];
  moodRequired?: boolean;
  /** 考完簽到狀態造成的遮分數原因（不帶分數與詳解）。 */
  presenceBlock?: Exclude<QuizPresenceStudentBlock, null>;
  presenceMessage?: string;
  /** 僅在課程開啟點名且為 round 0 時為 true，提示已交卷學生留在座位等簽到。 */
  postExamSigninHint?: boolean;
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
