import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue, type DocumentReference, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { onCall, measure, studentBurstOptions } from './callable';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { isTestClass } from '../../shared/answerIntegrity';
import { safeCode } from '../../shared/model';
import { LIMITS, optionOrderFor, shuffle, type ZExamView } from '../../shared/zuvio';
import { MOOD_BY_CODE, MOOD_CODES, type MoodCode } from '../../shared/zuvioExt';
import {
  MOOD_WINDOW, SCHEDULE_MAX_DAYS, formatOpensAt, openBySchedule, quizSignalKey, quizSittingId, resultVisible, scheduleDue, summarizeQuizLeaves, type QuizControl, type QuizLeaveEvent, type QuizMonitor, type QuizQuestion,
  type QuizStudentView,
} from '../../shared/platformQuiz';
import { splitScene } from '../../shared/scene';
import { readSceneImage } from './bankReader';
import { featureAccess } from './features';
import {
  MAKEUP_WINDOW_DEFAULT, MAKEUP_WINDOW_MAX, MAKEUP_WINDOW_MIN, applySittingResults, markPending, mergeInbox,
  type SummarySitting,
} from '../../shared/examCenter';
import { readWindowClaim, windowIsStale, type WindowClaim } from '../../shared/singleWindow';
import { PRESENCE_STUDENT_MESSAGES, actualExamDate, type QuizPresenceControl } from '../../shared/quizPresence';
import { runPresenceMatchWithTimeout, type RecomputePresenceOptions } from './quizPresence';

type Paper = ZExamView & { explanations: Record<string, string> };
type Order = { id: string; options: string[] }[];
type Session = {
  studentId: string;
  uid: string;
  classId: string;
  round: number;
  startedAt: number;
  submittedAt?: number;
  order: Order;
  answers: Record<string, string>;
  seq: number;
  state: 'active' | 'submitted' | 'expired';
  moodRequired: boolean;
  extendedSeconds?: number;
  /** 帳號單一視窗：最後一次寫入這份作答的視窗。 */
  window?: WindowClaim;
  /** 作答中被其他視窗取代的次數（只當線索）。 */
  multiWindow?: number;
};
type RosterRow = { studentId: string; name?: string; classId: string; email?: string };
type CallAccess = (req: any, courseId: string, teacher?: boolean) => Promise<any>;
type Hooks = {
  paper(courseId: string, exam: any, course: any): Promise<Paper>;
  roster(courseId: string, course: any, classes: string[]): Promise<RosterRow[]>;
  prep(courseId: string, course: any, exam: DocumentReference, sitting: any, units: string[], questions: string[]): Promise<{ incomplete: boolean }>;
  analysis(paper: Paper, results: ReturnType<typeof grade>[], revision: number, gen: string, now: number): Record<string, unknown>;
  cleanup(exam: DocumentReference, sittingId: string, revision: number): Promise<void>;
};

const MAX_SECONDS = 4 * 3600;

function reject(message: string, code: 'failed-precondition' | 'invalid-argument' | 'permission-denied' | 'aborted' = 'failed-precondition'): never {
  throw new HttpsError(code, message);
}

function boundedInt(value: unknown, low: number, high: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < low || value > high)
    reject('數值超出可用範圍', 'invalid-argument');
  return value;
}

function studentKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 40 &&
    !/[\/\\.\x00-\x1f]/.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value);
}

/** 情境題（含只有一題的）留在檔案裡的位置，題組才不會被拆開；其他題目在剩下的位置之間打亂。 */
function shuffledItems(items: Paper['items']) {
  const free = shuffle(items.filter((item) => !splitScene(item.text).passage), Math.random);
  return items.map((item) => (splitScene(item.text).passage ? item : free.shift()!));
}

function frozenOrder(paper: Paper): Order {
  return (paper.keepQuestionOrder ? paper.items : shuffledItems(paper.items)).map((item) => ({
    id: item.questionId,
    options: paper.keepOptionOrder ? item.options.map((option) => option.id)
      : optionOrderFor({ ...item, id: item.questionId }, true, Math.random),
  }));
}

function orderedQuestions(paper: Paper, order: Order): QuizQuestion[] {
  const items = new Map(paper.items.map((item) => [item.questionId, item]));
  return order.map(({ id, options }) => {
    const item = items.get(id)!;
    const texts = new Map(item.options.map((option) => [option.id, option.text]));
    return { id, text: item.text, ...(item.scene ? { scene: item.scene } : {}), options: options.map((id) => ({ id, text: texts.get(id)! })) };
  });
}

function validAnswers(order: Order, input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('答案格式錯誤', 'invalid-argument');
  const options = new Map(order.map((row) => [row.id, new Set(row.options)]));
  const entries = Object.entries(input);
  if (entries.length > order.length) reject('作答題數有誤', 'invalid-argument');
  return Object.fromEntries(entries.map(([id, choice]) => {
    const allowed = options.get(id);
    if (!allowed || typeof choice !== 'string' || (choice !== '' && !allowed.has(choice)))
      reject('選答不屬於這份考卷', 'invalid-argument');
    return [id, choice];
  }));
}

function grade(paper: Paper, session: Session) {
  const answers = Object.fromEntries(paper.items.map((item) => [item.questionId, session.answers[item.questionId] || '']));
  const correct = paper.items.filter((item) => answers[item.questionId] === item.answer).length;
  return {
    studentId: session.studentId, classId: session.classId, answers, correct, score: correct * paper.score,
    ...(session.round ? { makeup: session.round } : {}),
    ...(Object.values(answers).every((answer) => !answer) ? { blankStart: true } : {}),
    ...(session.extendedSeconds ? { extendedSeconds: session.extendedSeconds } : {}),
    startedAt: session.startedAt,
    ...(session.submittedAt ? { submittedAt: session.submittedAt } : {}),
    ...(session.multiWindow ? { multiWindow: session.multiWindow } : {}),
  };
}

/** 補考輪（round > 0）改為個人計時：開始時間＋作答時間，最晚不超過開放時段結束＋作答時間。 */
const personalTiming = (quiz: QuizControl) => quiz.round > 0;
function finalDeadlineOf(quiz: QuizControl) {
  const longest = Math.max(0, ...Object.values(quiz.extensions)) * 1000;
  return quiz.deadline + (personalTiming(quiz) ? quiz.baseSeconds * 1000 : 0) + longest;
}

export function preparedQuiz(courseId: string, examId: string, title: string, count: number, label: string, classId: string, duration?: unknown): QuizControl {
  return {
    courseId, examId, title, itemCount: count, label, classId, state: 'prepared', round: 0, ctl: 0,
    baseSeconds: duration === undefined ? count * 30 : boundedInt(duration, 1, MAX_SECONDS),
    extendSeconds: 0, openedAt: 0, deadline: 0, finalDeadline: 0, extensions: {}, makeupIds: [],
    releasedAt: 0, releasedAtByRound: {}, closedAt: 0, releasedRound: -1,
  };
}

export function createPlatformQuizHandlers(
  db: Firestore,
  access: CallAccess,
  options: any,
  hooks: Hooks,
  deps: {
    presenceTimeoutMs?: number;
    recomputePresence?: (db: Firestore, courseId: string, sittingId: string, opts: RecomputePresenceOptions) => Promise<any>;
  } = {},
) {
  const transaction: Firestore['runTransaction'] = (update, options) =>
    measure('transactionMs', () => db.runTransaction(update, options));
  const authenticate = featureAccess(access, 'zuvioExams');
  const refFor = (courseId: string, sittingId: string) => db.doc('courses/' + courseId + '/platformQuizzes/' + sittingId);
  const examFor = (quiz: QuizControl) => db.doc('courses/' + quiz.courseId + '/zuvioExams/' + quiz.examId);
  const monitorFor = (ref: DocumentReference) => ref.collection('monitor').doc('summary');
  const sessionFor = (ref: DocumentReference, student: string) => ref.collection('sessions').doc(student);
  const paperFor = (ref: DocumentReference) => ref.collection('private').doc('paper');
  const rosterFor = (ref: DocumentReference) => ref.collection('private').doc('roster');
  const moodFor = (quiz: QuizControl, sittingId: string, uid: string) =>
    examFor(quiz).collection('moods').doc(sittingId).collection('responses').doc(uid);
  const signalFor = (quiz: QuizControl) => db.collection('quizSignals').doc(quizSignalKey(quiz.courseId, quiz.classId));
  /** 作答鎖：同一學生同一時間只能作答一份考卷（含正式場與補考）。 */
  const lockFor = (courseId: string, studentId: string) => db.doc('courses/' + courseId + '/quizLocks/' + studentId);
  /** 學生「我的補考」收件匣，以小寫 Email 為鍵（firestore.rules 只讓本人讀）。 */
  const inboxFor = (courseId: string, email: string) => db.doc('courses/' + courseId + '/quizInbox/' + email);
  /** 試務中心成績總表：每班一份摘要，結算與補考時更新。 */
  const summaryFor = (courseId: string, classId: string) => db.doc('courses/' + courseId + '/examCenter/summary_' + classId);
  const readQuiz = (data: unknown) => {
    if (!data) reject('找不到小考');
    return data as QuizControl;
  };
  const readPaper = (data: unknown) => {
    if (!data) reject('考卷尚未開放');
    return data as Paper;
  };
  const identifiers = (data: any) => {
    const courseId = data?.courseId;
    const sittingId = data?.sittingId;
    if (typeof courseId !== 'string' || !safeCode(courseId) ||
        typeof sittingId !== 'string' || !quizSittingId.test(sittingId))
      reject('課程或小考代碼格式錯誤', 'invalid-argument');
    return { courseId, sittingId, ref: refFor(courseId, sittingId) };
  };
  const qualify = (p: any, quiz: QuizControl, session?: Session) => {
    if (p.teacher || p.classId !== quiz.classId || !studentKey(p.studentId) || (session && session.uid !== p.uid))
      reject('帳號或班級不符，此小考未開放給你的帳號', 'permission-denied');
  };
  const inRound = (quiz: QuizControl, studentId: string) => !quiz.round || quiz.makeupIds.includes(studentId);
  const studentDeadline = (quiz: QuizControl, studentId: string, session?: Session) => {
    const extra = (quiz.extensions[studentId] || 0) * 1000;
    if (personalTiming(quiz) && session && session.round === quiz.round)
      return Math.min(session.startedAt, quiz.deadline) + quiz.baseSeconds * 1000 + extra;
    return quiz.deadline + extra;
  };

  function mirrorControl(tx: Transaction, ref: DocumentReference, quiz: QuizControl) {
    tx.set(ref, quiz);
    tx.set(monitorFor(ref), {
      state: quiz.state, ctl: quiz.ctl, round: quiz.round, deadline: quiz.deadline,
      finalDeadline: quiz.finalDeadline, makeupIds: quiz.makeupIds, baseSeconds: quiz.baseSeconds, itemCount: quiz.itemCount,
    }, { merge: true });
    // 補考輪走個人收件匣，不佔用班級訊號；同班可同時有多個補考輪，也不影響全班正式場。
    if (quiz.round === 0) tx.set(signalFor(quiz), {
      sittingId: ref.id, state: quiz.state, deadline: quiz.deadline, ...(quiz.opensAt ? { opensAt: quiz.opensAt } : {}),
    });
  }

  /** 考卷文件裡的場次摘要（列表顯示用）。 */
  const sittingRow = (row: any, quiz: QuizControl, startsAt?: number) => {
    const { opensAt: _old, ...rest } = row;
    return {
      ...rest, platformState: quiz.state, round: quiz.round,
      ...(quiz.opensAt ? { opensAt: quiz.opensAt } : {}), ...(startsAt ? { startsAt } : {}),
    };
  };

  /**
   * 預定時間已到就在呼叫端的交易裡開放；未到時間或已開放則原樣傳回。
   * 交易保證只開一次；呼叫前要先做完其他讀取。
   */
  async function openIfDue(tx: Transaction, ref: DocumentReference, current: QuizControl, now: number): Promise<QuizControl> {
    const quiz = openBySchedule(current, now);
    if (quiz === current) return current;
    const [examDoc, courseDoc] = await tx.getAll(examFor(quiz), db.doc('courses/' + quiz.courseId));
    const exam = examDoc.data();
    const course = courseDoc.data();
    if (!exam || exam.answerMode !== 'platform' || exam.archived || !course?.features?.zuvioExams ||
        !course.published?.classIds?.includes(quiz.classId) || !exam.sittings?.some((s: any) => s.id === ref.id))
      reject('考卷、班級或課程設定已變更，無法自動開放');
    tx.update(examFor(quiz), { sittings: exam.sittings.map((s: any) => s.id === ref.id ? sittingRow(s, quiz, quiz.openedAt) : s) });
    if (course.features.zuvioMood) tx.set(monitorFor(ref), { prep: 'pending' }, { merge: true });
    mirrorControl(tx, ref, quiz);
    return quiz;
  }

  const openDue = (ref: DocumentReference) => transaction(async (tx) =>
    openIfDue(tx, ref, readQuiz((await tx.get(ref)).data()), Date.now()));
  const opening = new Map<string, Promise<QuizControl>>();
  /** 同一個執行個體內，同一場只送出一次開放交易。 */
  function openTogether(ref: DocumentReference) {
    let run = opening.get(ref.path);
    if (!run) {
      run = openDue(ref).finally(() => opening.delete(ref.path));
      opening.set(ref.path, run);
    }
    return run;
  }

  /** 排定場次開放時重讀名冊：補入公告後新增的學生。只增不減，已移除的學生仍列為應考，但登入驗證會擋下。 */
  async function syncRoster(ref: DocumentReference, quiz: QuizControl, course: any) {
    const [stored, live] = await Promise.all([rosterFor(ref).get(), hooks.roster(quiz.courseId, course, [quiz.classId])]);
    const known: string[] = stored.data()?.ids || [];
    const added = live.filter((row) => studentKey(row.studentId) && !known.includes(row.studentId))
      .slice(0, Math.max(0, LIMITS.students - known.length));
    if (!added.length) return;
    const batch = db.batch();
    batch.set(rosterFor(ref), { ids: FieldValue.arrayUnion(...added.map((row) => row.studentId)) }, { merge: true });
    batch.set(monitorFor(ref), {
      students: Object.fromEntries(added.map((row) => [row.studentId, { name: row.name || '未登記姓名' }])),
    }, { merge: true });
    await batch.commit();
  }

  async function preparePractice(ref: DocumentReference, quiz: QuizControl, course: any) {
    if (!course.features?.zuvioMood) return;
    try {
      const exam = examFor(quiz);
      const ec = (await exam.get()).data()!;
      const sitting = ec.sittings.find((s: any) => s.id === ref.id);
      const prep = await hooks.prep(quiz.courseId, course, exam, sitting, ec.items.map((it: any) => it.unitId), ec.items.map((it: any) => it.questionId));
      await monitorFor(ref).set({ prep: prep.incomplete ? 'incomplete' : 'complete' }, { merge: true });
    } catch {
      await monitorFor(ref).set({ prep: 'incomplete' }, { merge: true }).catch(monitorFailure);
    }
  }

  /** 不讓第一位按開始的學生等，改由每分鐘排程補做；失敗時保留旗標，下一分鐘重試。 */
  async function followUp(ref: DocumentReference, quiz: QuizControl) {
    const course = (await db.doc('courses/' + quiz.courseId).get()).data();
    if (!course) return;
    await syncRoster(ref, quiz, course);
    await preparePractice(ref, quiz, course);
    await ref.update({ followUp: FieldValue.delete() });
  }

  function monitorFailure() {
    logger.warn('Platform quiz monitor write deferred');
  }
  // Each student writes independent fields. A delayed start cannot overwrite the submitted field.
  async function mirrorSession(ref: DocumentReference, session: Session) {
    const active = session.state === 'active';
    const field = new FieldPath('students', session.studentId, active ? 'startedRound' : 'submittedRound');
    // 補考監看用開始時間算每人剩餘時間。
    await (active
      ? monitorFor(ref).update(field, session.round, new FieldPath('students', session.studentId, 'startedAt'), session.startedAt)
      : monitorFor(ref).update(field, session.round)).catch(monitorFailure);
  }

  function sessionView(
    ref: DocumentReference, quiz: QuizControl, session: Session | undefined, paper: Paper | undefined,
    moodRecorded: boolean, moodEnabled: boolean, studentId: string, attendanceEnabled = false,
  ): QuizStudentView {
    const now = Date.now();
    const deadline = studentDeadline(quiz, studentId, session);
    const canStart = quiz.state === 'open' && now < quiz.deadline && inRound(quiz, studentId) && !session;
    const out: QuizStudentView = {
      sittingId: ref.id, title: quiz.title, label: quiz.label, state: quiz.state, round: quiz.round,
      serverAt: now, deadline, count: quiz.itemCount, canStart, ...(quiz.opensAt && !quiz.round ? { opensAt: quiz.opensAt } : {}),
    };
    if (!session) return out;
    const visibleState = session.state === 'active' && (quiz.state !== 'open' || now >= deadline || session.round !== quiz.round)
      ? 'expired' : session.state;
    out.round = session.round;
    out.session = { state: visibleState, seq: session.seq, answers: session.answers };
    if (attendanceEnabled && session.round === 0 && visibleState !== 'active') out.postExamSigninHint = true;
    if (visibleState === 'active' && paper) out.questions = orderedQuestions(paper, session.order);
    const { moodRequired, presenceBlock, visible } = resultVisible(quiz, session, {
      moodEnabled, moodRecorded, attendanceEnabled, studentId, now,
    });
    if (moodRequired) out.moodRequired = true;
    if (presenceBlock) {
      out.presenceBlock = presenceBlock;
      out.presenceMessage = PRESENCE_STUDENT_MESSAGES[presenceBlock];
    }
    if (visible && paper) {
      const row = grade(paper, session);
      const answer = new Map(paper.items.map((item) => [item.questionId, item.answer]));
      out.result = {
        score: row.score, max: paper.score * quiz.itemCount, correct: row.correct, makeup: row.makeup || 0,
        extendedSeconds: row.extendedSeconds || 0,
        questions: orderedQuestions(paper, session.order).map((question) => ({
          ...question, answer: answer.get(question.id)!, explanation: paper.explanations[question.id] || '',
          selected: session.answers[question.id] || '',
        })),
      };
    }
    return out;
  }

  const quizGet = onCall('quizGet', { ...options, ...studentBurstOptions }, async (req) => {
    const { ref, courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId);
    // 時間已到但還沒有人按開始時，學生仍應看到可作答；真正的開放在 quizStart 或排程的交易裡。
    const quiz = openBySchedule(readQuiz((await ref.get()).data()), Date.now());
    qualify(p, quiz);
    const session = (await sessionFor(ref, p.studentId).get()).data() as Session | undefined;
    qualify(p, quiz, session);
    if (quiz.state === 'prepared') {
      reject(quiz.withdrawnAt ? '此場小考公告已撤回，目前尚未開放' : '此場小考尚未公告，請等待老師公告後再試');
    }
    if (quiz.round > 0 && !session && !inRound(quiz, p.studentId))
      reject('此小考尚未開放給你的帳號');
    const [paper, mood] = session ? await Promise.all([paperFor(ref).get(), moodFor(quiz, sittingId, p.uid).get()]) : [];
    const view = sessionView(ref, quiz, session, paper?.data() as Paper | undefined, !!mood?.exists, c.features?.zuvioMood === true, p.studentId, c.features?.attendance === true);
    // 學生已在本次簽到完成但點名尚未結束時，不誤顯示「請等老師開放簽到」或「尚未簽到」。
    if (
      session &&
      c.features?.attendance === true &&
      (view.presenceBlock === 'pending' || view.presenceBlock === 'waiting_signin') &&
      typeof p.email === 'string' && p.email
    ) {
      const attState = (await db.doc(`courses/${courseId}/attendanceState/current`).get()).data() as
        { openSessionId?: string; active?: { kind?: string; classIds?: string[] } } | undefined;
      if (
        attState?.openSessionId &&
        attState.active?.kind === 'roll' &&
        (attState.active.classIds || []).includes(quiz.classId)
      ) {
        const rec = (
          await db.doc(`courses/${courseId}/attendance/${attState.openSessionId}/records/${p.email.toLowerCase()}`).get()
        ).data() as { status?: string } | undefined;
        if (rec?.status === 'present') {
          view.presenceBlock = 'signed_waiting_close';
          view.presenceMessage = PRESENCE_STUDENT_MESSAGES.signed_waiting_close;
        }
      }
    }
    return view;
  });

  /** 情境圖片：只有當下看得到該題（作答中或成績已公布）的學生拿得到。 */
  const quizImage = onCall('quizImage', { ...options, ...studentBurstOptions }, async (req) => {
    const { ref, courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('名冊身分有誤', 'permission-denied');
    const [control, stored, paperDoc] = await db.getAll(ref, sessionFor(ref, p.studentId), paperFor(ref));
    const quiz = readQuiz(control.data());
    const session = stored.data() as Session | undefined;
    qualify(p, quiz, session);
    const paper = paperDoc.data() as Paper | undefined;
    const mood = session && session.state !== 'active' && (await moodFor(quiz, sittingId, p.uid).get()).exists;
    const view = sessionView(ref, quiz, session, paper, !!mood, c.features?.zuvioMood === true, p.studentId, c.features?.attendance === true);
    const shown = (view.questions || view.result?.questions || []).find((q) => q.scene?.image && q.scene.image.id === req.data.image);
    const item = shown && paper?.items.find((it) => it.questionId === shown.id);
    if (!item) reject('目前不能看這張圖片', 'permission-denied');
    return readSceneImage(db, courseId, item, item.scene!.group);
  });

  const quizRecentMood = onCall('quizRecentMood', options, async (req) => {
    const courseId = req.data?.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) reject('課程代碼格式錯誤', 'invalid-argument');
    const { p, c } = await authenticate(req, courseId);
    if (p.teacher || !c.features?.zuvioMood || !studentKey(p.studentId)) return { sittingId: null };
    const cutoff = Date.now() - MOOD_WINDOW;
    const candidates = await db.collection('courses').doc(courseId).collection('platformQuizzes')
      .where('classId', '==', p.classId).where('releasedAt', '>', cutoff).orderBy('releasedAt', 'desc').get();
    if (!candidates.size) return { sittingId: null };
    const sessions = await db.getAll(...candidates.docs.map((row) => sessionFor(row.ref, p.studentId)));
    for (const [index, snap] of sessions.entries()) {
      const session = snap.data() as Session | undefined;
      if (!session || session.uid !== p.uid || session.state !== 'expired' || !session.moodRequired) continue;
      const candidate = candidates.docs[index];
      const quiz = readQuiz(candidate.data());
      if (session.round > quiz.releasedRound || (quiz.releasedAtByRound[session.round] || 0) <= cutoff) continue;
      if (!(await moodFor(quiz, candidate.id, p.uid).get()).exists) return { sittingId: candidate.id };
    }
    return { sittingId: null };
  });

  const quizStart = onCall('quizStart', { ...options, ...studentBurstOptions }, async (req) => {
    const { ref, courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('名冊身分有誤', 'permission-denied');
    const requestedRound = boundedInt(req.data.round, 0, LIMITS.students);
    const sr = sessionFor(ref, p.studentId);
    const [paperDoc, rosterDoc, controlDoc] = await db.getAll(paperFor(ref), rosterFor(ref), ref);
    const paper = readPaper(paperDoc.data());
    const order = frozenOrder(paper);
    const roster = rosterDoc.data()?.ids as string[] | undefined;
    const upcoming = controlDoc.data() as QuizControl | undefined;
    // 開放瞬間全班同時按開始：先由一個請求開放，避免大家在交易裡互搶。沒成功也無妨，下面的交易會再判斷。
    if (upcoming && scheduleDue(upcoming, Date.now())) await openTogether(ref).catch(() => {});
    const claim = readWindowClaim(req.data.window);
    const lock = lockFor(courseId, p.studentId);
    const { quiz, session } = await transaction(async (tx) => {
      const [control, stored, locked] = await tx.getAll(ref, sr, lock);
      const stage = readQuiz(control.data());
      const current = stored.data() as Session | undefined;
      qualify(p, stage, current);
      const now = Date.now();
      if (stage.state === 'announced' && stage.opensAt && stage.opensAt > now)
        reject('尚未到開放時間（' + formatOpensAt(stage.opensAt) + '），請稍候');
      const quiz = await openIfDue(tx, ref, stage, now);
      if (quiz.round !== requestedRound) reject('場次輪次已更新，請重新檢查', 'aborted');
      if (current?.round === requestedRound) {
        if (current.state === 'active' && windowIsStale(current.window, claim))
          reject('你的帳號已在其他視窗開啟，請到新視窗繼續作答', 'aborted');
        if (current.state === 'active' && claim && current.window?.id !== claim.id) {
          tx.update(sr, { window: claim });
          return { quiz, session: { ...current, window: claim } };
        }
        return { quiz, session: current };
      }
      // 排定場次：身分已由現行名冊驗證，公告後才加入的學生也可作答，名單由 syncRoster 補入。
      const listed = roster?.includes(p.studentId) || (quiz.rosterLive === true && quiz.round === 0);
      if (current || quiz.state !== 'open' || !inRound(quiz, p.studentId) || !listed || now >= quiz.deadline)
        reject('此輪已停止接受作答，或未開放給你');
      const held = locked.data() as { sittingId: string; title: string; until: number } | undefined;
      if (held && held.sittingId !== ref.id && held.until > now)
        reject('你還有一份考卷「' + held.title + '」正在作答，請先交卷再開始這一份');
      const session: Session = {
        uid: p.uid, studentId: p.studentId, classId: p.classId, round: quiz.round,
        startedAt: now, order, answers: {}, seq: 0, state: 'active', moodRequired: c.features?.zuvioMood === true,
        ...(claim ? { window: claim } : {}),
      };
      tx.create(sr, session);
      const until = personalTiming(quiz) ? studentDeadline(quiz, p.studentId, session) : quiz.finalDeadline;
      tx.set(lock, { sittingId: ref.id, round: quiz.round, title: quiz.title + '（' + quiz.label + '）', until });
      return { quiz, session };
    });
    await mirrorSession(ref, session);
    const mood = session.state !== 'active' && (await moodFor(quiz, sittingId, p.uid).get()).exists;
    return sessionView(ref, quiz, session, paper, mood, c.features?.zuvioMood === true, p.studentId, c.features?.attendance === true);
  });

  const quizSave = onCall('quizSave', { ...options, ...studentBurstOptions }, async (req) => {
    const { ref, courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('名冊身分有誤', 'permission-denied');
    const round = boundedInt(req.data.round, 0, LIMITS.students);
    const seq = boundedInt(req.data.seq, 1, Number.MAX_SAFE_INTEGER);
    const submit = req.data.submit === true;
    const automatic = req.data.automatic === true && submit;
    const claim = readWindowClaim(req.data.window);
    const sr = sessionFor(ref, p.studentId);
    const lock = lockFor(courseId, p.studentId);
    const { quiz, session, ended } = await transaction(async (tx) => {
      // 作答鎖只在交卷（含時間到自動交卷）時才讀，平常存答案不多讀。
      const [control, stored, locked] = await tx.getAll(ref, sr, ...(submit ? [lock] : []));
      const quiz = readQuiz(control.data());
      const session = stored.data() as Session | undefined;
      qualify(p, quiz, session);
      if (quiz.round !== round || (session && session.round !== round)) reject('場次輪次已更新，請重新檢查', 'aborted');
      if (!session) reject('請先開始小考');
      if (session.state !== 'active') return { quiz, session, ended: false };
      const now = Date.now();
      if (quiz.state !== 'open') reject('這一輪已結束，正在結算');
      if (windowIsStale(session.window, claim)) reject('你的帳號已在其他視窗開啟，請到新視窗繼續作答', 'aborted');
      const window = claim ? { window: claim } : {};
      const release = () => { if (locked?.data()?.sittingId === ref.id) tx.delete(lock); };
      const deadline = studentDeadline(quiz, p.studentId, session);
      if (now >= deadline) {
        if (!automatic) reject('作答時間已到，使用最後一次存檔');
        const expired: Session = {
          ...session, ...window, state: 'expired', submittedAt: Math.min(now, deadline),
          extendedSeconds: quiz.extensions[p.studentId] || 0,
        };
        tx.set(sr, expired);
        release();
        return { quiz, session: expired, ended: true };
      }
      if (automatic) return { quiz, session, ended: false }; // A teacher may have just extended this student's time.
      if (seq <= session.seq) {
        if (submit) reject('答案已在另一個畫面更新，請重新確認', 'aborted');
        return { quiz, session, ended: false };
      }
      const next: Session = {
        ...session, ...window, seq, answers: validAnswers(session.order, req.data.answers),
        ...(submit ? { state: 'submitted' as const, submittedAt: now, extendedSeconds: quiz.extensions[p.studentId] || 0 } : {}),
      };
      tx.set(sr, next);
      if (submit) release();
      return { quiz, session: next, ended: submit };
    });
    const finished = session.state !== 'active';
    if (finished) await mirrorSession(ref, session);
    // 補考監看：只在補考輪更新已答題數（正式場不多寫，控制費用）。
    if (personalTiming(quiz) && session.round === quiz.round) {
      const answered = Object.values(session.answers || {}).filter(Boolean).length;
      await monitorFor(ref).update(new FieldPath('students', p.studentId, 'answered'), answered).catch(monitorFailure);
    }
    if (ended && personalTiming(quiz)) {
      if (p.email) {
        const inboxRef = inboxFor(courseId, String(p.email).toLowerCase());
        await inboxRef.get().then((snap) => {
          const items = { ...((snap.data() as { items?: Record<string, unknown> } | undefined)?.items || {}) };
          if (ref.id in items) {
            delete items[ref.id];
            return inboxRef.set({ items });
          }
        }).catch(() => {});
      }
      await closeIfAllDone(ref, quiz.round).catch(() => logger.warn('Makeup auto-close deferred'));
    }
    const mood = finished && (await moodFor(quiz, sittingId, p.uid).get()).exists;
    const view = sessionView(ref, quiz, session, undefined, mood, c.features?.zuvioMood === true, p.studentId, c.features?.attendance === true);
    return { ...view, savedSeq: session.seq };
  });

  const quizMood = onCall('quizMood', options, async (req) => {
    const { ref, courseId, sittingId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId);
    if (!c.features?.zuvioMood || !studentKey(p.studentId)) reject('此課程未開放情緒簽到', 'permission-denied');
    const mood = req.data.mood as MoodCode;
    if (!MOOD_CODES.includes(mood)) reject('請選擇情緒狀態', 'invalid-argument');
    const selected = await transaction(async (tx) => {
      const [control, stored] = await tx.getAll(ref, sessionFor(ref, p.studentId));
      const quiz = readQuiz(control.data());
      const session = stored.data() as Session | undefined;
      qualify(p, quiz, session);
      if (!session) reject('請先交卷');
      const moodRef = moodFor(quiz, sittingId, p.uid);
      const old = await tx.get(moodRef);
      if (old.exists) return old.data()!.mood as MoodCode;
      if (!sessionView(ref, quiz, session, undefined, false, true, p.studentId).moodRequired)
        reject('情緒簽到時間已結束或尚未交卷');
      tx.create(moodRef, { uid: p.uid, classId: p.classId, studentId: p.studentId, mood, submittedAt: Date.now() });
      return mood;
    });
    return { mood: selected, feedback: MOOD_BY_CODE[selected].feedback };
  });

  const quizLeave = onCall('quizLeave', { ...options, ...studentBurstOptions }, async (req) => {
    const { ref, courseId } = identifiers(req.data);
    const { p } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('名冊身分有誤', 'permission-denied');
    const round = boundedInt(req.data.round, 0, LIMITS.students);
    const episode = boundedInt(req.data.episode, 1, 120);
    const kind = req.data.kind;
    const visit = req.data.visit;
    if ((kind !== 'leave' && kind !== 'return') || typeof visit !== 'string' || !quizSittingId.test(visit))
      reject('離開紀錄格式有誤', 'invalid-argument');
    const seconds = kind === 'return' ? boundedInt(req.data.seconds, 0, MAX_SECONDS) : undefined;
    const doc = ref.collection('events').doc(String(round) + '_' + p.studentId + '_' + visit + '_' + episode + '_' + kind);
    const [control, stored] = await db.getAll(ref, sessionFor(ref, p.studentId));
    const quiz = readQuiz(control.data());
    const session = stored.data() as Session | undefined;
    qualify(p, quiz, session);
    if (!session || round !== session.round || round !== quiz.round) reject('此輪作答已結束', 'aborted');
    if (quiz.state !== 'open' || session.state !== 'active') return { ok: true };
    const event: QuizLeaveEvent & { visit: string } = {
      studentId: p.studentId, round, episode, kind, at: Date.now(), visit, ...(seconds === undefined ? {} : { seconds }),
    };
    try {
      await doc.create(event);
    } catch (error) {
      if ((error as { code?: number }).code !== 6) throw error;
    }
    return { ok: true };
  });

  async function finish(ref: DocumentReference, quiz: QuizControl) {
    // Once closing, this round's answers and deadlines are immutable.
    // 排定場次若在背景補做前就結束，先補名冊，之後才能替新加入的學生開補考。
    if (quiz.followUp) await followUp(ref, quiz).catch(() => logger.warn('Scheduled quiz follow-up deferred'));
    const exam = examFor(quiz);
    const [paperDoc, all, eventDocs] = await Promise.all([
      paperFor(ref).get(), ref.collection('sessions').get(),
      ref.collection('events').orderBy('at').limit(LEAVE_EVENT_LIMIT).get(),
    ]);
    const paper = readPaper(paperDoc.data());
    // A duplicate worker can resume after a newer round has opened. Its batch can only touch its own round.
    const eligible = all.docs.filter((doc) => doc.data().round <= quiz.round);
    const finished = eligible.map((doc) => {
      const session = doc.data() as Session;
      if (session.state !== 'active' || session.round !== quiz.round) return { doc, session, changed: false };
      return {
        doc, changed: true,
        session: {
          ...session, state: 'expired' as const,
          submittedAt: Math.min(quiz.closedAt, studentDeadline(quiz, session.studentId, session)),
          extendedSeconds: quiz.extensions[session.studentId] || 0,
        },
      };
    });
    const events = eventDocs.docs.map((doc) => doc.data() as QuizLeaveEvent & { visit?: string });
    const leavesByRound = new Map<number, ReturnType<typeof summarizeQuizLeaves>>();
    const leavesOf = (session: Session) => {
      if (!leavesByRound.has(session.round)) leavesByRound.set(session.round, summarizeQuizLeaves(events, session.round));
      return leavesByRound.get(session.round)![session.studentId]?.count || 0;
    };
    const changed = finished.filter((row) => row.changed);
    if (changed.length) {
      const batch = db.batch();
      for (const { doc, session } of changed) batch.set(doc.ref, session);
      await batch.commit();
      // 教師手動結束或系統自動收卷時，一併釋放尚未交卷學生的作答鎖。
      const lockSnaps = await Promise.all(changed.map(({ session }) => lockFor(quiz.courseId, session.studentId).get()));
      const staleLocks = lockSnaps.filter((snap) => {
        const lockData = snap.data() as { sittingId?: string; round?: number } | undefined;
        return lockData?.sittingId === ref.id && lockData?.round === quiz.round;
      });
      if (staleLocks.length) {
        const lockBatch = db.batch();
        staleLocks.forEach((snap) => lockBatch.delete(snap.ref));
        await lockBatch.commit();
      }
    }
    const rows = finished.map(({ session }) => ({ ...grade(paper, session), leaves: leavesOf(session) }));
    const gen = randomUUID();
    const now = Date.now();
    const summary = summaryFor(quiz.courseId, quiz.classId);
    const courseRef = db.doc('courses/' + quiz.courseId);
    let runPresenceMatch = false;
    const priorRevision = await transaction(async (tx) => {
      const [currentDoc, examDoc, summaryDoc, courseDoc] = await tx.getAll(
        ref, exam, summary, ...(quiz.round === 0 ? [courseRef] : []),
      );
      const current = readQuiz(currentDoc.data());
      if (current.state !== 'closing' || current.round !== quiz.round || current.ctl !== quiz.ctl) return null;
      const examData = examDoc.data();
      const sitting = examData?.sittings.find((s: any) => s.id === ref.id);
      if (!sitting) reject('找不到場次');
      const attendanceEnabled = courseDoc?.data()?.features?.attendance === true;
      const absentIds = current.presence?.absentIds || [];
      const absentSet = new Set(absentIds);
      const actualOpenedAt = current.round === 0
        ? (current.openedAt || sitting.startsAt || now)
        : (current.presence?.openedAt || sitting.startsAt || 0);
      const actualClosedAt = current.round === 0
        ? (current.closedAt || now)
        : (current.presence?.actualClosedAt || current.closedAt || now);
      const meta: SummarySitting = {
        examId: quiz.examId, title: examData!.title || quiz.title, label: sitting.label || quiz.label,
        date: actualExamDate(actualOpenedAt, sitting.date || ''),
        startsAt: actualOpenedAt || now, max: paper.score * paper.items.length, mode: 'platform',
      };
      tx.set(summary, applySittingResults(summaryDoc.data(), quiz.classId, ref.id, meta, rows, now, {
        absentIds, pendingIds: current.presence?.pendingIds || [],
      }));
      const revision = (sitting.results?.revision || 0) + 1;
      for (const row of rows)
        tx.set(exam.collection('results').doc(gen + '_' + row.studentId), { ...row, sittingId: ref.id, gen, revision });
      const counts = { notInRoster: 0, disabled: 0, wrongClass: 0, needTextId: 0, duplicate: 0 };
      const countedRows = rows.filter((row) => !absentSet.has(row.studentId));
      const results = {
        gen, revision, matched: countedRows.length, importedAt: now, counts,
        average: countedRows.length ? countedRows.reduce((sum, row) => sum + row.score, 0) / countedRows.length : null,
      };
      tx.update(exam, { sittings: examData!.sittings.map((s: any) => s.id === ref.id
        ? { ...s, results, platformState: 'released', round: quiz.round } : s) });
      // 試題分析不排除未到場學生（規格第 5 之二節）
      tx.set(exam.collection('analysis').doc(ref.id), hooks.analysis(paper, rows, revision, gen, now));
      const nextPresence: QuizPresenceControl | undefined =
        current.round === 0 && attendanceEnabled
          ? {
              status: 'computing',
              closedAt: actualClosedAt,
              openedAt: actualOpenedAt,
              actualClosedAt,
              absentIds: [...absentIds],
              ...(current.presence?.dismissed ? { dismissed: true } : {}),
            }
          : current.presence;
      runPresenceMatch = current.round === 0 && attendanceEnabled;
      mirrorControl(tx, ref, {
        ...current, state: 'released', ctl: current.ctl + 1, releasedRound: current.round, releasedAt: now,
        releasedAtByRound: { ...current.releasedAtByRound, [current.round]: now },
        ...(nextPresence ? { presence: nextPresence } : {}),
      });
      return revision;
    });
    if (priorRevision !== null && personalTiming(quiz)) await clearInbox(quiz, ref.id).catch(() => logger.warn('Makeup inbox cleanup deferred'));
    if (priorRevision !== null) {
      if (priorRevision > 1) await hooks.cleanup(exam, ref.id, priorRevision).catch(() => logger.warn('Platform quiz result cleanup deferred'));
      if (runPresenceMatch) {
        await runPresenceMatchWithTimeout(
          db,
          quiz.courseId,
          ref.id,
          { trigger: 'finish', now: Date.now(), ...(deps.presenceTimeoutMs !== undefined ? { timeoutMs: deps.presenceTimeoutMs } : {}) },
          deps.recomputePresence,
        );
      }
    }
  }

  async function preparePaper(ref: DocumentReference, quiz: QuizControl, course: any) {
    const exam = (await examFor(quiz).get()).data();
    if (!exam || exam.answerMode !== 'platform' || exam.archived) reject('找不到可用的考卷');
    const [paper, roster] = await Promise.all([
      hooks.paper(quiz.courseId, exam, course),
      hooks.roster(quiz.courseId, course, [quiz.classId]),
    ]);
    if (roster.length > LIMITS.students || roster.some((row) => !studentKey(row.studentId)) ||
        new Set(roster.map((row) => row.studentId)).size !== roster.length)
      reject('名冊學號無效、重複或超過場次人數上限');
    if (!roster.length) reject('這一班沒有可作答的學生');
    if (Buffer.byteLength(JSON.stringify(paper), 'utf8') > 800_000) reject('考卷過大，請減少題數');
    return { paper, roster };
  }

  async function closeDue(ref: DocumentReference, version: number) {
    const quiz = await transaction(async (tx) => {
      const quiz = readQuiz((await tx.get(ref)).data());
      if (quiz.state === 'closing') return quiz;
      if (quiz.state !== 'open' || quiz.ctl !== version || quiz.finalDeadline > Date.now()) return null;
      const closing: QuizControl = { ...quiz, state: 'closing', ctl: quiz.ctl + 1, closedAt: Date.now() };
      mirrorControl(tx, ref, closing);
      return closing;
    });
    if (quiz) await finish(ref, quiz);
  }

  /** 補考輪結算後（含教師提早結束），把這一場從所有被指派學生的「我的補考」移除。 */
  async function clearInbox(quiz: QuizControl, sittingId: string) {
    const refs = Object.values(quiz.makeupEmails || {}).filter(Boolean).map((email) => inboxFor(quiz.courseId, email));
    if (!refs.length) return;
    const snaps = await db.getAll(...refs);
    const batch = db.batch();
    let dirty = false;
    snaps.forEach((snap, i) => {
      const items = { ...((snap.data() as { items?: Record<string, unknown> } | undefined)?.items || {}) };
      if (!(sittingId in items)) return;
      delete items[sittingId];
      batch.set(refs[i], { items });
      dirty = true;
    });
    if (dirty) await batch.commit();
  }

  /** 補考輪：指派的學生都交卷（或時間到）後立即結算，不必等開放時段結束。 */
  async function closeIfAllDone(ref: DocumentReference, round: number) {
    const closing = await transaction(async (tx) => {
      const quiz = readQuiz((await tx.get(ref)).data());
      if (quiz.state !== 'open' || quiz.round !== round || !personalTiming(quiz) || !quiz.makeupIds.length) return null;
      const rows = await tx.getAll(...quiz.makeupIds.map((id) => sessionFor(ref, id)));
      if (rows.some((doc) => {
        const session = doc.data() as Session | undefined;
        return !session || session.round !== round || session.state === 'active';
      })) return null;
      const next: QuizControl = { ...quiz, state: 'closing', ctl: quiz.ctl + 1, closedAt: Date.now() };
      mirrorControl(tx, ref, next);
      return next;
    });
    if (closing) await finish(ref, closing);
  }


  /** 每分鐘：補開沒人按開始的到期排定場次、補做開放後的背景工作、收卷結算。 */
  const quizExpireDue = onSchedule({ ...options, schedule: 'every 1 minutes', timeZone: 'Asia/Taipei' }, async () => {
    const active = await db.collectionGroup('platformQuizzes').where('state', 'in', ['announced', 'open', 'closing']).get();
    const outcomes = await Promise.allSettled(active.docs.map(async (doc) => {
      let quiz = doc.data() as QuizControl;
      if (quiz.state === 'announced') {
        if (!scheduleDue(quiz, Date.now())) return;
        quiz = await openDue(doc.ref);
      }
      // 排程延誤到已過截止時間時，同一輪就接著收尾（finish 會先補做 followUp）。
      if (quiz.state === 'closing' || (quiz.state === 'open' && quiz.finalDeadline <= Date.now())) await closeDue(doc.ref, quiz.ctl);
      else if (quiz.state === 'open' && quiz.followUp) await followUp(doc.ref, quiz);
    }));
    if (outcomes.some((outcome) => outcome.status === 'rejected')) throw Error('部分小考尚未開放或結算，下一輪會重試');
  });

  const quizTeacherGet = onCall('quizTeacherGet', options, async (req) => {
    const { courseId, ref } = identifiers(req.data);
    const { c } = await authenticate(req, courseId, true);
    let quiz = readQuiz((await ref.get()).data());
    if (scheduleDue(quiz, Date.now())) quiz = await openDue(ref);
    if (quiz.state !== 'prepared') {
      const monitor = (await monitorFor(ref).get()).data() as QuizMonitor;
      const rows = await ref.collection('sessions').get();
      const sessions = rows.docs.map((doc) => doc.data() as Session);
      // The live projection is best effort. Opening the screen repairs any missed projection from the source data.
      for (const session of sessions) {
        const shown = monitor.students[session.studentId];
        if (!shown) continue;
        const complete = session.state !== 'active' || session.round <= quiz.releasedRound;
        if ((complete ? shown.submittedRound : shown.startedRound) !== session.round) {
          if (quiz.state === 'open' && session.round === quiz.round) await monitorFor(ref).update(
            new FieldPath('students', session.studentId, complete ? 'submittedRound' : 'startedRound'), session.round,
          ).catch(monitorFailure);
        }
        shown.startedRound ??= session.round;
        if (complete) shown.submittedRound = session.round;
      }
      const paper = quiz.releasedRound >= 0 ? readPaper((await paperFor(ref).get()).data()) : null;
      const absentSet = new Set(quiz.presence?.absentIds || []);
      const scores = paper ? sessions.filter((session) => session.round <= quiz.releasedRound)
        .map((session) => {
          const { studentId, score, makeup, extendedSeconds, blankStart } = grade(paper, session);
          return {
            studentId, score, makeup: makeup || 0, extendedSeconds: extendedSeconds || 0, blankStart: !!blankStart,
            ...(absentSet.has(studentId) ? { presenceAbsent: true } : {}),
          };
        }) : [];
      // 切出畫面紀錄（#73）：考試中由教師端即時監聽；結束後改由這裡一次讀回，讓紀錄在批改與公布後仍可查。
      const events = quiz.state === 'open' ? undefined : (await ref.collection('events').orderBy('at').limit(LEAVE_EVENT_LIMIT).get())
        .docs.map((doc) => ({ ...doc.data(), id: doc.id }));
      return { quiz, monitor, scores, ...(events ? { events } : {}), serverAt: Date.now() };
    }
    const roster = await hooks.roster(courseId, c, [quiz.classId]);
    return { quiz, monitor: {
      state: quiz.state, round: quiz.round, ctl: quiz.ctl, deadline: 0, finalDeadline: 0,
      makeupIds: [], prep: 'none', students: Object.fromEntries(roster.map((row) => [row.studentId, { name: row.name || '未登記姓名' }])),
    } satisfies QuizMonitor, serverAt: Date.now() };
  });

  type ControlResult = { ok: true; round: number; ctl: number };
  /** 教師控制一場小考（單場頁面與試務中心批次補考共用）。 */
  async function control(p: any, c: any, courseId: string, ref: DocumentReference, data: any): Promise<ControlResult> {
    const action = data.action;
    if (!['duration', 'announce', 'schedule', 'withdraw', 'open', 'extend', 'extendStudent', 'end', 'makeup'].includes(action))
      reject('操作無效', 'invalid-argument');
    const expected = boundedInt(data.ctl, 0, Number.MAX_SAFE_INTEGER);
    const before = readQuiz((await ref.get()).data());
    if (!c.published?.classIds?.includes(before.classId)) reject('班級已不在發布名冊');
    // 公告時可一併排定；schedule 只改已排定場次的時間。
    const opensAt = action === 'schedule' || (action === 'announce' && data.opensAt !== undefined)
      ? boundedInt(data.opensAt, 1, Number.MAX_SAFE_INTEGER) : 0;
    const openingPaper = action === 'announce' && before.state === 'prepared'
      ? await preparePaper(ref, before, c) : null;
    const windowSeconds = action === 'makeup'
      ? boundedInt(data.windowSeconds ?? MAKEUP_WINDOW_DEFAULT, MAKEUP_WINDOW_MIN, MAKEUP_WINDOW_MAX) : 0;
    const emails = action === 'makeup'
      ? new Map((await hooks.roster(courseId, c, [before.classId])).map((row) => [row.studentId, String(row.email || '').toLowerCase()]))
      : null;
    const next = await transaction(async (tx) => {
      const [stored, examDoc, courseDoc] = await tx.getAll(ref, examFor(before), db.collection('courses').doc(courseId));
      const current = readQuiz(stored.data());
      const exam = examDoc.data();
      if (!exam || exam.answerMode !== 'platform' || exam.archived || !courseDoc.data()?.teacherIds?.includes(p.uid) ||
          !courseDoc.data()?.features?.zuvioExams || !courseDoc.data()?.published?.classIds?.includes(current.classId))
        reject('考卷、班級或管理權限已變更');
      if (action === 'end' && (current.state === 'closing' || current.state === 'released') && data.round === current.round)
        return current;
      if (current.ctl !== expected) reject('小考狀態已更新，請重新整理', 'aborted');
      const now = Date.now();
      const quiz = { ...current, ctl: current.ctl + 1 };
      const target = exam.sittings.find((s: any) => s.id === ref.id);
      if (!target) reject('找不到場次');
      const state = current.state;
      if (data.round !== current.round) reject('場次輪次已更新，請重新整理', 'aborted');
      const due = scheduleDue(current, now);
      if (due && action !== 'open') reject('預定開放時間已到，本場已開放作答，請重新整理');
      if (opensAt && opensAt <= now) reject('預定開放時間必須晚於現在', 'invalid-argument');
      if (opensAt > now + SCHEDULE_MAX_DAYS * 86_400_000) reject('預定開放時間最多排到 ' + SCHEDULE_MAX_DAYS + ' 天後', 'invalid-argument');
      if (action === 'schedule') {
        if (state !== 'announced' || current.round !== 0 || !current.opensAt) reject('只有已排定且尚未開放的場次可以改時間');
        quiz.opensAt = opensAt;
      } else if (action === 'duration') {
        if (state !== 'prepared' && state !== 'announced') reject('作答已經開始');
        quiz.baseSeconds = boundedInt(data.seconds, 1, MAX_SECONDS);
      } else if (action === 'withdraw') {
        if (state !== 'announced' || current.round !== 0) reject('只有已公告且尚未開放的場次可以撤回');
        const activeSignal = await tx.get(signalFor(quiz));
        quiz.state = 'prepared';
        quiz.withdrawnAt = now;
        delete quiz.opensAt;
        if (activeSignal.exists && activeSignal.data()?.sittingId === ref.id) tx.delete(signalFor(quiz));
        tx.set(monitorFor(ref), { state: 'prepared', ctl: quiz.ctl }, { merge: true });
      } else if (action === 'announce' || action === 'open' || action === 'makeup') {
        const scope = db.collection('quizSignalScopes').doc(signalFor(quiz).id);
        const [active, scopeDoc, rosterDoc] = await tx.getAll(signalFor(quiz), scope, rosterFor(ref));
        const signal = active.data();
        if (scopeDoc.exists && (scopeDoc.data()?.courseId !== courseId || scopeDoc.data()?.classId !== quiz.classId))
          reject('此班級的小考訊號代碼與其他課程衝突');
        // 補考輪不佔班級訊號，所以不受「同班另一場小考」限制。
        if (action !== 'makeup' && signal?.sittingId !== ref.id && ['announced', 'open', 'closing'].includes(signal?.state)) {
          const other = (await tx.get(refFor(courseId, signal!.sittingId))).data() as QuizControl | undefined;
          reject('這班已有另一場小考' + (other ? '「' + other.title + '（' + other.label + '）」' : '') +
            '已公告或進行中，請先結束或撤回那一場');
        }
        if (action === 'makeup') {
          if (state !== 'released') reject('請等目前場次批改完成');
          const ids: unknown = data.studentIds;
          if (!Array.isArray(ids) || !ids.length || ids.length > LIMITS.students ||
              ids.some((id) => !studentKey(id) || !rosterDoc.data()?.ids?.includes(id)) || new Set(ids).size !== ids.length)
            reject('請選擇本場缺考學生', 'invalid-argument');
          if (ids.some((id) => current.presence?.absentIds?.includes(id as string)))
            reject('未到場學生預設不可補考');
          const existing = await tx.getAll(...ids.map((id) => sessionFor(ref, id)));
          if (existing.some((doc) => doc.exists)) reject('只能選擇未開始過的學生');
          if (ids.some((id) => !emails!.get(id))) reject('名冊缺少學生信箱，無法通知補考');
          const inboxRefs = ids.map((id) => inboxFor(courseId, emails!.get(id)!));
          const summaryRef = summaryFor(courseId, quiz.classId);
          const [summaryDoc, ...inboxDocs] = await tx.getAll(summaryRef, ...inboxRefs);
          quiz.round++;
          quiz.makeupIds = [...ids];
          quiz.makeupEmails = Object.fromEntries(ids.map((id) => [id, emails!.get(id)!]));
          quiz.extensions = {};
          quiz.extendSeconds = 0;
          const windowEnd = now + windowSeconds * 1000;
          inboxRefs.forEach((inbox, i) => tx.set(inbox, mergeInbox(inboxDocs[i].data(), ref.id, {
            examId: quiz.examId, title: quiz.title, label: quiz.label, round: quiz.round,
            deadline: windowEnd, baseSeconds: quiz.baseSeconds, at: now,
          }, now)));
          tx.set(summaryRef, markPending(summaryDoc.data(), quiz.classId, ref.id, ids, quiz.round, now));
        } else if ((action === 'announce' && state !== 'prepared') || (action === 'open' && state !== 'announced')) {
          reject('本場狀態無法再次公告或開放');
        }
        if (state === 'prepared' && !openingPaper) reject('請重新準備考卷', 'aborted');
        if (openingPaper) {
          tx.set(paperFor(ref), openingPaper.paper);
          tx.set(rosterFor(ref), { ids: openingPaper.roster.map((row) => row.studentId) });
          tx.set(monitorFor(ref), {
            prep: 'none',
            students: Object.fromEntries(openingPaper.roster.map((row) => [row.studentId, { name: row.name || '未登記姓名' }])),
          }, { merge: true });
        }
        if (!scopeDoc.exists) tx.create(scope, { courseId, classId: quiz.classId });
        if (action === 'announce') {
          delete quiz.withdrawnAt;
          delete quiz.opensAt;
          if (opensAt) quiz.opensAt = opensAt;
        }
        quiz.state = action === 'announce' ? 'announced' : 'open';
        if (quiz.state === 'open') {
          // 預定時間已到才按開放：仍從預定時間起算；提早開放：從現在起算並取消排定。
          const from = due ? current.opensAt! : now;
          if (!quiz.round && current.opensAt) {
            quiz.rosterLive = true;
            quiz.followUp = true;
            if (!due) delete quiz.opensAt;
          }
          quiz.openedAt = from;
          // 補考輪：deadline 是開放時段結束（之後不能再開始），每人另依開始時間個人計時。
          quiz.deadline = from + (action === 'makeup' ? windowSeconds : quiz.baseSeconds) * 1000;
          quiz.finalDeadline = finalDeadlineOf(quiz);
          if (!quiz.round && c.features?.zuvioMood)
            tx.set(monitorFor(ref), { prep: 'pending' }, { merge: true });
        }
      } else {
        if (state !== 'open') reject('這一輪目前未開放');
        if (action === 'end') {
          quiz.state = 'closing';
          quiz.closedAt = now;
        } else {
          const seconds = boundedInt(data.seconds, 1, 3600);
          if (action === 'extendStudent') {
            const studentId = data.studentId;
            if (!studentKey(studentId)) reject('請選擇學生', 'invalid-argument');
            const [storedSession, storedLock] = await tx.getAll(sessionFor(ref, studentId), lockFor(courseId, studentId));
            const session = storedSession.data() as Session | undefined;
            if (session?.state !== 'active' || session.round !== quiz.round || now >= studentDeadline(current, studentId, session))
              reject('這位學生已停止作答');
            quiz.extensions = { ...quiz.extensions, [studentId]: boundedInt((quiz.extensions[studentId] || 0) + seconds, 1, MAX_SECONDS) };
            tx.update(monitorFor(ref), new FieldPath('students', studentId, 'extendedSeconds'), quiz.extensions[studentId]);
            const lockData = storedLock.data() as { sittingId?: string; round?: number } | undefined;
            if (lockData?.sittingId === ref.id && lockData?.round === quiz.round) {
              tx.set(lockFor(courseId, studentId), { ...lockData, until: studentDeadline(quiz, studentId, session) });
            }
          } else {
            if (now >= current.deadline) reject(personalTiming(current) ? '補考開放時段已結束' : '全班作答時間已到');
            quiz.extendSeconds = boundedInt(quiz.extendSeconds + seconds, 1, MAX_SECONDS);
            quiz.deadline += seconds * 1000;
          }
          quiz.finalDeadline = finalDeadlineOf(quiz);
        }
      }
      tx.update(examFor(quiz), { sittings: exam.sittings.map((s: any) => s.id === ref.id
        ? sittingRow(s, quiz, !quiz.round && action === 'open' ? quiz.openedAt : undefined) : s) });
      if (quiz.state === 'prepared') tx.set(ref, quiz); // Do not notify students in other sittings about draft-only changes.
      else mirrorControl(tx, ref, quiz);
      return quiz;
    });
    if (next.state === 'closing') await finish(ref, next);
    if (action === 'open' && next.round === 0) {
      // 提早開放的排定場次也要補名冊；失敗時旗標還在，由排程重試。
      if (next.followUp) await followUp(ref, next).catch(() => logger.warn('Scheduled quiz follow-up deferred'));
      else await preparePractice(ref, next, c);
    }
    return { ok: true, round: next.round, ctl: next.ctl };
  }

  const quizControl = onCall('quizControl', options, async (req) => {
    const { ref, courseId } = identifiers(req.data);
    const { p, c } = await authenticate(req, courseId, true);
    await control(p, c, courseId, ref, req.data);
    return { ok: true };
  });

  /**
   * 試務中心：勾選多場、多位學生後一起開補考。依場次各開一輪，逐場執行；
   * 某一場失敗不影響其他場，回傳每一場的結果讓教師知道哪一場沒開成。
   */
  const examCenterMakeup = onCall('examCenterMakeup', options, async (req) => {
    const courseId = req.data?.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) reject('課程代碼格式錯誤', 'invalid-argument');
    const { p, c } = await authenticate(req, courseId, true);
    const groups = req.data.groups;
    if (!Array.isArray(groups) || !groups.length || groups.length > 30) reject('請選擇 1–30 場', 'invalid-argument');
    const windowSeconds = boundedInt(req.data.windowSeconds ?? MAKEUP_WINDOW_DEFAULT, MAKEUP_WINDOW_MIN, MAKEUP_WINDOW_MAX);
    const seen = new Set<string>();
    for (const g of groups) {
      if (!g || typeof g.sittingId !== 'string' || !quizSittingId.test(g.sittingId) || seen.has(g.sittingId))
        reject('場次代碼格式錯誤', 'invalid-argument');
      seen.add(g.sittingId);
    }
    const results: { sittingId: string; ok: boolean; round?: number; error?: string }[] = [];
    for (const g of groups) {
      const ref = refFor(courseId, g.sittingId);
      try {
        const quiz = readQuiz((await ref.get()).data());
        const done = await control(p, c, courseId, ref, {
          action: 'makeup', ctl: quiz.ctl, round: quiz.round, studentIds: g.studentIds, windowSeconds,
        });
        results.push({ sittingId: g.sittingId, ok: true, round: done.round });
      } catch (error) {
        results.push({ sittingId: g.sittingId, ok: false, error: error instanceof HttpsError ? error.message : '開場失敗，請重試' });
      }
    }
    return { results };
  });

  return {
    quizGet, quizImage, quizRecentMood, quizStart, quizSave, quizMood, quizLeave, quizTeacherGet, quizControl, quizExpireDue,
    examCenterMakeup,
  };
}

/** 一場（含補考）最多讀回的切出事件數；54 人 × 每人上限 120 次離開 × 2 筆仍有餘裕的下限。 */
const LEAVE_EVENT_LIMIT = 6000;

export function assertQuizClassSeparation(classIds: string[]) {
  if (classIds.some(isTestClass) && classIds.some((id) => !isTestClass(id)))
    reject('測試班與正式班必須分開出題');
}
