// 錯題處方籤 第一段（#85）：後端 callable。規格 docs/prescription/PRESCRIPTION_P1_SPEC_2026-12-20.md v3。
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { onCall, studentBurstOptions } from './callable';
import { featureAccess, requireFeature } from './features';
import { joinScene, splitScene } from '../../shared/scene';
import { readBankQuestions } from './bankReader';
import { safeCode } from '../../shared/model';
import { quizSittingId, resultVisible, type QuizControl } from '../../shared/platformQuiz';
import { PRESENCE_STUDENT_MESSAGES, presenceStudentBlock } from '../../shared/quizPresence';
import type { ZExamView } from '../../shared/zuvio';
import { importUnitTitle } from '../../shared/examImport';
import type { ClassSummary } from '../../shared/examCenter';
import {
  RX_CAUSE_MAX, RX_CAUSE_MIN, RX_HANDOUT_MAX, RX_SUBMISSIONS_MAX, cpLength, fitPlan, planHasOptionCode, planPrescription,
  traceKey, validOptions, type RxItem, type RxOptions, type RxPlan, type RxReference,
} from '../../shared/prescription';

type Paper = ZExamView & { explanations: Record<string, string> };
type Session = {
  studentId: string; uid: string; classId: string; round: number;
  state: 'active' | 'submitted' | 'expired'; moodRequired?: boolean;
  order: { id: string; options: string[] }[]; answers: Record<string, string>; submittedAt?: number;
};
type CallAccess = (req: any, courseId: string, teacher?: boolean) => Promise<any>;

export type RxStatus = 'opened' | 'copied' | 'submitted';
export interface RxDoc {
  sittingId: string; examId: string; round: number; studentId: string; uid: string; classId: string;
  title: string; label: string; openedAt: number; itemCount: number; wrongCount: number;
  plan: RxPlan; codeFlag: boolean; status: RxStatus;
  copiedAt?: number; options?: RxOptions;
  handout?: string; cause?: string; submissions?: number[]; lastRequestId?: string;
  /** 最近繳交的請求代碼（與講義同交易寫入，用來辨識重送）。 */
  submitIds?: string[];
  /** 累計繳交次數（submissions 只留最近 50 筆）。 */
  submitCount?: number;
}

/** 重送辨識的保存數：只認得最近這麼多次繳交的請求代碼。 */
export const RX_RECEIPTS = 50;
/** 教師批次回應上限；超過回 RX_BATCH_TOO_LARGE，由前端拆批。 */
export const RX_BATCH_BYTES = 8 * 1024 * 1024;
export const RX_LIST_LIMIT = 20;
const submitCountOf = (d: RxDoc) => d.submitCount ?? (d.submissions || []).length;

function reject(message: string, code: 'failed-precondition' | 'invalid-argument' | 'permission-denied' | 'not-found' | 'unavailable' = 'failed-precondition'): never {
  throw new HttpsError(code, message);
}
const studentKey = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 40 && !/[\/\\.\x00-\x1f]/.test(v) && !['__proto__', 'constructor', 'prototype'].includes(v);

/** 學生端回應：去掉分組鍵、missing、版本與 uid。 */
export function studentView(d: RxDoc) {
  const strip = (it: RxItem) => ({ questionId: it.questionId, unitId: it.unitId, pos: it.pos, unitTitle: it.unitTitle, text: it.text,
    selected: it.selected, answer: it.answer, explanation: it.explanation, chain: it.chain, memory: it.memory });
  return {
    sittingId: d.sittingId, title: d.title, label: d.label, openedAt: d.openedAt, itemCount: d.itemCount, wrongCount: d.wrongCount,
    status: d.status, copiedAt: d.copiedAt || 0, options: d.options || null, handout: d.handout || '', cause: d.cause || '',
    submissions: d.submissions || [], submitCount: submitCountOf(d),
    plan: {
      type: d.plan.type, tooLong: d.plan.tooLong, units: d.plan.units,
      focus: d.plan.focus.map((g) => ({ name: g.name, unitId: g.unitId, items: g.items.map(strip) })),
      list: d.plan.list.map((x) => ({ sameConcept: x.sameConcept, item: strip(x.item) })),
      reference: d.plan.reference.map((r) => ({ unitId: r.unitId, pos: r.pos, text: r.text, answer: r.answer, explanation: r.explanation })),
    },
  };
}

/** 依考卷與作答建出錯題與答對題（題序依 session.order）。 */
export function collectItems(paper: Paper, session: Session) {
  const items = new Map(paper.items.map((it) => [it.questionId, it]));
  const wrong: Omit<RxItem, 'chain' | 'memory' | 'key' | 'missing' | 'unitTitle'>[] = [];
  const correct: Omit<RxReference, never>[] = [];
  (session.order || []).forEach((o, pos) => {
    const it = items.get(o.id);
    if (!it) return;
    // 處方籤與 AI 提示詞只帶文字；有附圖的情境註明圖在哪裡。
    const { passage, stem } = splitScene(it.text);
    const question = it.scene?.image ? joinScene(passage + '\n（附圖請看小考成績頁）', stem) : it.text;
    const chosen = session.answers?.[o.id] || '';
    const text = (id: string) => it.options.find((x) => x.id === id)?.text || '';
    const explanation = paper.explanations?.[o.id] || '';
    if (chosen && chosen === it.answer) {
      correct.push({ questionId: o.id, unitId: it.unitId, pos, text: question, answer: text(it.answer), explanation });
    } else {
      wrong.push({ questionId: o.id, unitId: it.unitId, version: it.version, pos, text: question, selected: chosen ? text(chosen) : '', answer: text(it.answer), explanation });
    }
  });
  return { wrong, correct, versions: new Map(paper.items.map((it) => [it.questionId, it.version])) };
}

export function createPrescriptionHandlers(db: Firestore, access: CallAccess, options: any, cfg: { batchBytes?: number } = {}) {
  const batchBytes = cfg.batchBytes ?? RX_BATCH_BYTES;
  const guarded = featureAccess(access, 'prescription');
  const authenticate = async (req: any, courseId: string, teacher = false) => {
    const r = await guarded(req, courseId, teacher);
    requireFeature(r.c, 'zuvioExams');
    if (teacher && !r.p.teacher) reject('需要教師權限', 'permission-denied');
    if (!teacher && r.p.teacher) reject('此功能限學生使用', 'permission-denied');
    return r as { p: any; c: any };
  };
  const quizRef = (courseId: string, sittingId: string) => db.doc(`courses/${courseId}/platformQuizzes/${sittingId}`);
  const rxRef = (courseId: string, sittingId: string, studentId: string) => db.doc(`courses/${courseId}/prescriptions/${sittingId}_${studentId}`);
  const moodRef = (courseId: string, quiz: QuizControl, sittingId: string, uid: string) =>
    db.doc(`courses/${courseId}/zuvioExams/${quiz.examId}/moods/${sittingId}/responses/${uid}`);
  const ids = (data: any) => {
    const courseId = data?.courseId, sittingId = data?.sittingId;
    if (typeof courseId !== 'string' || !safeCode(courseId) || typeof sittingId !== 'string' || !quizSittingId.test(sittingId))
      reject('課程或小考代碼格式錯誤', 'invalid-argument');
    return { courseId: courseId as string, sittingId: sittingId as string };
  };
  const unitInfo = (c: any) => {
    const units: { id: string; title: string }[] = c.published?.units || [];
    return { order: new Map(units.map((u, i) => [u.id, i])), title: new Map(units.map((u) => [u.id, u.title || u.id])) };
  };

  /** 是否看得到本場結果（與 quizGet 同一判斷，含考完簽到／不在場規則）。 */
  async function visibility(courseId: string, c: any, quiz: QuizControl, sittingId: string, session: Session, uid: string) {
    const moodEnabled = c.features?.zuvioMood === true;
    const moodRecorded = moodEnabled && session.moodRequired ? (await moodRef(courseId, quiz, sittingId, uid).get()).exists : false;
    return resultVisible(quiz, session, {
      moodEnabled, moodRecorded, attendanceEnabled: c.features?.attendance === true, studentId: session.studentId, now: Date.now(),
    });
  }

  /** 已開立的處方若後來變成待確認或被教師標〔不在場〕，一樣不可回傳分數、錯題數或詳解（即使點名功能關閉，不在場仍阻擋）。 */
  async function assertPresenceAllowed(courseId: string, c: any, d: RxDoc) {
    if (d.round !== 0) return;
    const quiz = (await quizRef(courseId, d.sittingId).get()).data() as QuizControl | undefined;
    const block = presenceStudentBlock(quiz?.presence, d.round, d.studentId, {
      attendanceEnabled: c.features?.attendance === true,
      now: Date.now(),
    });
    if (block) reject(PRESENCE_STUDENT_MESSAGES[block]);
  }

  async function buildDoc(courseId: string, c: any, sittingId: string, quiz: QuizControl, session: Session, paper: Paper): Promise<RxDoc | null> {
    const { wrong, correct } = collectItems(paper, session);
    if (!wrong.length) return null;
    const need = new Map<string, Set<string>>();
    for (const w of wrong) {
      const k = w.unitId + '|' + w.version;
      if (!need.has(k)) need.set(k, new Set());
      need.get(k)!.add(w.questionId);
    }
    const extra = new Map<string, { chain: string; trace: string; memory: string }>();
    for (const [k, qids] of need) {
      const [unitId, version] = k.split('|');
      const read = await readBankQuestions(db, courseId, unitId, version).catch((e) => {
        logger.error('prescription bank read failed', { courseId, unitId, version, error: String(e) });
        return reject('暫時無法讀取題庫，請稍後再試', 'unavailable');
      });
      if (read.status !== 'ok') {
        logger.warn('prescription bank unavailable', { courseId, unitId, version, status: read.status });
        continue;
      }
      const byId = new Map(read.questions.map((q) => [q.id, q]));
      for (const qid of qids) {
        const q = byId.get(qid);
        if (!q) { logger.warn('prescription question missing', { courseId, unitId, version, questionId: qid }); continue; }
        extra.set(qid, { chain: q.socratic?.chain || '', trace: q.socratic?.trace || '', memory: q.socratic?.memory || '' });
      }
    }
    const { order, title } = unitInfo(c);
    const items: RxItem[] = wrong.map((w) => {
      const x = extra.get(w.questionId) || { chain: '', trace: '', memory: '' };
      const t = traceKey(x.trace);
      return { ...w, unitTitle: title.get(w.unitId) || importUnitTitle(w.unitId), chain: x.chain, memory: x.memory, key: t.key, missing: t.missing };
    });
    const base = planPrescription(items, correct, order)!;
    const plan = fitPlan(quiz.title, base, items, order);
    return {
      sittingId, examId: quiz.examId, round: session.round, studentId: session.studentId, uid: session.uid, classId: session.classId,
      title: quiz.title, label: quiz.label || '', openedAt: Date.now(), itemCount: quiz.itemCount, wrongCount: wrong.length,
      plan, codeFlag: planHasOptionCode(plan), status: 'opened',
    };
  }

  /** 已建立的處方：本人才可讀寫（轉班後仍可，規格 1.2）。 */
  async function ownDoc(p: any, courseId: string, sittingId: string) {
    if (!studentKey(p.studentId)) reject('帳號資料不完整', 'permission-denied');
    const ref = rxRef(courseId, sittingId, p.studentId);
    const snap = await ref.get();
    const d = snap.data() as RxDoc | undefined;
    if (!d) return { ref, d: undefined };
    if (d.uid !== p.uid) reject('這不是你的處方籤', 'permission-denied');
    return { ref, d };
  }

  const prescriptionOpen = onCall('prescriptionOpen', { ...options, ...studentBurstOptions }, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    const { p, c } = await authenticate(req, courseId);
    const own = await ownDoc(p, courseId, sittingId);
    if (own.d) {
      await assertPresenceAllowed(courseId, c, own.d);
      return { prescription: studentView(own.d) };
    }
    const ref = quizRef(courseId, sittingId);
    const quiz = (await ref.get()).data() as QuizControl | undefined;
    if (!quiz) reject('找不到小考', 'not-found');
    if (p.classId !== quiz.classId) reject('此小考不屬於你目前的班級', 'permission-denied');
    const session = (await ref.collection('sessions').doc(p.studentId).get()).data() as Session | undefined;
    if (!session || session.uid !== p.uid || session.studentId !== p.studentId || session.classId !== quiz.classId) reject('你沒有這場小考的作答紀錄', 'permission-denied');
    const vis = await visibility(courseId, c, quiz, sittingId, session, p.uid);
    if (!vis.visible) reject(vis.presenceBlock ? PRESENCE_STUDENT_MESSAGES[vis.presenceBlock] : '老師結算後才會開立錯題處方籤');
    const paper = (await ref.collection('private').doc('paper').get()).data() as Paper | undefined;
    if (!paper) reject('考卷資料不完整，請告訴老師');
    const doc = await buildDoc(courseId, c, sittingId, quiz, session, paper);
    if (!doc) return { allCorrect: true };
    const saved = await db.runTransaction(async (tx) => {
      const cur = await tx.get(own.ref);
      if (cur.exists) return cur.data() as RxDoc;
      tx.create(own.ref, doc);
      return doc;
    });
    if (saved.uid !== p.uid) reject('這不是你的處方籤', 'permission-denied');
    return { prescription: studentView(saved) };
  });

  type Cursor = { at: number; id: string };
  const cursorOf = (v: any): Cursor | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'object' || !Number.isSafeInteger(v.at) || v.at < 0 || typeof v.id !== 'string' || v.id.length > 200 || /[\/]/.test(v.id))
      reject('分頁游標格式錯誤', 'invalid-argument');
    return { at: v.at, id: v.id };
  };
  const limitOf = (v: any) => (v === undefined ? 10 : Number.isSafeInteger(v) && v >= 1 && v <= RX_LIST_LIMIT ? v as number : reject(`每頁筆數需為 1～${RX_LIST_LIMIT}`, 'invalid-argument'));

  async function openedPage(courseId: string, c: any, p: any, cursor: Cursor | undefined, limit: number) {
    let q = db.collection(`courses/${courseId}/prescriptions`).where('uid', '==', p.uid)
      .orderBy('openedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
    if (cursor) q = q.startAfter(cursor.at, cursor.id);
    const snap = await q.limit(limit).get();
    const rawDocs = snap.docs.map((doc) => doc.data() as RxDoc);
    let visibleDocs = rawDocs;
    if (rawDocs.length) {
      const round0 = rawDocs.filter((d) => d.round === 0);
      if (round0.length) {
        const attendanceEnabled = c.features?.attendance === true;
        const qSnaps = await db.getAll(...round0.map((d) => quizRef(courseId, d.sittingId)));
        const blocked = new Set<string>();
        const now = Date.now();
        qSnaps.forEach((s, i) => {
          const quiz = s.data() as QuizControl | undefined;
          const d = round0[i];
          if (presenceStudentBlock(quiz?.presence, d.round, d.studentId, { attendanceEnabled, now })) {
            blocked.add(d.sittingId);
          }
        });
        visibleDocs = rawDocs.filter((d) => !(d.round === 0 && blocked.has(d.sittingId)));
      }
    }
    const items = visibleDocs.map((d) => ({
      sittingId: d.sittingId, title: d.title, label: d.label, openedAt: d.openedAt, wrongCount: d.wrongCount, status: d.status, submittedAt: d.submissions?.at(-1) || 0,
    }));
    const last = snap.docs.at(-1);
    return { items, next: snap.docs.length === limit && last ? { at: (last.data() as RxDoc).openedAt, id: last.id } : null };
  }

  /** 本人在該場答錯幾題：先看試務中心摘要，缺漏或不合理時用凍結卷重算。 */
  async function wrongOf(courseId: string, quizDoc: any, session: Session, summary: ClassSummary | undefined, studentId: string) {
    const quiz = quizDoc.data() as QuizControl;
    const cell = summary?.cells?.[studentId]?.[quizDoc.id], meta = summary?.sittings?.[quizDoc.id];
    if (cell && meta && meta.max > 0 && quiz.itemCount > 0 && (cell.m || 0) === (session.round || 0)) {
      const per = meta.max / quiz.itemCount, right = cell.s / per;
      if (Number.isInteger(right) && right >= 0 && right <= quiz.itemCount) return quiz.itemCount - right;
    }
    const paper = (await quizDoc.ref.collection('private').doc('paper').get()).data() as Paper | undefined;
    if (!paper) return null;
    return collectItems(paper, session).wrong.length;
  }

  async function candidatePage(courseId: string, c: any, p: any, cursor: Cursor | undefined, limit: number) {
    let q = db.collection(`courses/${courseId}/platformQuizzes`).where('classId', '==', p.classId).where('releasedAt', '>', 0)
      .orderBy('releasedAt', 'desc').orderBy(FieldPath.documentId(), 'desc');
    if (cursor) q = q.startAfter(cursor.at, cursor.id);
    const snap = await q.limit(limit).get();
    const docs = snap.docs.filter((d) => (d.data() as QuizControl).releasedRound >= 0);
    const [sessions, existing] = docs.length ? await Promise.all([
      db.getAll(...docs.map((d) => d.ref.collection('sessions').doc(p.studentId))),
      db.getAll(...docs.map((d) => rxRef(courseId, d.id, p.studentId))),
    ]) : [[], []];
    const summary = docs.length ? (await db.doc(`courses/${courseId}/examCenter/summary_${p.classId}`).get()).data() as ClassSummary | undefined : undefined;
    const items: { sittingId: string; title: string; label: string; releasedAt: number }[] = [];
    for (let i = 0; i < docs.length; i++) {
      if (existing[i].exists) continue;
      const quiz = docs[i].data() as QuizControl, session = sessions[i].data() as Session | undefined;
      if (!session || session.uid !== p.uid || session.studentId !== p.studentId || session.classId !== quiz.classId) continue;
      if (!(await visibility(courseId, c, quiz, docs[i].id, session, p.uid)).visible) continue;
      const wrong = await wrongOf(courseId, docs[i], session, summary, p.studentId);
      if (!wrong) continue; // 全對或資料不足都不列
      items.push({ sittingId: docs[i].id, title: quiz.title, label: quiz.label || '', releasedAt: quiz.releasedAtByRound?.[session.round] || quiz.releasedAt || 0 });
    }
    const last = snap.docs.at(-1);
    return { items, next: snap.docs.length === limit && last ? { at: (last.data() as QuizControl).releasedAt, id: last.id } : null };
  }

  const prescriptionList = onCall('prescriptionList', { ...options, ...studentBurstOptions }, async (req) => {
    const courseId = req.data?.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) reject('課程代碼格式錯誤', 'invalid-argument');
    const kind = req.data?.kind;
    if (kind !== undefined && kind !== 'opened' && kind !== 'candidates') reject('清單種類錯誤', 'invalid-argument');
    const cursor = cursorOf(req.data?.cursor), limit = limitOf(req.data?.limit);
    if (cursor && !kind) reject('分頁時需指定清單種類', 'invalid-argument');
    const { p, c } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('帳號資料不完整', 'permission-denied');
    const out: { opened?: unknown[]; candidates?: unknown[]; next: { opened?: Cursor | null; candidates?: Cursor | null } } = { next: {} };
    if (kind !== 'candidates') { const r = await openedPage(courseId, c, p, cursor, limit); out.opened = r.items; out.next.opened = r.next; }
    if (kind !== 'opened') { const r = await candidatePage(courseId, c, p, cursor, limit); out.candidates = r.items; out.next.candidates = r.next; }
    return out;
  });

  const prescriptionGet = onCall('prescriptionGet', { ...options, ...studentBurstOptions }, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    if (req.data?.studentId !== undefined) {
      const { c } = await authenticate(req, courseId, true);
      const studentId = req.data.studentId;
      if (!studentKey(studentId)) reject('學號格式錯誤', 'invalid-argument');
      const quiz = (await quizRef(courseId, sittingId).get()).data() as QuizControl | undefined;
      if (!quiz) reject('找不到小考', 'not-found');
      if (!(c.classIds || []).includes(quiz.classId)) reject('未獲授權檢視此班', 'permission-denied');
      const d = (await rxRef(courseId, sittingId, studentId).get()).data() as RxDoc | undefined;
      if (!d) reject('這位學生還沒有開啟處方籤', 'not-found');
      if (d.classId !== quiz.classId || d.sittingId !== sittingId || d.studentId !== studentId) reject('處方與場次不符', 'permission-denied');
      return { prescription: teacherView(d) };
    }
    const { p, c } = await authenticate(req, courseId);
    const { d } = await ownDoc(p, courseId, sittingId);
    if (!d) reject('尚未開立處方籤', 'not-found');
    await assertPresenceAllowed(courseId, c, d);
    return { prescription: studentView(d) };
  });

  const prescriptionCopied = onCall('prescriptionCopied', { ...options, ...studentBurstOptions }, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    const { p, c } = await authenticate(req, courseId);
    if (!studentKey(p.studentId)) reject('帳號資料不完整', 'permission-denied');
    const ref = rxRef(courseId, sittingId, p.studentId);
    return db.runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data() as RxDoc | undefined;
      if (!d) reject('尚未開立處方籤', 'not-found');
      if (d.uid !== p.uid) reject('這不是你的處方籤', 'permission-denied');
      if (d.round === 0) {
        const quiz = (await tx.get(quizRef(courseId, sittingId))).data() as QuizControl | undefined;
        const block = presenceStudentBlock(quiz?.presence, d.round, d.studentId, {
          attendanceEnabled: c.features?.attendance === true,
          now: Date.now(),
        });
        if (block) reject(PRESENCE_STUDENT_MESSAGES[block]);
      }
      const opts = validOptions(req.data?.options, d.plan.type);
      if (!opts) reject('選項格式錯誤', 'invalid-argument');
      if (d.plan.tooLong) reject('這份處方內容太長，請告訴老師');
      const now = Date.now();
      tx.update(ref, { copiedAt: now, options: opts, ...(d.status === 'opened' ? { status: 'copied' } : {}) });
      return { copiedAt: now };
    });
  });

  const prescriptionSubmit = onCall('prescriptionSubmit', { ...options, ...studentBurstOptions }, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    const { p, c } = await authenticate(req, courseId);
    const handout = typeof req.data?.handout === 'string' ? req.data.handout.replace(/\r\n?/g, '\n').trim() : '';
    const cause = typeof req.data?.cause === 'string' ? req.data.cause.replace(/\r\n?/g, '\n').trim() : '';
    const requestId = req.data?.requestId;
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) reject('請求代碼格式錯誤', 'invalid-argument');
    const hl = cpLength(handout), cl = cpLength(cause);
    if (hl < 1 || hl > RX_HANDOUT_MAX) reject(`講義需為 1～${RX_HANDOUT_MAX} 字`, 'invalid-argument');
    if (cl < RX_CAUSE_MIN || cl > RX_CAUSE_MAX) reject(`「我搞懂的關鍵因果」需為 ${RX_CAUSE_MIN}～${RX_CAUSE_MAX} 字`, 'invalid-argument');
    if (!studentKey(p.studentId)) reject('帳號資料不完整', 'permission-denied');
    const ref = rxRef(courseId, sittingId, p.studentId);
    return db.runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data() as RxDoc | undefined;
      if (!d) reject('尚未開立處方籤', 'not-found');
      if (d.uid !== p.uid) reject('這不是你的處方籤', 'permission-denied');
      if (d.round === 0) {
        const quiz = (await tx.get(quizRef(courseId, sittingId))).data() as QuizControl | undefined;
        const block = presenceStudentBlock(quiz?.presence, d.round, d.studentId, {
          attendanceEnabled: c.features?.attendance === true,
          now: Date.now(),
        });
        if (block) reject(PRESENCE_STUDENT_MESSAGES[block]);
      }
      // 重送（含 A→B→A 的延遲 A）：不改內容，回目前版本讓前端改顯示最新講義。
      if (d.lastRequestId === requestId || (d.submitIds || []).includes(requestId))
        return { duplicate: true, submissions: d.submissions || [], submitCount: submitCountOf(d), handout: d.handout || '', cause: d.cause || '' };
      const now = Date.now();
      const submissions = [...(d.submissions || []), now].slice(-RX_SUBMISSIONS_MAX);
      const submitIds = [...(d.submitIds || []), requestId].slice(-RX_RECEIPTS);
      const submitCount = submitCountOf(d) + 1;
      tx.update(ref, { handout, cause, submissions, submitIds, submitCount, status: 'submitted', lastRequestId: requestId });
      return { duplicate: false, submissions, submitCount, handout, cause };
    });
  });

  // ---------------- 教師 ----------------

  function teacherView(d: RxDoc) {
    return { ...studentView(d), studentId: d.studentId, classId: d.classId, round: d.round, codeFlag: !!d.codeFlag };
  }

  const prescriptionTeacherList = onCall('prescriptionTeacherList', options, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    const { c } = await authenticate(req, courseId, true);
    const ref = quizRef(courseId, sittingId);
    const quiz = (await ref.get()).data() as QuizControl | undefined;
    if (!quiz) reject('找不到小考', 'not-found');
    if (!(c.classIds || []).includes(quiz.classId)) reject('未獲授權檢視此班', 'permission-denied');
    const [monitorSnap, paperSnap, sessionSnap, rxSnap] = await Promise.all([
      ref.collection('monitor').doc('summary').get(), ref.collection('private').doc('paper').get(),
      ref.collection('sessions').get(), db.collection(`courses/${courseId}/prescriptions`).where('sittingId', '==', sittingId).get(),
    ]);
    const roster = (monitorSnap.data()?.students || {}) as Record<string, { name?: string }>;
    const paper = paperSnap.data() as Paper | undefined;
    const sessions = new Map(sessionSnap.docs.map((d) => [d.id, d.data() as Session]));
    const rx = new Map<string, RxDoc>();
    for (const snap of rxSnap.docs) {
      const d = snap.data() as RxDoc;
      if (d.classId === quiz.classId && snap.id === sittingId + '_' + d.studentId) rx.set(d.studentId, d);
    }
    if (!paper || paper.items.length !== quiz.itemCount) reject('考卷資料不完整，無法統計錯題');
    const answer = new Map(paper.items.map((it) => [it.questionId, it.answer]));
    const rows = rosterRows(roster, sessions, rx, quiz, answer);
    const orphanSessions = [...sessions.keys()].filter((id) => !(id in roster)).sort();
    return { title: quiz.title, label: quiz.label || '', classId: quiz.classId, itemCount: quiz.itemCount, rows, stats: rxStats(rows), orphanSessions };
  });

  const prescriptionTeacherBatchGet = onCall('prescriptionTeacherBatchGet', options, async (req) => {
    const { courseId, sittingId } = ids(req.data);
    const { c } = await authenticate(req, courseId, true);
    const list = req.data?.studentIds;
    if (!Array.isArray(list) || list.length < 1 || list.length > 20 || new Set(list).size !== list.length || !list.every(studentKey))
      reject('學號清單需為 1～20 個不重複的學號', 'invalid-argument');
    const quiz = (await quizRef(courseId, sittingId).get()).data() as QuizControl | undefined;
    if (!quiz) reject('找不到小考', 'not-found');
    if (!(c.classIds || []).includes(quiz.classId)) reject('未獲授權檢視此班', 'permission-denied');
    const snaps = await db.getAll(...(list as string[]).map((s) => rxRef(courseId, sittingId, s)));
    const found: ReturnType<typeof teacherView>[] = [], missing: string[] = [];
    snaps.forEach((s, i) => {
      const d = s.data() as RxDoc | undefined;
      if (d && d.studentId === list[i] && d.status === 'submitted' && d.sittingId === sittingId && d.classId === quiz.classId) found.push(teacherView(d));
      else missing.push(list[i]);
    });
    const body = { prescriptions: found, missing };
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') > batchBytes)
      throw new HttpsError('resource-exhausted', 'RX_BATCH_TOO_LARGE：這一批資料太大，請減少人數');
    return body;
  });

  return { prescriptionOpen, prescriptionList, prescriptionGet, prescriptionCopied, prescriptionSubmit, prescriptionTeacherList, prescriptionTeacherBatchGet };
}

export type RxRowStatus = 'absent' | 'makeup' | 'unreleased' | 'allCorrect' | 'notOpened' | 'opened' | 'copied' | 'submitted';
export interface RxRow {
  studentId: string; name: string; status: RxRowStatus; wrongCount: number | null; focusUnits: string[];
  submittedAt: number; submitCount: number; tooLong: boolean; codeFlag: boolean;
}

/** 教師處方表：以開場名冊為準（規格 5.2）。 */
export function rosterRows(
  roster: Record<string, { name?: string }>, sessions: Map<string, Session>, rx: Map<string, RxDoc>,
  quiz: Pick<QuizControl, 'releasedRound' | 'makeupIds' | 'round'>, answer: Map<string, string>,
): RxRow[] {
  // 分母以開場名冊為準；名冊外的作答另由 orphanSessions 回報。
  const ids = Object.keys(roster).sort();
  return ids.map((studentId) => {
    const s = sessions.get(studentId), d = rx.get(studentId);
    const base = { studentId, name: roster[studentId]?.name || '', focusUnits: [] as string[], submittedAt: 0, submitCount: 0, tooLong: false, codeFlag: false };
    if (d) {
      return {
        ...base, status: d.status, wrongCount: d.wrongCount, focusUnits: [...new Set(d.plan.focus.map((g) => g.items[0]?.unitTitle || g.unitId))],
        submittedAt: d.submissions?.at(-1) || 0, submitCount: submitCountOf(d), tooLong: d.plan.tooLong, codeFlag: !!d.codeFlag,
      };
    }
    if (!s) {
      const makeup = quiz.round > quiz.releasedRound && (quiz.makeupIds || []).includes(studentId);
      return { ...base, status: makeup ? 'makeup' : 'absent', wrongCount: null };
    }
    if (s.state === 'active' || s.round > quiz.releasedRound) return { ...base, status: s.round > 0 ? 'makeup' : 'unreleased', wrongCount: null };
    let wrong = 0;
    for (const [qid, a] of answer) if ((s.answers?.[qid] || '') !== a) wrong++;
    return { ...base, status: wrong ? 'notOpened' : 'allCorrect', wrongCount: wrong };
  });
}

export function rxStats(rows: RxRow[]) {
  const due = rows.filter((r) => ['notOpened', 'opened', 'copied', 'submitted'].includes(r.status)).length;
  const submitted = rows.filter((r) => r.status === 'submitted').length;
  const opened = rows.filter((r) => ['opened', 'copied', 'submitted'].includes(r.status)).length;
  return { roster: rows.length, due, opened, submitted, rate: due ? submitted / due : null };
}
