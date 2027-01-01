/**
 * 小考考完簽到與不在場警示（#108，1.23.0）：後端比對、標記、取消不採計、稍後處理。
 * 規格：docs/planning/QUIZ_POST_EXAM_SIGNIN_SPEC_2026-12-31.md
 * 所有資料預設拒絕學生直接讀取；只有教師 callable 與後端內部流程可存取。
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { onCall } from './callable';
import { featureAccess } from './features';
import { safeCode } from '../../shared/model';
import { taipeiDate, type AttendanceRecord, type AttendanceSession } from '../../shared/attendance';
import { applySittingPresence } from '../../shared/examCenter';
import { quizSittingId, type QuizControl } from '../../shared/platformQuiz';
import {
  PRESENCE_MATCH_TIMEOUT_MS,
  PRESENCE_NOTE_MAX,
  PRESENCE_WINDOW_MS,
  actualExamDate,
  applyPresenceMark,
  attendanceInterval,
  buildPresenceWindow,
  computePresenceMatch,
  datesBetweenTaipei,
  intervalsOverlap,
  projectPresence,
  type PresenceResponder,
  type PresenceWindow,
  type QuizPresenceDetail,
  type QuizPresenceMark,
  type QuizPresenceSummary,
} from '../../shared/quizPresence';

type CallAccess = (req: any, courseId: string, teacher?: boolean) => Promise<any>;

export type PresenceTrigger = 'finish' | 'attendance' | 'teacher' | 'backfill';

export interface RecomputePresenceOptions {
  trigger: PresenceTrigger;
  /** 僅在教師首次打開上線前舊場次時設為 true，確保待確認不會突然遮蔽舊成績。 */
  legacyIfMissing?: boolean;
  now?: number;
  /** 比對啟動時間（防止晚到的比對覆蓋較新的比對）。預設使用真實時鐘 Date.now()。 */
  matchStartedAt?: number;
  /** 單次比對逾時上限（毫秒），預設 8000ms。 */
  timeoutMs?: number;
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

function reject(
  message: string,
  code: 'failed-precondition' | 'invalid-argument' | 'permission-denied' | 'not-found' = 'failed-precondition',
): never {
  throw new HttpsError(code, message);
}

const studentKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 40 &&
  !/[\/\\.\x00-\x1f]/.test(value) &&
  !['__proto__', 'constructor', 'prototype'].includes(value);

const presenceRefFor = (db: Firestore, courseId: string, sittingId: string) =>
  db.doc(`courses/${courseId}/platformQuizzes/${sittingId}/presence/current`);
const quizRefFor = (db: Firestore, courseId: string, sittingId: string) =>
  db.doc(`courses/${courseId}/platformQuizzes/${sittingId}`);
const examRefFor = (db: Firestore, courseId: string, examId: string) =>
  db.doc(`courses/${courseId}/zuvioExams/${examId}`);
const summaryRefFor = (db: Firestore, courseId: string, classId: string) =>
  db.doc(`courses/${courseId}/examCenter/summary_${classId}`);

/**
 * 決定 round 0 的比對時間範圍（首次比對後凍結，之後補考覆寫控制文件也不會變）。
 * - 舊場次若已開過補考（round > 0），改用 round 0 作答紀錄的最早開始與最晚交卷時間。
 */
export function resolveFrozenWindow(
  quiz: Pick<QuizControl, 'round' | 'openedAt' | 'closedAt' | 'releasedAt'>,
  responders: PresenceResponder[],
  existing: Pick<QuizPresenceDetail, 'openedAt' | 'closedAt' | 'windowStart' | 'windowEnd'> | undefined,
  now: number,
): PresenceWindow {
  if (
    existing &&
    typeof existing.openedAt === 'number' &&
    existing.openedAt > 0 &&
    typeof existing.closedAt === 'number' &&
    existing.closedAt > 0 &&
    typeof existing.windowStart === 'number' &&
    typeof existing.windowEnd === 'number'
  ) {
    return {
      openedAt: existing.openedAt,
      closedAt: existing.closedAt,
      windowStart: existing.windowStart,
      windowEnd: existing.windowEnd,
    };
  }
  const starts = responders.map((r) => r.startedAt).filter((v) => Number.isFinite(v) && v > 0);
  const ends = responders
    .map((r) => (r.submittedAt && r.submittedAt > 0 ? r.submittedAt : r.startedAt))
    .filter((v) => Number.isFinite(v) && v > 0);

  if (quiz.round === 0 && quiz.openedAt > 0) {
    const openedAt = quiz.openedAt;
    const closedAt = quiz.closedAt || quiz.releasedAt || (ends.length ? Math.max(...ends) : now);
    return buildPresenceWindow(openedAt, closedAt);
  }
  const openedAt = starts.length ? Math.min(...starts) : quiz.openedAt || quiz.releasedAt || now;
  const closedAt = ends.length ? Math.max(...ends) : quiz.closedAt || quiz.releasedAt || openedAt;
  return buildPresenceWindow(openedAt, closedAt);
}

/** 將 `results` 的採計人數與平均依 `absentIds` 重算（不改動原始 results 文件）。 */
function summarizeCountedResults(
  docs: { studentId: string; score: number }[],
  absentIds: ReadonlySet<string>,
): { matched: number; average: number | null } {
  const counted = docs.filter((r) => !absentIds.has(r.studentId));
  const matched = counted.length;
  const average = matched ? counted.reduce((sum, r) => sum + r.score, 0) / matched : null;
  return { matched, average };
}

/** 從點名集合讀出與 [windowStart, windowEnd] 有重疊的正式點名節次與該班紀錄。 */
async function readOverlappingAttendance(
  db: Firestore,
  courseId: string,
  classId: string,
  win: PresenceWindow,
): Promise<{ session: AttendanceSession; records: AttendanceRecord[] }[]> {
  const dates = datesBetweenTaipei(win.windowStart, win.windowEnd);
  const col = db.collection(`courses/${courseId}/attendance`);
  const snaps = dates.length === 1
    ? [await col.where('date', '==', dates[0]).get()]
    : await Promise.all(
        Array.from({ length: Math.ceil(dates.length / 30) }, (_, i) =>
          col.where('date', 'in', dates.slice(i * 30, (i + 1) * 30)).get(),
        ),
      );
  const sessions = snaps
    .flatMap((s) => s.docs.map((d) => d.data() as AttendanceSession))
    .filter((s) => {
      if (!s || s.kind !== 'roll' || s.deletedAt) return false;
      if (!(s.classIds || []).includes(classId)) return false;
      const iv = attendanceInterval(s);
      return iv.start > 0 && intervalsOverlap(iv.start, iv.end, win.windowStart, win.windowEnd);
    });
  if (!sessions.length) return [];
  const recordSnaps = await Promise.all(
    sessions.map((s) =>
      db.collection(`courses/${courseId}/attendance/${s.id}/records`).where('classId', '==', classId).get(),
    ),
  );
  return sessions.map((session, i) => ({
    session,
    records: recordSnaps[i].docs.map((d) => d.data() as AttendanceRecord),
  }));
}

/** 盡力將失敗狀態寫回控制文件，讓學生端立刻正常顯示成績，不必等 30 秒逾時。 */
export async function markPresenceFailed(
  db: Firestore,
  courseId: string,
  sittingId: string,
  timeoutMs = 1500,
): Promise<void> {
  const qRef = quizRefFor(db, courseId, sittingId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = db.runTransaction(async (tx) => {
    const snap = await tx.get(qRef);
    const quiz = snap.data() as QuizControl | undefined;
    if (!quiz?.presence || quiz.presence.status !== 'computing') return;
    tx.set(qRef, { ...quiz, presence: { ...quiz.presence, status: 'failed' } });
  });
  work.catch(() => {});
  const timeout = new Promise<void>((_, reject) => {
    timer = setTimeout(() => reject(new Error('markPresenceFailed timeout')), timeoutMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 替單場比對加上限（預設 8 秒）。
 * - 逾時或失敗時：記警告、盡力標記 `failed`（本身亦有限時）、立即回傳 null，不拖住收卷或點名結束。
 * - 晚到的比對結果若仍較新，會在內部交易成功寫入；若已有較新的比對，則自動略過。
 */
export async function runPresenceMatchWithTimeout(
  db: Firestore,
  courseId: string,
  sittingId: string,
  opts: RecomputePresenceOptions,
  runner: (
    db: Firestore,
    courseId: string,
    sittingId: string,
    opts: RecomputePresenceOptions,
  ) => Promise<{ detail: QuizPresenceDetail; summary: QuizPresenceSummary; attendance: PresenceAttendanceMeta[] } | null> = recomputeSittingPresence,
): Promise<{ detail: QuizPresenceDetail; summary: QuizPresenceSummary; attendance: PresenceAttendanceMeta[] } | null> {
  const timeoutMs = opts.timeoutMs ?? PRESENCE_MATCH_TIMEOUT_MS;
  const matchStartedAt = opts.matchStartedAt ?? Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const work = runner(db, courseId, sittingId, { ...opts, matchStartedAt });
  // 逾時後 work 仍可能在背景繼續或失敗；接住錯誤避免 UnhandledPromiseRejection。
  work.catch((err) => {
    if (timedOut) {
      logger.warn('quizPresence.late_match_failed', { courseId, sittingId, trigger: opts.trigger, error: String(err) });
    }
  });
  const timeout = new Promise<'__timeout__'>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve('__timeout__');
    }, timeoutMs);
  });

  try {
    const raced = await Promise.race([work, timeout]);
    if (raced === '__timeout__') {
      logger.warn('quizPresence.match_timeout', { courseId, sittingId, trigger: opts.trigger, timeoutMs });
      await markPresenceFailed(db, courseId, sittingId).catch(() => {});
      return null;
    }
    return raced;
  } catch (err) {
    logger.warn('quizPresence.match_failed', { courseId, sittingId, trigger: opts.trigger, error: String(err) });
    await markPresenceFailed(db, courseId, sittingId).catch(() => {});
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 重新比對一場平台小考的簽到狀態。
 * - 全程在呼叫端交易外執行；內部寫入使用交易，不會覆蓋同時發生的教師標記或備註。
 * - 失敗時丟出例外，由呼叫端 try/catch 處理（絕不影響收卷／結算／點名）。
 */
export async function recomputeSittingPresence(
  db: Firestore,
  courseId: string,
  sittingId: string,
  opts: RecomputePresenceOptions,
): Promise<{ detail: QuizPresenceDetail; summary: QuizPresenceSummary; attendance: PresenceAttendanceMeta[] } | null> {
  const now = opts.now ?? Date.now();
  const matchStartedAt = opts.matchStartedAt ?? Date.now();
  const qRef = quizRefFor(db, courseId, sittingId);
  const pRef = presenceRefFor(db, courseId, sittingId);

  const [courseSnap, quizSnap, existingSnap] = await Promise.all([
    db.doc(`courses/${courseId}`).get(),
    qRef.get(),
    pRef.get(),
  ]);
  const course = courseSnap.data();
  if (!course || course.features?.attendance !== true) return null;
  const quiz = quizSnap.data() as QuizControl | undefined;
  if (!quiz || quiz.releasedRound < 0) return null;
  const existing = existingSnap.data() as QuizPresenceDetail | undefined;

  // 點名結束／改狀態時，只重算已有 presence 紀錄的場次，避免誤觸發舊場次批次回溯。
  if (opts.trigger === 'attendance' && !existing && !quiz.presence) return null;

  const eRef = examRefFor(db, courseId, quiz.examId);
  const [examSnap, sessionSnap, monitorSnap] = await Promise.all([
    eRef.get(),
    qRef.collection('sessions').get(),
    qRef.collection('monitor').doc('summary').get(),
  ]);
  const exam = examSnap.data();
  if (!exam || exam.answerMode !== 'platform') return null;

  const monitorStudents = (monitorSnap.data()?.students || {}) as Record<string, { name?: string }>;
  const responders: PresenceResponder[] = sessionSnap.docs
    .map((d) => d.data() as { studentId: string; round: number; startedAt: number; submittedAt?: number })
    .filter((s) => s && s.round === 0 && typeof s.studentId === 'string')
    .map((s) => ({
      studentId: s.studentId,
      name: monitorStudents[s.studentId]?.name || existing?.rows?.[s.studentId]?.name || s.studentId,
      startedAt: s.startedAt || 0,
      ...(s.submittedAt ? { submittedAt: s.submittedAt } : {}),
    }))
    .sort((a, b) => a.startedAt - b.startedAt || a.studentId.localeCompare(b.studentId));

  const win = resolveFrozenWindow(quiz, responders, existing, now);
  const attendance = await readOverlappingAttendance(db, courseId, quiz.classId, win);
  const today = taipeiDate(now);
  const attendanceMeta: PresenceAttendanceMeta[] = attendance.map(({ session }) => ({
    id: session.id,
    date: session.date,
    period: session.period,
    status: session.status,
    startedAt: session.startedAt,
    ...(session.closedAt ? { closedAt: session.closedAt } : {}),
    endsAt: session.endsAt,
    ...(session.reopenedAt ? { reopenedAt: session.reopenedAt } : {}),
    ...(session.reopenCount ? { reopenCount: session.reopenCount } : {}),
    ...(session.confirmedAt ? { confirmedAt: session.confirmedAt } : {}),
    canReopen: session.status === 'closed' && session.date === today,
  }));

  const sRef = summaryRefFor(db, courseId, quiz.classId);
  const result = await db.runTransaction(async (tx) => {
    const [freshQuizSnap, freshExamSnap, freshPresenceSnap, freshSummarySnap] = await tx.getAll(
      qRef, eRef, pRef, sRef,
    );
    const freshQuiz = freshQuizSnap.data() as QuizControl | undefined;
    const freshExam = freshExamSnap.data();
    if (!freshQuiz || !freshExam) return null;
    const freshExisting = freshPresenceSnap.data() as QuizPresenceDetail | undefined;
    // 防止晚到的比對結果覆蓋較新的比對（仍允許晚到結果覆蓋 failed 或首次補寫）。
    if (
      typeof freshExisting?.matchStartedAt === 'number' &&
      freshExisting.matchStartedAt > matchStartedAt
    ) {
      logger.info('quizPresence.stale_match_skipped', {
        courseId, sittingId, trigger: opts.trigger,
        existingAt: freshExisting.matchStartedAt, currentAt: matchStartedAt,
      });
      return null;
    }
    const legacy = freshExisting
      ? !!freshExisting.legacy
      : freshQuiz.presence?.legacy !== undefined
        ? !!freshQuiz.presence.legacy
        : opts.legacyIfMissing === true;
    const dismissed = freshExisting?.dismissed === true || freshQuiz.presence?.dismissed === true;

    const freshWin = resolveFrozenWindow(freshQuiz, responders, freshExisting, now);
    const matched = computePresenceMatch({
      sittingId,
      examId: freshQuiz.examId,
      classId: freshQuiz.classId,
      window: freshWin,
      legacy,
      responders,
      attendance,
      existing: freshExisting,
      dismissed,
      now,
    });

    const detailToSave: QuizPresenceDetail = { ...matched.detail, matchStartedAt };
    tx.set(pRef, detailToSave);
    tx.set(qRef, { ...freshQuiz, presence: matched.control });
    const sittings = freshExam.sittings || [];
    if (sittings.some((s: any) => s.id === sittingId)) {
      tx.update(eRef, {
        sittings: sittings.map((s: any) =>
          s.id === sittingId ? { ...s, presence: matched.summary } : s,
        ),
      });
    }
    const freshSummary = freshSummarySnap.data();
    if (freshSummary) {
      const nextSummary = applySittingPresence(
        freshSummary,
        freshQuiz.classId,
        sittingId,
        {
          absentIds: matched.control.absentIds,
          pendingIds: matched.control.pendingIds || [],
          actualDate: matched.summary.actualDate,
          openedAt: matched.summary.openedAt,
        },
        now,
      );
      if (nextSummary) tx.set(sRef, nextSummary);
    }
    return { ...matched, detail: detailToSave };
  });

  if (!result) return null;
  return { detail: result.detail, summary: result.summary, attendance: attendanceMeta };
}

/**
 * 點名結束、補建、修改狀態、刪除或復原後，重算與該節點名時段重疊的平台小考場次。
 * 只影響已有 `presence` 欄位的場次；失敗只記警告，絕不拋出。
 */
export async function recomputePresenceForAttendanceSession(
  db: Firestore,
  courseId: string,
  session: AttendanceSession,
  now = Date.now(),
): Promise<void> {
  if (!session || session.kind !== 'roll') return;
  const iv = attendanceInterval(session);
  if (iv.start <= 0) return;
  const classIds = [...new Set(session.classIds || [])];
  for (const classId of classIds) {
    try {
      const snap = await db
        .collection(`courses/${courseId}/platformQuizzes`)
        .where('classId', '==', classId)
        .where('releasedAt', '>=', iv.start - PRESENCE_WINDOW_MS)
        .get();
      for (const doc of snap.docs) {
        const quiz = doc.data() as QuizControl;
        if (!quiz?.presence || quiz.releasedRound < 0) continue;
        const winStart = quiz.presence.windowStart ?? ((quiz.presence.openedAt || quiz.openedAt) - PRESENCE_WINDOW_MS);
        const winEnd = quiz.presence.windowEnd ?? ((quiz.presence.actualClosedAt || quiz.closedAt || quiz.releasedAt) + PRESENCE_WINDOW_MS);
        if (!intervalsOverlap(iv.start, iv.end, winStart, winEnd)) continue;
        await runPresenceMatchWithTimeout(db, courseId, doc.id, { trigger: 'attendance', now });
      }
    } catch (err) {
      logger.warn('quizPresence.attendance_lookup_failed', { courseId, classId, sessionId: session.id, error: String(err) });
    }
  }
}

export function createQuizPresenceHandlers(
  db: Firestore,
  access: CallAccess,
  options: any,
  deps: { now?: () => number } = {},
) {
  const nowMs = () => (deps.now ? deps.now() : Date.now());
  const authenticate = featureAccess(access, 'zuvioExams');

  const identifiers = (data: any) => {
    const courseId = data?.courseId;
    const sittingId = data?.sittingId;
    if (
      typeof courseId !== 'string' ||
      !safeCode(courseId) ||
      typeof sittingId !== 'string' ||
      !quizSittingId.test(sittingId)
    ) {
      reject('課程或小考代碼格式錯誤', 'invalid-argument');
    }
    return { courseId: courseId as string, sittingId: sittingId as string };
  };

  async function readAttendanceMeta(
    courseId: string,
    detail: QuizPresenceDetail,
    now: number,
  ): Promise<PresenceAttendanceMeta[]> {
    if (!detail.attendanceSessionIds.length) return [];
    const today = taipeiDate(now);
    const refs: DocumentReference[] = detail.attendanceSessionIds.map((id) =>
      db.doc(`courses/${courseId}/attendance/${id}`),
    );
    const snaps = await db.getAll(...refs);
    return snaps
      .map((s) => s.data() as AttendanceSession | undefined)
      .filter((s): s is AttendanceSession => !!s && s.kind === 'roll' && !s.deletedAt)
      .map((s) => ({
        id: s.id,
        date: s.date,
        period: s.period,
        status: s.status,
        startedAt: s.startedAt,
        ...(s.closedAt ? { closedAt: s.closedAt } : {}),
        endsAt: s.endsAt,
        ...(s.reopenedAt ? { reopenedAt: s.reopenedAt } : {}),
        ...(s.reopenCount ? { reopenCount: s.reopenCount } : {}),
        ...(s.confirmedAt ? { confirmedAt: s.confirmedAt } : {}),
        canReopen: s.status === 'closed' && s.date === today,
      }));
  }

  function withPostExamSignin(
    summary: QuizPresenceSummary,
    attendanceSessions: PresenceAttendanceMeta[],
    closedAt: number,
  ): QuizPresenceSummary {
    if (summary.postExamSignin) return summary;
    const hasPost = attendanceSessions.some(
      (s) =>
        (typeof s.startedAt === 'number' && s.startedAt >= closedAt) ||
        (typeof s.reopenedAt === 'number' && s.reopenedAt >= closedAt),
    );
    return hasPost ? { ...summary, postExamSignin: true } : summary;
  }

  /**
   * 教師打開單場頁時讀取簽到對照明細。
   * - 若尚未比對（含上線前舊場次）、或先前比對失敗／卡在整理中，會補算一次。
   * - 上線前舊場次補算標記 legacy=true：待確認只提醒教師，不遮蔽學生分數。
   */
  const quizPresenceGet = onCall('quizPresenceGet', options, async (req) => {
    const { courseId, sittingId } = identifiers(req.data);
    const { c } = await authenticate(req, courseId, true);
    const attendanceEnabled = c.features?.attendance === true;
    const now = nowMs();
    const qRef = quizRefFor(db, courseId, sittingId);
    const pRef = presenceRefFor(db, courseId, sittingId);
    const [quizSnap, pSnap] = await Promise.all([qRef.get(), pRef.get()]);
    const quiz = quizSnap.data() as QuizControl | undefined;
    if (!quiz) reject('找不到小考', 'not-found');
    if (!(c.classIds || []).includes(quiz.classId)) reject('班級不屬於課程', 'permission-denied');
    const existing = pSnap.data() as QuizPresenceDetail | undefined;
    // 點名功能關閉時：不重算；但若場次已有比對資料，仍回傳讓教師能查看與取消不在場。
    if (!attendanceEnabled) {
      if (!existing) {
        return { enabled: false, presence: null, summary: null, attendanceSessions: [], serverAt: now };
      }
      const { summary } = projectPresence(existing);
      const attendanceSessions = await readAttendanceMeta(courseId, existing, now);
      return {
        enabled: false,
        hasData: true,
        presence: existing,
        summary: withPostExamSignin(summary, attendanceSessions, existing.closedAt),
        attendanceSessions,
        serverAt: now,
      };
    }
    if (quiz.releasedRound < 0) {
      return { enabled: true, presence: null, summary: null, attendanceSessions: [], serverAt: now };
    }
    const needsCompute =
      !existing ||
      quiz.presence?.status === 'failed' ||
      quiz.presence?.status === 'computing';
    if (needsCompute) {
      const legacyIfMissing = !quiz.presence;
      const computed = await runPresenceMatchWithTimeout(db, courseId, sittingId, {
        trigger: legacyIfMissing ? 'backfill' : 'teacher',
        legacyIfMissing,
        now,
      });
      if (!computed) {
        if (existing) {
          const { summary } = projectPresence(existing);
          const attendanceSessions = await readAttendanceMeta(courseId, existing, now);
          return {
            enabled: true,
            presence: existing,
            summary: withPostExamSignin(summary, attendanceSessions, existing.closedAt),
            attendanceSessions,
            serverAt: now,
            matchTimedOut: true,
          };
        }
        return { enabled: true, presence: null, summary: null, attendanceSessions: [], serverAt: now, matchTimedOut: true };
      }
      return {
        enabled: true,
        presence: computed.detail,
        summary: computed.summary,
        attendanceSessions: computed.attendance,
        serverAt: now,
      };
    }
    const { summary } = projectPresence(existing);
    const attendanceSessions = await readAttendanceMeta(courseId, existing, now);
    return {
      enabled: true,
      presence: existing,
      summary: withPostExamSignin(summary, attendanceSessions, existing.closedAt),
      attendanceSessions,
      serverAt: now,
    };
  });

  /**
   * 教師標記〔在場〕／〔不在場〕（可批次多人）或儲存備註（≤200 字）。
   * 每次變更寫入 auditLog（時間、教師、改前改後），並同步控制文件、考卷清單摘要與成績總表摘要。
   * 已有比對資料的場次，即使課程點名功能已關閉，教師仍可標記與取消。
   */
  const quizPresenceMark = onCall('quizPresenceMark', options, async (req) => {
    const { courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId, true);
    const attendanceEnabled = c.features?.attendance === true;
    const studentIds: unknown = req.data?.studentIds;
    if (
      !Array.isArray(studentIds) ||
      !studentIds.length ||
      studentIds.length > 200 ||
      new Set(studentIds).size !== studentIds.length ||
      studentIds.some((id) => !studentKey(id))
    ) {
      reject('請選擇有效的學生名單（1–200 人）', 'invalid-argument');
    }
    const rawMark = req.data?.mark;
    if (rawMark !== undefined && rawMark !== 'present' && rawMark !== 'absent') {
      reject('標記狀態無效', 'invalid-argument');
    }
    const rawNote = req.data?.note;
    if (rawNote !== undefined && (typeof rawNote !== 'string' || rawNote.length > PRESENCE_NOTE_MAX)) {
      reject(`備註最多 ${PRESENCE_NOTE_MAX} 字`, 'invalid-argument');
    }
    if (rawMark === undefined && rawNote === undefined) {
      reject('請提供標記或備註', 'invalid-argument');
    }
    const mark = rawMark as QuizPresenceMark | undefined;
    const note = rawNote as string | undefined;
    const now = nowMs();

    const qRef = quizRefFor(db, courseId, sittingId);
    const pRef = presenceRefFor(db, courseId, sittingId);
    const quizSnap0 = await qRef.get();
    const quiz0 = quizSnap0.data() as QuizControl | undefined;
    if (!quiz0) reject('找不到小考', 'not-found');
    if (!(c.classIds || []).includes(quiz0.classId)) reject('班級不屬於課程', 'permission-denied');
    if (quiz0.releasedRound < 0) reject('小考尚未收卷結算');

    if (!(await pRef.get()).exists) {
      if (!attendanceEnabled) reject('此課程未開啟點名功能，且本場沒有簽到比對資料');
      await runPresenceMatchWithTimeout(db, courseId, sittingId, {
        trigger: 'teacher',
        legacyIfMissing: !quiz0.presence,
        now,
      });
    }

    const eRef = examRefFor(db, courseId, quiz0.examId);
    const sRef = summaryRefFor(db, courseId, quiz0.classId);

    const out = await db.runTransaction(async (tx) => {
      const [quizSnap, examSnap, presenceSnap, summarySnap] = await tx.getAll(qRef, eRef, pRef, sRef);
      const quiz = quizSnap.data() as QuizControl | undefined;
      const exam = examSnap.data();
      const detail = presenceSnap.data() as QuizPresenceDetail | undefined;
      if (!quiz || !exam || !detail) reject('找不到簽到比對資料，請重新整理');
      const sittings = exam.sittings || [];
      const sitting = sittings.find((s: any) => s.id === sittingId);
      if (!sitting) reject('找不到場次');

      const nextRows = { ...detail.rows };
      const auditEntries: Record<string, unknown>[] = [];
      let changed = 0;
      for (const sid of studentIds as string[]) {
        const prev = nextRows[sid];
        if (!prev) reject(`學號 ${sid} 不在本場正式輪作答名單中`, 'invalid-argument');
        const applied = applyPresenceMark(prev, { mark, note }, p.uid, now);
        nextRows[sid] = applied.next;
        if (applied.changed) {
          changed++;
          auditEntries.push({
            type: 'quizPresenceMark',
            at: now,
            uid: p.uid,
            byName: String(p.name || p.email || ''),
            sittingId,
            examId: quiz.examId,
            classId: quiz.classId,
            studentId: sid,
            from: prev.mark || null,
            to: applied.next.mark || null,
            noteFrom: prev.note || '',
            noteTo: applied.next.note || '',
          });
        }
      }

      const nextDetail: QuizPresenceDetail = { ...detail, rows: nextRows };
      const { control, summary } = projectPresence(nextDetail);

      // 若教師切換了在場／不在場，重算清單上的採計人數與平均（不改動原始 results 文件）。
      let nextSittingResults = sitting.results;
      if (mark !== undefined && sitting.results?.gen) {
        const resultsSnap = await tx.get(
          eRef.collection('results').where('sittingId', '==', sittingId).where('gen', '==', sitting.results.gen),
        );
        const rawRows = resultsSnap.docs.map((d) => d.data() as { studentId: string; score: number });
        const stats = summarizeCountedResults(rawRows, new Set(control.absentIds));
        nextSittingResults = { ...sitting.results, matched: stats.matched, average: stats.average };
      }

      tx.set(pRef, nextDetail);
      tx.set(qRef, { ...quiz, presence: control });
      tx.update(eRef, {
        sittings: sittings.map((s: any) =>
          s.id === sittingId
            ? {
                ...s,
                presence: summary,
                ...(nextSittingResults ? { results: nextSittingResults } : {}),
              }
            : s,
        ),
      });
      const existingSummary = summarySnap.data();
      if (existingSummary) {
        const nextSummary = applySittingPresence(
          existingSummary,
          quiz.classId,
          sittingId,
          {
            absentIds: control.absentIds,
            pendingIds: control.pendingIds || [],
            actualDate: summary.actualDate,
            openedAt: summary.openedAt,
          },
          now,
        );
        if (nextSummary) tx.set(sRef, nextSummary);
      }
      for (const entry of auditEntries) {
        tx.set(db.collection(`courses/${courseId}/auditLog`).doc(), entry);
      }
      return { detail: nextDetail, summary, changed };
    });

    return { presence: out.detail, summary: out.summary, changed: out.changed };
  });

  /** 教師按〔稍後再處理〕：記住已略過，不再主動跳出視窗，且無點名時不再卡 10 分鐘顯示成績。 */
  const quizPresenceDismiss = onCall('quizPresenceDismiss', options, async (req) => {
    const { courseId, sittingId } = identifiers(req.data);
    const { c } = await authenticate(req, courseId, true);
    const now = nowMs();
    const qRef = quizRefFor(db, courseId, sittingId);
    const pRef = presenceRefFor(db, courseId, sittingId);
    const quiz0 = (await qRef.get()).data() as QuizControl | undefined;
    if (!quiz0) reject('找不到小考', 'not-found');
    if (!(c.classIds || []).includes(quiz0.classId)) reject('班級不屬於課程', 'permission-denied');
    const eRef = examRefFor(db, courseId, quiz0.examId);

    await db.runTransaction(async (tx) => {
      const [quizSnap, examSnap, presenceSnap] = await tx.getAll(qRef, eRef, pRef);
      const quiz = quizSnap.data() as QuizControl | undefined;
      const exam = examSnap.data();
      const detail = presenceSnap.data() as QuizPresenceDetail | undefined;
      if (!quiz) return;
      if (detail) {
        const nextDetail: QuizPresenceDetail = { ...detail, dismissed: true, dismissedAt: now };
        const { control, summary } = projectPresence(nextDetail);
        tx.set(pRef, nextDetail);
        tx.set(qRef, { ...quiz, presence: control });
        if (exam?.sittings?.some((s: any) => s.id === sittingId)) {
          tx.update(eRef, {
            sittings: exam.sittings.map((s: any) =>
              s.id === sittingId ? { ...s, presence: summary } : s,
            ),
          });
        }
      } else if (quiz.presence) {
        tx.set(qRef, { ...quiz, presence: { ...quiz.presence, dismissed: true } });
        if (exam?.sittings?.some((s: any) => s.id === sittingId)) {
          tx.update(eRef, {
            sittings: exam.sittings.map((s: any) =>
              s.id === sittingId && s.presence
                ? { ...s, presence: { ...s.presence, dismissed: true } }
                : s,
            ),
          });
        }
      }
    });
    return { ok: true };
  });

  return { quizPresenceGet, quizPresenceMark, quizPresenceDismiss };
}
