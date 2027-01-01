import { doc, collection, getDoc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { firestore, type API } from './service';
import {
  quizSignalKey, type QuizControl, type QuizLeaveEvent, type QuizMonitor, type QuizSignal,
  type QuizStudentView, type QuizMoodResponse,
} from '../shared/platformQuiz';
import type { MoodCode } from '../shared/zuvioExt';
import type { QuizInbox } from '../shared/examCenter';
import type { QuizPresenceDetail, QuizPresenceSummary } from '../shared/quizPresence';
import { currentWindowClaim } from './singleWindow';

/** 即時監看讀取的切出事件上限（#73，原 80 筆在人多時會漏掉較早的離開）。需與 firestore.rules 一致。 */
export const LIVE_EVENT_LIMIT = 500;
export type LiveLeaveEvent = QuizLeaveEvent & { id: string; visit: string };
type Listener<T> = (next: (value: T) => void, fail: (error: Error) => void) => () => void;

export interface QuizLive {
  signal(courseId: string, classId: string): Listener<QuizSignal | null>;
  recheck(courseId: string, classId: string): Promise<QuizSignal | null>;
  monitor(courseId: string, sittingId: string): Listener<QuizMonitor>;
  events(courseId: string, sittingId: string): Listener<LiveLeaveEvent[]>;
  /** 學生「我的補考」收件匣（試務中心 1.18.0）。 */
  inbox?(courseId: string, email: string): Listener<QuizInbox | null>;
}

function signalRef(courseId: string, classId: string) {
  if (!firestore) throw Error('尚未設定小考連線');
  return doc(firestore, 'quizSignals', quizSignalKey(courseId, classId));
}

export const quizLive: QuizLive = {
  signal: (courseId, classId) => (next, fail) => onSnapshot(signalRef(courseId, classId),
    (snap) => next(snap.exists() ? snap.data() as QuizSignal : null), fail),
  async recheck(courseId, classId) {
    const snap = await getDoc(signalRef(courseId, classId));
    return snap.exists() ? snap.data() as QuizSignal : null;
  },
  monitor: (courseId, sittingId) => (next, fail) => {
    if (!firestore) throw Error('尚未設定小考連線');
    return onSnapshot(doc(firestore, 'courses', courseId, 'platformQuizzes', sittingId, 'monitor', 'summary'),
      (snap) => { if (snap.exists()) next(snap.data() as QuizMonitor); }, fail);
  },
  events: (courseId, sittingId) => (next, fail) => {
    if (!firestore) throw Error('尚未設定小考連線');
    const events = collection(firestore, 'courses', courseId, 'platformQuizzes', sittingId, 'events');
    return onSnapshot(query(events, orderBy('at', 'desc'), limit(LIVE_EVENT_LIMIT)),
      (snap) => next(snap.docs.map((row) => ({ ...row.data(), id: row.id } as LiveLeaveEvent))), fail);
  },
  inbox: (courseId, email) => (next, fail) => {
    if (!firestore) throw Error('尚未設定小考連線');
    return onSnapshot(doc(firestore, 'courses', courseId, 'quizInbox', email.toLowerCase()),
      (snap) => next(snap.exists() ? snap.data() as QuizInbox : null), fail);
  },
};

export interface QuizTeacherView {
  quiz: QuizControl;
  monitor: QuizMonitor;
  serverAt?: number;
  scores?: { studentId: string; score: number; makeup: number; extendedSeconds: number; blankStart: boolean; multiWindow?: number; presenceAbsent?: boolean }[];
  /** 結束後（closing／released）才有：本場全部切出事件。 */
  events?: LiveLeaveEvent[];
}
export interface PresenceAttendanceMeta {
  id: string;
  date: string;
  period: number;
  status: 'open' | 'closed';
  startedAt: number;
  closedAt?: number;
  endsAt: number;
  reopenedAt?: number;
  reopenCount?: number;
  confirmedAt?: number;
  canReopen: boolean;
}
export interface QuizPresenceView {
  enabled: boolean;
  hasData?: boolean;
  matchTimedOut?: boolean;
  presence: QuizPresenceDetail | null;
  summary: QuizPresenceSummary | null;
  attendanceSessions: PresenceAttendanceMeta[];
  serverAt: number;
}
/** 帳號單一視窗開啟時，寫入要帶上這個視窗的登記，後端才能拒絕被取代的舊視窗。 */
function windowField() {
  const claim = currentWindowClaim();
  return claim ? { window: claim } : {};
}
export const quizStudent = (api: API, courseId: string, sittingId: string) => {
  function call<T>(name: string, data = {}) {
    return api.call<T>(name, { courseId, sittingId, ...data });
  }
  return {
    get: () => call<QuizStudentView>('quizGet'),
    image: (image: string) => call<{ data: string }>('quizImage', { image }),
    start: (round: number) => call<QuizStudentView>('quizStart', { round, ...windowField() }),
    save: (round: number, seq: number, answers: Record<string, string>, submit = false, automatic = false) =>
      call<QuizStudentView & { savedSeq: number }>('quizSave', { round, seq, answers, submit, automatic, ...windowField() }),
    leave: (round: number, visit: string, episode: number, kind: 'leave' | 'return', seconds?: number) =>
      call<{ ok: boolean }>('quizLeave', { round, visit, episode, kind, ...(seconds === undefined ? {} : { seconds }) }),
    mood: (mood: MoodCode) => call<QuizMoodResponse>('quizMood', { mood }),
  };
};
