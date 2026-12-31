/**
 * Zuvio 出題與成績回收（規格 docs/zuvio-exam/ZUVIO_EXAM_SPEC_1.16.0.md 第 9 節；9.10 考卷＋場次、9.11 出題介面）。
 * 全部教師限定；Firestore 規則維持預設全拒，只經這裡存取。
 */
import { Firestore, Timestamp } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { onCall, measure } from './callable';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { featureAccess } from './features';
import { liveSignalRef, writeSignalInTx } from './liveSignals';
import { isTestClass } from '../../shared/answerIntegrity';
import { createPlatformQuizHandlers, preparedQuiz, assertQuizClassSeparation } from './platformQuiz';
import { createQuizPresenceHandlers, type RecomputePresenceOptions } from './quizPresence';
import { createExamCenterHandlers } from './examCenter';
import { platformScoreDistribution, quizSignalKey, type QuizControl } from '../../shared/platformQuiz';
import { reservedQuestionIds } from './assessments';
import { readBankQuestions, readSceneImage, sceneImageRef } from './bankReader';
import { Question, Unit, chapterActivityKey, chapterName, forClass, isReviewUnit, unitVisibility, safeId, safeCode } from '../../shared/model';
import {
  ZExamView, ZItem, ZParsed, ZBlock, ZResult, ZCounts, ZRosterInfo, LIMITS, CSV_FORMAT,
  eligibility, examCsv, matchExam, buildResults, examReport, compareSittings,
} from '../../shared/zuvio';
import {
  importUnitId, importUnitTitle, isImportUnit, toBankQuestions, validateImportQuestions, validateSceneImages, type ImportQuestion, type SceneUpload,
} from '../../shared/examImport';
import type { Scene } from '../../shared/scene';
import {
  MOOD_BY_CODE, MOOD_CODES, MOOD_QUESTION, MOOD_STUDENT_STATES, MOOD_SUBNOTE,
  analyzeExam, buildCareList, calcScorePercentage, classifyPreExamPractice,
  itemAnalysisCsv, researchCsv, summarizeMoodResults, summarizePreExamReport,
  type ItemPreExamStatus, type MoodCode, type PreExamStatus,
} from '../../shared/zuvioExt';

function fail(m: string): never { throw new HttpsError('failed-precondition', m); }
function bad(m: string): never { throw new HttpsError('invalid-argument', m); }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FORMULA = /^[=+\-@\t\r]/;
const BAD_KEY = /^(__proto__|constructor|prototype)$|[/.]/;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PREVIEW_MS = 15 * 60 * 1000;
const USAGE_CAP = 6000;

function obj(x: any, keys: string[], what: string) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) bad(`${what}格式錯誤`);
  for (const k of Object.keys(x)) if (!keys.includes(k)) bad(`${what}含有不允許的欄位：${k}`);
  return x;
}
const str = (v: any, max: number, what: string) => {
  if (typeof v !== 'string' || v.length > max) bad(`${what}格式錯誤`);
  return v as string;
};
const qid = (v: any) => { const s = str(v, 100, '題目ID'); if (!safeId(s)) bad('題目ID格式錯誤'); return s; };
const sid = (v: any) => { const s = str(v, 40, '學號').trim(); if (!s || BAD_KEY.test(s)) bad('學號格式錯誤'); return s; };

interface Bank { questions: Map<string, Question>; answers: Map<string, string> }

export function createZuvioHandlers(
  db: Firestore,
  access: (req: any, id: string, teacher?: boolean) => Promise<any>,
  options: any,
  deps: {
    now?: () => number;
    presenceTimeoutMs?: number;
    recomputePresence?: (db: Firestore, courseId: string, sittingId: string, opts: RecomputePresenceOptions) => Promise<any>;
  } = {},
) {
  const nowMs = () => (deps.now ? deps.now() : Date.now());
  const transaction: Firestore['runTransaction'] = (update, options) =>
    measure('transactionMs', () => db.runTransaction(update, options));
  const guarded = featureAccess(access, 'zuvioExams');
  const guardedMood = featureAccess(access, 'zuvioMood');
  const teacher = async (req: any) => {
    obj(req.data, Object.keys(req.data || {}), '請求');
    const courseId = req.data.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) bad('課程代碼格式錯誤');
    const r = await guarded(req, courseId, true);
    if (!r.p.teacher) throw new HttpsError('permission-denied', '需要教師權限');
    return { ...r, courseId: courseId as string };
  };
  const moodTeacher = async (req: any) => {
    obj(req.data, Object.keys(req.data || {}), '請求');
    const courseId = req.data.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) bad('課程代碼格式錯誤');
    const r = await guardedMood(req, courseId, true);
    if (!r.c?.features?.zuvioExams) fail('Zuvio 測驗功能尚未開放');
    if (!r.p.teacher) throw new HttpsError('permission-denied', '需要教師權限');
    return { ...r, courseId: courseId as string };
  };
  const examRef = (courseId: string, examId: string) => db.doc(`courses/${courseId}/zuvioExams/${examId}`);
  const examIdOf = (v: any) => { if (typeof v !== 'string' || !UUID.test(v)) bad('考卷識別碼格式錯誤'); return v as string; };

  async function loadBank(courseId: string, unitId: string, version: string): Promise<Bank> {
    const ref = db.doc(`banks/${courseId}_${unitId}_${version}`);
    const read = await readBankQuestions(db, courseId, unitId, version);
    if (read.status === 'missing') fail(`題庫版本不存在：${unitId}`);
    if (read.status === 'mismatch') fail(`題庫版本身分不符：${unitId}`);
    if (read.status === 'incomplete') fail(`題庫版本缺件：${unitId}`);
    const qs: Question[] = read.status === 'ok' ? read.questions : [];
    const questions = new Map(qs.map((q) => [q.id, q]));
    if (questions.size !== qs.length) fail(`題庫題目ID重複：${unitId}`);
    const grading = await ref.collection('grading').doc('answers').get();
    let answers: Map<string, string>;
    if (grading.exists) {
      answers = new Map(Object.entries(grading.data()!.answers || {}) as [string, string][]);
      for (const q of qs) if (!answers.has(q.id)) fail(`題庫正解缺題：${unitId}`);
    } else answers = new Map(qs.map((q) => [q.id, q.answer]));
    for (const q of qs) {
      const ids = q.options.map((o) => o.id);
      if (new Set(ids).size !== ids.length || !ids.includes(answers.get(q.id)!)) fail(`題庫題目選項或正解不完整：${q.id}`);
    }
    return { questions, answers };
  }
  /** 保護名單：保留題＋正式場次凍結題（有界讀取） */
  async function protectedIds(courseId: string, c: any) {
    const ids = reservedQuestionIds(c);
    const sessions = await db.collection(`courses/${courseId}/assessments`).limit(51).get();
    if (sessions.docs.length > 50) fail('正式測驗場次超過 50 筆，無法確認保護名單，請聯絡開發者');
    for (const d of sessions.docs) for (const q of d.data()?.questions || []) if (q?.id) ids.add(q.id);
    return ids;
  }
  const IMPORT_CHUNK = 20;
  /** 匯入卷專屬題庫的全部文件；建立與刪除共用同一份清單。 */
  function importBankRefs(courseId: string, items: ZItem[]) {
    const root = db.doc(`banks/${courseId}_${items[0].unitId}_${items[0].version}`);
    return {
      root, grading: root.collection('grading').doc('answers'),
      chunks: Array.from({ length: Math.ceil(items.length / IMPORT_CHUNK) }, (_, i) => root.collection('chunks').doc(String(i))),
    };
  }
  const publishedUnits = (c: any): Unit[] => (c.published?.units || []).filter((u: Unit) => !!u.bankVersion && !isReviewUnit(u) && unitVisibility(u) !== 'hidden' && !(c.assessmentSourceUnits || []).includes(u.id));
  const visibleTo = (c: any, unitId: string, classIds: string[]) => classIds.every((cl) => forClass(c.published, cl).units.some((u) => u.id === unitId));

  async function buildView(courseId: string, e: any, guard: Set<string>): Promise<{ view: ZExamView; masked: string[]; explanations: Record<string, string> }> {
    const keys = [...new Set(e.items.map((it: ZItem) => it.unitId + '|' + it.version))] as string[];
    const banks = new Map<string, Bank>();
    for (const k of keys) { const [u, v] = k.split('|'); banks.set(k, await loadBank(courseId, u, v)); }
    const masked: string[] = [];
    const explanations: Record<string, string> = {};
    const items = e.items.map((it: ZItem) => {
      const b = banks.get(it.unitId + '|' + it.version)!;
      const q = b.questions.get(it.questionId);
      if (!q) fail(`舊版題庫缺題：${it.questionId}`);
      if (guard.has(it.questionId)) masked.push(it.questionId);
      explanations[it.questionId] = q!.explanation || '';
      const scene = (q as Question & { scene?: Scene }).scene;
      return { ...it, text: q!.text, options: q!.options.map((o) => ({ id: o.id, text: o.text })), answer: b.answers.get(it.questionId)!, ...(scene ? { scene } : {}) };
    });
    const view: ZExamView = {
      title: e.title, score: e.score, items,
      ...(e.keepQuestionOrder ? { keepQuestionOrder: true } : {}), ...(e.keepOptionOrder ? { keepOptionOrder: true } : {}),
    };
    return { view, masked, explanations };
  }
  const summary = (id: string, e: any) => ({ id, title: e.title, createdAt: e.createdAt, count: e.items.length, score: e.score, archived: !!e.archived, answerMode: e.answerMode || 'zuvio', ...(e.source ? { source: e.source } : {}), sittings: e.sittings || [] });
  const maskView = (v: ZExamView, masked: string[]) => ({
    ...v,
    items: v.items.map((it) => (masked.includes(it.questionId) ? { ...it, text: '（此題已列為正式測驗保留題，不顯示）', options: it.options.map((o) => ({ ...o, text: '—' })) } : it)),
  });

  // ---------- 出題 ----------
  const zuvioPool = onCall('zuvioPool', options, async (req) => {
    const { c, courseId } = await teacher(req);
    if (!c.published) fail('課程尚未更新到學生端');
    const guard = await protectedIds(courseId, c);
    const entries: any[] = [];
    const excluded: Record<string, number> = { image: 0, reserved: 0, unsafe: 0, invalid: 0 };
    const classes: string[] = c.published.classIds || [];
    const unitClasses: Record<string, string[]> = {};
    for (const u of publishedUnits(c)) {
      unitClasses[u.id] = classes.filter((cl) => visibleTo(c, u.id, [cl]));
      const b = await loadBank(courseId, u.id, u.bankVersion);
      for (const q of b.questions.values()) {
        const why = eligibility({ ...q, answer: b.answers.get(q.id)! }, guard);
        if (why) { excluded[why]++; continue; }
        entries.push({ unitId: u.id, unitTitle: u.title, group: chapterName(u), version: u.bankVersion, question: { id: q.id, text: q.text, options: q.options.map((o) => ({ id: o.id, text: o.text })), answer: b.answers.get(q.id) } });
      }
    }
    const usage = (await db.doc(`courses/${courseId}/zuvioMeta/usage`).get()).data()?.q || {};
    return { entries, excluded, usage, classes, unitClasses };
  });

  /** 匯入題目成卷：題目存成只屬於這份考卷的題庫版本，與考卷同一筆交易寫入；讀卷、批改、報表沿用既有流程。 */
  async function createImportedExam(courseId: string, examId: string, uid: string, input: {
    title: string; score: number; classIds: string[]; questions: unknown; keepQuestionOrder: boolean; keepOptionOrder: boolean; images: unknown;
  }) {
    let parsed: ImportQuestion[] = [];
    let uploads: SceneUpload[] = [];
    try { parsed = validateImportQuestions(input.questions); uploads = validateSceneImages(input.images, parsed); } catch (e) { bad((e as Error).message); }
    const { title, score, classIds, keepQuestionOrder, keepOptionOrder } = input;
    const questions = toBankQuestions(examId, parsed, new Map(uploads.map((u) => [u.scene, { id: sha(u.data).slice(0, 20), width: u.width, height: u.height }])));
    const unitId = importUnitId(examId);
    const version = sha(JSON.stringify(questions)).slice(0, 20);
    const items: ZItem[] = questions.map((q) => ({ questionId: q.id, unitId, version, optionOrder: q.options.map((o) => o.id) }));
    const contentSha256 = sha(JSON.stringify({ title, score, items, classIds: [...new Set(classIds)].sort(), answerMode: 'platform', keepQuestionOrder, keepOptionOrder }));
    const exam = {
      title, score, answerMode: 'platform', source: 'import', keepQuestionOrder, keepOptionOrder, classIds, items,
      csvFormat: CSV_FORMAT, createdAt: Date.now(), createdBy: uid, archived: false, sittings: [] as any[], contentSha256,
      ...(uploads.length ? { sceneImages: uploads.map((u) => u.scene) } : {}),
    };
    const ref = examRef(courseId, examId);
    const bank = importBankRefs(courseId, items);
    await transaction(async (tx) => {
      const old = await tx.get(ref);
      if (old.exists) {
        const previous = old.data()!;
        if (previous.contentSha256 === contentSha256 && previous.createdBy === uid) return;
        fail('考卷識別碼已被使用');
      }
      bank.chunks.forEach((chunk, i) => tx.set(chunk, { questions: questions.slice(i * IMPORT_CHUNK, (i + 1) * IMPORT_CHUNK) }));
      for (const u of uploads) tx.set(sceneImageRef(db, courseId, items[0], u.scene), { data: u.data });
      tx.set(bank.root, {
        courseId, unitId, version, chunks: bank.chunks.map((_, i) => String(i)), count: questions.length, examId,
        questionOptions: Object.fromEntries(questions.map((q) => [q.id, q.options.map((o) => o.id)])),
        questionSources: {}, createdAt: Date.now(),
      });
      tx.set(bank.grading, { answers: Object.fromEntries(questions.map((q) => [q.id, q.answer])), count: questions.length });
      tx.create(ref, exam);
    });
    return { examId, csv: null };
  }

  const zuvioCreateExam = onCall('zuvioCreateExam', options, async (req) => {
    const { p, c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'title', 'score', 'classIds', 'items', 'answerMode', 'questions', 'keepQuestionOrder', 'keepOptionOrder', 'images'], '考卷');
    const answerMode = req.data.answerMode ?? 'zuvio';
    if (answerMode !== 'zuvio' && answerMode !== 'platform') bad('作答方式無效');
    const examId = examIdOf(req.data.examId);
    const title = str(req.data.title, 80, '考卷名稱').trim();
    if (!title || title.length > 60 || FORMULA.test(title)) bad('考卷名稱需 1–60 字，且不能以 = + - @ 開頭');
    const score = req.data.score;
    if (!Number.isInteger(score) || score < 1 || score > 100) bad('每題配分需為 1–100 的整數');
    if (!c.published) fail('課程尚未更新到學生端');
    const published: string[] = c.published.classIds || [];
    const classIds = req.data.classIds;
    if (!Array.isArray(classIds) || !classIds.length || classIds.length > 50) bad('至少選一個班級');
    for (const cl of classIds) if (typeof cl !== 'string' || !safeCode(cl) || !published.includes(cl)) bad('班級不屬於本課程的發布班級');
    if (answerMode === 'platform') assertQuizClassSeparation(classIds);
    if (req.data.questions !== undefined) {
      if (req.data.items !== undefined) bad('匯入題目不能和題庫題目混在同一份考卷');
      if (answerMode !== 'platform') bad('匯入題目的考卷只能在平台作答');
      for (const k of ['keepQuestionOrder', 'keepOptionOrder']) if (req.data[k] !== undefined && typeof req.data[k] !== 'boolean') bad('題目順序設定格式錯誤');
      return createImportedExam(courseId, examId, p.uid, {
        title, score, classIds: [...classIds], questions: req.data.questions,
        keepQuestionOrder: req.data.keepQuestionOrder === true, keepOptionOrder: req.data.keepOptionOrder === true, images: req.data.images,
      });
    }
    if (req.data.keepQuestionOrder !== undefined || req.data.keepOptionOrder !== undefined) bad('只有匯入題目的考卷可以指定題目順序');
    if (req.data.images !== undefined) bad('只有匯入題目的考卷可以加入圖片');
    const raw = req.data.items;
    if (!Array.isArray(raw) || !raw.length || raw.length > LIMITS.blocks) bad(`題數需為 1–${LIMITS.blocks}`);
    const units = new Map(publishedUnits(c).map((u) => [u.id, u]));
    const guard = await protectedIds(courseId, c);
    const banks = new Map<string, Bank>();
    const seen = new Set<string>();
    const items: ZItem[] = [];
    for (const r of raw) {
      obj(r, ['questionId', 'unitId', 'version', 'optionOrder'], '題目');
      const questionId = qid(r.questionId);
      const unitId = str(r.unitId, 50, '次單元');
      const version = str(r.version, 100, '題庫版本');
      if (seen.has(questionId)) bad('考卷內有重複題目');
      seen.add(questionId);
      const u = units.get(unitId);
      if (!u || u.bankVersion !== version) fail('題目不屬於目前發布的題庫版本，請重新整理後再出題');
      if (!visibleTo(c, unitId, classIds)) fail(`「${u.title}」不是所有選取班級都看得到`);
      if (!banks.has(unitId)) banks.set(unitId, await loadBank(courseId, unitId, version));
      const b = banks.get(unitId)!;
      const q = b.questions.get(questionId);
      if (!q) fail('題目不存在於該題庫版本');
      const why = eligibility({ ...q!, answer: b.answers.get(questionId)! }, guard);
      if (why) fail(`題目 ${questionId} 不能輸出（${why === 'reserved' ? '正式測驗保留題' : why === 'image' ? '圖片題' : '內容無法安全輸出'}）`);
      const order = r.optionOrder;
      const ids = q!.options.map((o) => o.id);
      if (!Array.isArray(order) || order.length !== ids.length || new Set(order).size !== ids.length || order.some((x: any) => !ids.includes(x))) bad('選項順序不合法');
      items.push({ questionId, unitId, version, optionOrder: [...order] });
    }
    const base = { title, score, answerMode, classIds: [...classIds], items, csvFormat: CSV_FORMAT, createdAt: Date.now(), createdBy: p.uid, archived: false, sittings: [] as any[] };
    const { view } = await buildView(courseId, base, new Set());
    const csv = answerMode === 'zuvio' ? examCsv(view) : null;
    const contentSha256 = sha(JSON.stringify({ title, score, items, classIds: [...new Set(classIds)].sort(), answerMode }));
    const exam = { ...base, contentSha256, ...(csv !== null ? { csvSha256: sha(csv) } : {}) };

    const ref = examRef(courseId, examId);
    await transaction(async (tx) => {
      const old = await tx.get(ref);
      if (old.exists) {
        const previous = old.data()!;
        const same = previous.contentSha256
          ? previous.contentSha256 === contentSha256
          : csv !== null && previous.csvSha256 === sha(csv);
        if (same && (previous.answerMode || 'zuvio') === answerMode && previous.createdBy === p.uid) return;
        fail('考卷識別碼已被使用');
      }
      tx.create(ref, exam);
    });
    return { examId, csv };
  });

  // ---------- 考卷與場次 ----------
  const zuvioListExams = onCall('zuvioListExams', options, async (req) => {
    const { courseId, c } = await teacher(req);
    const { classId, includeArchived, includeServerAt } = obj(req.data, ['courseId', 'includeArchived', 'classId', 'includeServerAt'], '請求');
    if (includeArchived !== undefined && typeof includeArchived !== 'boolean') bad('includeArchived 需為布林');
    if (includeServerAt !== undefined && typeof includeServerAt !== 'boolean') bad('includeServerAt 需為布林');
    const exams = db.collection(`courses/${courseId}/zuvioExams`);
    if (classId === undefined) {
      const snap = await exams.orderBy('createdAt', 'desc').limit(200).get();
      const rows = snap.docs.map((d) => summary(d.id, d.data())).filter((e) => includeArchived || !e.archived);
      return includeServerAt ? { exams: rows, serverAt: Date.now() } : rows;
    }
    if (typeof classId !== 'string' || !c.published?.classIds?.includes(classId)) bad('班級不在發布名單');
    const snap = await exams.where('classIds', 'array-contains', classId).orderBy('createdAt', 'desc')
      .limit(200).select('title', 'createdAt', 'answerMode', 'source', 'archived', 'sittings').get();
    const rows = snap.docs.flatMap((d) => {
      const e = d.data();
      if (e.archived && !includeArchived) return [];
      const sittings = (e.sittings || []).filter((s: any) => s.classIds.includes(classId)).map((s: any) => ({
        id: s.id, label: s.label, date: s.date, classIds: s.classIds,
        ...(s.startsAt === undefined ? {} : { startsAt: s.startsAt }),
        ...(s.platformState ? { platformState: s.platformState } : {}),
        ...(s.opensAt ? { opensAt: s.opensAt } : {}),
        ...(s.presence ? { presence: s.presence } : {}),
        ...(s.results ? { results: { matched: s.results.matched, revision: s.results.revision, average: s.results.average ?? null } } : {}),
      }));
      return [{ id: d.id, title: e.title, createdAt: e.createdAt, answerMode: e.answerMode || 'zuvio', ...(e.source ? { source: e.source } : {}), sittings }];
    });
    return includeServerAt ? { exams: rows, serverAt: Date.now() } : rows;
  });

  const zuvioGetExam = onCall('zuvioGetExam', options, async (req) => {
    const { c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId'], '請求');
    const id = examIdOf(req.data.examId);
    const snap = await examRef(courseId, id).get();
    if (!snap.exists) fail('找不到考卷');
    const e = snap.data()!;
    const { view, masked } = await buildView(courseId, e, await protectedIds(courseId, c));
    let csv: string | null = null;
    if (e.answerMode !== 'platform' && !masked.length) {
      csv = examCsv(view);
      if (sha(csv) !== e.csvSha256) fail('重建的 CSV 與建立時不同，已停止下載，請聯絡開發者');
    }
    return { summary: summary(id, e), view: maskView(view, masked), csv, classIds: e.classIds, masked: masked.length };
  });

  const zuvioExamImage = onCall('zuvioExamImage', options, async (req) => {
    const { courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'image'], '請求');
    const snap = await examRef(courseId, examIdOf(req.data.examId)).get();
    if (!snap.exists) fail('找不到考卷');
    const { view } = await buildView(courseId, snap.data()!, new Set());
    const item = view.items.find((it) => it.scene?.image && it.scene.image.id === req.data.image);
    if (!item) fail('找不到這張圖片');
    return readSceneImage(db, courseId, item!, item!.scene!.group);
  });

  const zuvioArchiveExam = onCall('zuvioArchiveExam', options, async (req) => {
    const { courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'archived'], '請求');
    const id = examIdOf(req.data.examId);
    if (typeof req.data.archived !== 'boolean') bad('archived 需為布林');
    const ref = examRef(courseId, id);
    const stRef = moodStateRef(courseId);
    const moodSigRef = liveSignalRef(db, courseId, 'mood');
    await transaction(async (tx) => {
      const [s, stSnap, moodSigSnap] = [await tx.get(ref), await tx.get(stRef), await tx.get(moodSigRef)];
      if (!s.exists) fail('找不到考卷');
      if (req.data.archived && s.data()?.answerMode === 'platform') {
        const controls: FirebaseFirestore.DocumentReference[] = (s.data()?.sittings || []).map((row: any) => db.doc('courses/' + courseId + '/platformQuizzes/' + row.id));
        if (controls.length && (await tx.getAll(...controls)).some((doc) =>
          ['announced', 'open', 'closing'].includes(doc.data()?.state))) fail('請先完成目前的小考再封存考卷');
      }
      tx.update(ref, { archived: req.data.archived });
      if (req.data.archived === true && stSnap.exists && stSnap.data()?.examId === id && stSnap.data()?.open) {
        const now = Date.now();
        tx.update(stRef, { open: false, closedAt: now });
        writeSignalInTx(tx, moodSigRef, moodSigSnap, {
          active: false,
          sittingId: stSnap.data()?.sittingId || '',
          examId: id,
          classIds: stSnap.data()?.classIds || [],
          closesAt: stSnap.data()?.closesAt || 0,
        }, now);
      }
    });
    return { ok: true };
  });

  const zuvioCreateSitting = onCall('zuvioCreateSitting', options, async (req) => {
    const { c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'label', 'date', 'classIds', 'startsAt', 'durationSeconds'], '場次');
    const id = examIdOf(req.data.examId);
    const label = str(req.data.label, 60, '場次名稱').trim();
    if (!label || label.length > 40 || FORMULA.test(label)) bad('場次名稱需 1–40 字');
    const date = str(req.data.date, 10, '日期');
    if (!DATE.test(date)) bad('日期格式需為 YYYY-MM-DD');
    const classIds = req.data.classIds;
    if (!Array.isArray(classIds) || !classIds.length || classIds.length > 50 || classIds.some((x: any) => typeof x !== 'string' || !safeCode(x))) bad('至少選一個班級');
    const rawStartsAt = req.data.startsAt;
    if (rawStartsAt !== undefined && (typeof rawStartsAt !== 'number' || !Number.isFinite(rawStartsAt) || rawStartsAt <= 0)) bad('開考時間格式錯誤');
    const startsAt = typeof rawStartsAt === 'number' ? Math.floor(rawStartsAt) : Date.now();
    const ref = examRef(courseId, id);
    const usageRef = db.doc(`courses/${courseId}/zuvioMeta/usage`);
    const sitting = { id: randomUUID(), label, date, startsAt, classIds: [...new Set(classIds as string[])] };
    let platform = false;
    await transaction(async (tx) => {
      const [s, u] = [await tx.get(ref), await tx.get(usageRef)];
      if (!s.exists) fail('找不到考卷');
      const e = s.data()!;
      if (e.archived) fail('考卷已封存');
      const published: string[] = c.published?.classIds || [];
      if (sitting.classIds.some((x) => !e.classIds.includes(x) || !published.includes(x))) fail('場次班級需屬於這份考卷的班級且仍在發布名單');
      if ((e.sittings || []).length >= 30) fail('場次數已達上限 30');
      platform = e.answerMode === 'platform';
      if (platform) {
        if (sitting.classIds.length !== 1) bad('平台小考每一場次只可選一個班級');
        if (c.rosterVersion !== 2) fail('請先完成名冊遷移');
        const control = preparedQuiz(courseId, id, e.title, e.items.length, label, sitting.classIds[0], req.data.durationSeconds);
        tx.create(db.doc('courses/' + courseId + '/platformQuizzes/' + sitting.id), control);
      }
      const q = { ...(u.data()?.q || {}) };
      for (const it of e.items) q[it.questionId] = { n: (q[it.questionId]?.n || 0) + 1, last: Date.now() };
      if (Object.keys(q).length > USAGE_CAP) fail('出題紀錄過多，請聯絡開發者清理');
      tx.update(ref, { sittings: [...(e.sittings || []), platform ? { ...sitting, platformState: 'prepared' } : sitting] });
      tx.set(usageRef, { q });
    });
    return platform ? { ...sitting, platformState: 'prepared' } : sitting;
  });

  function adjustUsage(rawUsage: Record<string, { n: number; last: number }>, items: ZItem[], delta: number, now: number) {
    const q: Record<string, { n: number; last: number }> = { ...rawUsage };
    for (const it of items) {
      const prev = q[it.questionId];
      const nextN = (prev?.n || 0) + delta;
      if (nextN <= 0) delete q[it.questionId];
      else q[it.questionId] = { n: nextN, last: delta > 0 ? now : (prev?.last || now) };
    }
    if (Object.keys(q).length > USAGE_CAP) fail('出題紀錄過多，請聯絡開發者清理');
    return q;
  }

  const BATCH_RECEIPT_MAX = 30;
  const BATCH_RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const RETIRED_IDS_MAX = 1000;
  const BATCH_TOKEN_RE = /^bt1\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)\.([0-9a-f]{32})\.([0-9a-f]{32})$/;
  const batchKeyRef = (courseId: string) => db.doc(`courses/${courseId}/zuvioMeta/batchKey`);

  function verifyBatchToken(secret: string, courseId: string, examId: string, uid: string, token: string) {
    const m = BATCH_TOKEN_RE.exec(token);
    if (!m) return null;
    const seq = Number(m[1]);
    const issuedAt = Number(m[2]);
    const expiresAt = Number(m[3]);
    const nonce = m[4];
    const sig = m[5];
    if (!Number.isSafeInteger(seq) || seq <= 0 || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt)) {
      return null;
    }
    const canonical = `bt1.${seq}.${issuedAt}.${expiresAt}.${nonce}.${sig}`;
    if (canonical !== token) return null;
    const expected = createHmac('sha256', secret)
      .update(`${courseId}|${examId}|${uid}|${seq}|${issuedAt}|${expiresAt}|${nonce}`)
      .digest('hex')
      .slice(0, 32);
    const a = Buffer.from(expected, 'hex');
    const b = Buffer.from(sig, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const tokenKey = sha(`${courseId}|${examId}|${uid}|${seq}|${issuedAt}|${expiresAt}|${nonce}`);
    return { seq, issuedAt, expiresAt, nonce, canonical, tokenKey };
  }

  const zuvioIssueBatchToken = onCall('zuvioIssueBatchToken', options, async (req) => {
    const { p, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId'], '請求');
    const examId = examIdOf(req.data.examId);
    const ref = examRef(courseId, examId);
    const kRef = batchKeyRef(courseId);
    let out = { requestId: '', issuedAt: 0, expiresAt: 0 };
    await transaction(async (tx) => {
      const [examSnap, keySnap] = await Promise.all([tx.get(ref), tx.get(kRef)]);
      if (!examSnap.exists) fail('找不到考卷');
      if (examSnap.data()?.archived) fail('考卷已封存');
      const now = nowMs();
      const secret = keySnap.exists && typeof keySnap.data()?.secret === 'string'
        ? keySnap.data()!.secret
        : randomBytes(32).toString('hex');
      const seq = (keySnap.exists && typeof keySnap.data()?.seq === 'number' ? keySnap.data()!.seq : 0) + 1;
      tx.set(kRef, { secret, seq, updatedAt: now });
      const expiresAt = now + BATCH_RECEIPT_TTL_MS;
      const nonce = randomUUID().replace(/-/g, '');
      const sig = createHmac('sha256', secret)
        .update(`${courseId}|${examId}|${p.uid}|${seq}|${now}|${expiresAt}|${nonce}`)
        .digest('hex')
        .slice(0, 32);
      out = { requestId: `bt1.${seq}.${now}.${expiresAt}.${nonce}.${sig}`, issuedAt: now, expiresAt };
    });
    return out;
  });

  const zuvioCreateSittingBatch = onCall('zuvioCreateSittingBatch', options, async (req) => {
    const { p, c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'items', 'requestId'], '批次場次');
    const id = examIdOf(req.data.examId);
    const rawRequestId = req.data.requestId;
    let requestId: string | undefined;
    if (rawRequestId !== undefined) {
      if (typeof rawRequestId !== 'string' || rawRequestId.length > 140 || !BATCH_TOKEN_RE.test(rawRequestId)) {
        fail('批次請求憑證無效，請重新取得');
      }
      requestId = rawRequestId;
    }
    const rawItems = req.data.items;
    if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 50) bad('請選取 1–50 個班級建立場次');
    const parsed = rawItems.map((raw: any) => {
      obj(raw, ['classId', 'label', 'date', 'startsAt', 'durationSeconds'], '場次項目');
      const classId = raw.classId;
      if (typeof classId !== 'string' || !safeCode(classId)) bad('班級代碼格式錯誤');
      const label = str(raw.label, 60, '場次名稱').trim();
      if (!label || label.length > 40 || FORMULA.test(label)) bad('場次名稱需 1–40 字');
      const date = str(raw.date, 10, '日期');
      if (!DATE.test(date)) bad('日期格式需為 YYYY-MM-DD');
      const rawStartsAt = raw.startsAt;
      if (rawStartsAt !== undefined && (typeof rawStartsAt !== 'number' || !Number.isFinite(rawStartsAt) || rawStartsAt <= 0)) bad('開考時間格式錯誤');
      return {
        classId,
        label,
        date,
        startsAt: typeof rawStartsAt === 'number' ? Math.floor(rawStartsAt) : undefined,
        durationSeconds: raw.durationSeconds,
      };
    });
    if (new Set(parsed.map((item) => item.classId)).size !== parsed.length) bad('同一次批次建場每個班級限建一場');
    const payloadSha = sha(JSON.stringify(parsed.map((item) => ({
      classId: item.classId,
      label: item.label,
      date: item.date,
      durationSeconds: item.durationSeconds ?? null,
      startsAt: item.startsAt ?? null,
    }))));
    const ref = examRef(courseId, id);
    const usageRef = db.doc(`courses/${courseId}/zuvioMeta/usage`);
    const batchReqsCol = ref.collection('batchRequests');
    const retiredRef = ref.collection('batchMeta').doc('retired');
    const kRef = batchKeyRef(courseId);
    let out: { sittings: any[]; idempotent?: boolean } = { sittings: [] };
    await transaction(async (tx) => {
      const now = nowMs();
      const [s, u, keySnap, batchReqsSnap, retiredSnap] = await Promise.all([
        tx.get(ref),
        tx.get(usageRef),
        requestId ? tx.get(kRef) : Promise.resolve(null),
        requestId ? tx.get(batchReqsCol) : Promise.resolve(null),
        requestId ? tx.get(retiredRef) : Promise.resolve(null),
      ]);
      const verifiedToken = requestId
        ? (() => {
            const secret = keySnap?.exists ? keySnap.data()?.secret : undefined;
            return typeof secret === 'string' ? verifyBatchToken(secret, courseId, id, p.uid, requestId) : null;
          })()
        : null;
      if (requestId) {
        if (!verifiedToken) fail('批次請求憑證無效，請重新取得');
        if (verifiedToken.expiresAt <= now) fail('這批場次請求已過期或失效，請重新建立');
      }
      const tokenKey = verifiedToken?.tokenKey;
      const batchRef = tokenKey ? batchReqsCol.doc(tokenKey) : null;
      const batchSnap = batchRef ? await tx.get(batchRef) : null;
      if (batchSnap?.exists) {
        const stored = batchSnap.data()!;
        if (stored.payloadSha !== payloadSha) fail('批次請求識別碼已被使用');
        if (stored.invalidated || !s.exists || s.data()?.archived) {
          fail('這批場次已被刪除或考卷已不存在，請重新建立');
        }
        if ((stored.expiresAt ?? (stored.createdAt || 0) + BATCH_RECEIPT_TTL_MS) <= now) {
          fail('這批場次請求已過期或失效，請重新建立');
        }
        const currentExam = s.data()!;
        const storedSittings: any[] = stored.sittings || [];
        const existingIds = new Set((currentExam.sittings || []).map((row: any) => row.id));
        if (!storedSittings.length || storedSittings.some((row) => !existingIds.has(row.id))) {
          fail('這批場次已被刪除或考卷已不存在，請重新建立');
        }
        if (currentExam.answerMode === 'platform') {
          const ctrlSnaps = await Promise.all(
            storedSittings.map((row) => tx.get(db.doc(`courses/${courseId}/platformQuizzes/${row.id}`))),
          );
          if (ctrlSnaps.some((snap) => !snap.exists)) {
            fail('這批場次已被刪除或考卷已不存在，請重新建立');
          }
        }
        out = { sittings: storedSittings, idempotent: true };
        return;
      }
      const retiredData = retiredSnap?.exists ? retiredSnap.data()! : {};
      let cutoffSeq = typeof retiredData.cutoffSeq === 'number' ? retiredData.cutoffSeq : 0;
      const retiredEntries: Array<{ key: string; seq: number }> = Array.isArray(retiredData.entries) ? retiredData.entries : [];
      if (verifiedToken && tokenKey) {
        if (verifiedToken.seq <= cutoffSeq || retiredEntries.some((entry) => entry.key === tokenKey)) {
          fail('這批場次請求已過期或失效，請重新建立');
        }
      }
      if (!s.exists) fail('找不到考卷');
      const e = s.data()!;
      if (e.archived) fail('考卷已封存');
      const published: string[] = c.published?.classIds || [];
      for (const item of parsed) {
        if (!e.classIds.includes(item.classId) || !published.includes(item.classId))
          fail(`班級「${item.classId}」不屬於這份考卷或不在發布名單`);
      }
      if ((e.sittings || []).length + parsed.length > 30) fail('場次數超過上限 30');
      const platform = e.answerMode === 'platform';
      if (platform) {
        assertQuizClassSeparation([...(e.classIds || []), ...parsed.map((item) => item.classId)]);
        if (c.rosterVersion !== 2) fail('請先完成名冊遷移');
      }
      const planned = parsed.map((item) => {
        const sittingId = randomUUID();
        const sitting = {
          id: sittingId,
          label: item.label,
          date: item.date,
          startsAt: item.startsAt ?? now,
          classIds: [item.classId],
          ...(platform ? { platformState: 'prepared' as const } : {}),
        };
        const control = platform
          ? preparedQuiz(courseId, id, e.title, e.items.length, item.label, item.classId, item.durationSeconds)
          : null;
        return { sitting, control };
      });
      if (batchRef && batchReqsSnap) {
        const activeSittingIds = new Set((e.sittings || []).map((row: any) => row.id));
        const existingDocs = [...batchReqsSnap.docs].sort(
          (a, b) => (a.data()?.createdAt || 0) - (b.data()?.createdAt || 0),
        );
        const toDelete = new Set<string>();
        for (const doc of existingDocs) {
          const d = doc.data();
          const exp = typeof d.expiresAt === 'number' ? d.expiresAt : (d.createdAt || 0) + BATCH_RECEIPT_TTL_MS;
          if (exp <= now) toDelete.add(doc.id);
        }
        let remaining = existingDocs.length - toDelete.size;
        if (remaining >= BATCH_RECEIPT_MAX) {
          for (const doc of existingDocs) {
            if (remaining < BATCH_RECEIPT_MAX) break;
            if (toDelete.has(doc.id)) continue;
            const d = doc.data();
            const dead = Boolean(d.invalidated)
              || !(d.sittings || []).length
              || (d.sittings || []).some((row: any) => !activeSittingIds.has(row.id));
            if (dead) {
              toDelete.add(doc.id);
              remaining--;
            }
          }
        }
        if (remaining >= BATCH_RECEIPT_MAX) {
          for (const doc of existingDocs) {
            if (remaining < BATCH_RECEIPT_MAX) break;
            if (toDelete.has(doc.id)) continue;
            toDelete.add(doc.id);
            remaining--;
          }
        }
        for (const doc of existingDocs) {
          if (toDelete.has(doc.id)) tx.delete(doc.ref);
        }
        if (toDelete.size > 0) {
          const byKey = new Map<string, number>(retiredEntries.map((entry) => [entry.key, entry.seq]));
          for (const doc of existingDocs) {
            if (toDelete.has(doc.id)) {
              const d = doc.data();
              byKey.set(doc.id, typeof d.seq === 'number' ? d.seq : 0);
            }
          }
          let merged = [...byKey.entries()]
            .map(([key, seq]) => ({ key, seq }))
            .sort((a, b) => a.seq - b.seq);
          if (merged.length > RETIRED_IDS_MAX) {
            const overflow = merged.length - RETIRED_IDS_MAX;
            for (const dropped of merged.slice(0, overflow)) {
              if (dropped.seq > cutoffSeq) cutoffSeq = dropped.seq;
            }
            merged = merged.slice(overflow);
          }
          tx.set(retiredRef, { cutoffSeq, entries: merged, updatedAt: now });
        }
      }
      const q = adjustUsage(u.data()?.q || {}, e.items || [], planned.length, now);
      for (const row of planned) {
        if (row.control) tx.create(db.doc(`courses/${courseId}/platformQuizzes/${row.sitting.id}`), row.control);
      }
      const createdSittings = planned.map((row) => row.sitting);
      tx.update(ref, { sittings: [...(e.sittings || []), ...createdSittings] });
      tx.set(usageRef, { q });
      if (batchRef && verifiedToken) {
        tx.create(batchRef, {
          requestId: verifiedToken.canonical,
          seq: verifiedToken.seq,
          payloadSha,
          sittings: createdSittings,
          createdAt: now,
          expiresAt: verifiedToken.expiresAt,
        });
      }
      out = { sittings: createdSittings };
    });
    return out;
  });

  const zuvioAddExamClasses = onCall('zuvioAddExamClasses', options, async (req) => {
    const { c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'addClassIds'], '追加班級');
    const examId = examIdOf(req.data.examId);
    const rawAdd = req.data.addClassIds;
    if (!Array.isArray(rawAdd) || !rawAdd.length || rawAdd.length > 50 || rawAdd.some((x: any) => typeof x !== 'string' || !safeCode(x)))
      bad('請選取至少一個有效的班級');
    if (!c.published) fail('課程尚未更新到學生端');
    const published: string[] = c.published.classIds || [];
    const addClassIds = [...new Set(rawAdd as string[])];
    const ref = examRef(courseId, examId);
    let result = { classIds: [] as string[], added: [] as string[] };
    await transaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) fail('找不到考卷');
      const e = snap.data()!;
      if (e.archived) fail('已封存考卷不可追加班級');
      for (const cl of addClassIds) {
        if (!published.includes(cl)) fail(`班級「${cl}」不在目前發布名單中`);
      }
      const existing: string[] = e.classIds || [];
      const added = addClassIds.filter((cl) => !existing.includes(cl));
      const nextClassIds = [...existing, ...added];
      if (e.answerMode === 'platform') assertQuizClassSeparation(nextClassIds);
      const unitMap = new Map<string, Unit>((c.published.units || []).map((u: Unit) => [u.id, u]));
      const unitIds = [...new Set((e.items || []).map((it: ZItem) => it.unitId))] as string[];
      const mismatches: string[] = [];
      for (const cl of added) {
        const classLabel = c.published.classNames?.[cl] || cl;
        for (const unitId of unitIds) {
          if (isImportUnit(unitId)) continue; // 匯入題不屬於任何次單元，沒有可見性可查
          const u = unitMap.get(unitId);
          if (!u || unitVisibility(u) === 'hidden' || !visibleTo(c, unitId, [cl])) {
            mismatches.push(`${classLabel}（${u?.title || unitId}）`);
          }
        }
      }
      if (mismatches.length) fail(`以下班級看不到這份考卷所含的次單元：${mismatches.join('、')}`);
      if (added.length) tx.update(ref, { classIds: nextClassIds });
      result = { classIds: nextClassIds, added };
    });
    return result;
  });

  const zuvioDeleteSitting = onCall('zuvioDeleteSitting', options, async (req) => {
    const { p, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId'], '刪除場次');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    const ref = examRef(courseId, examId);
    const controlRef = db.doc(`courses/${courseId}/platformQuizzes/${sittingId}`);
    const usageRef = db.doc(`courses/${courseId}/zuvioMeta/usage`);
    const stRef = moodStateRef(courseId);
    const analysisRef = ref.collection('analysis').doc(sittingId);
    const prepRef = ref.collection('prep').doc(sittingId);
    const previewsQuery = ref.collection('previews').where('sittingId', '==', sittingId);
    const resultsQuery = ref.collection('results').where('sittingId', '==', sittingId).limit(1);
    const moodQuery = moodResponsesCol(courseId, examId, sittingId).limit(1);
    const sessionsQuery = controlRef.collection('sessions').limit(1);
    const eventsQuery = controlRef.collection('events').limit(1);
    const batchReqsCol = ref.collection('batchRequests');
    await transaction(async (tx) => {
      const [
        examSnap,
        usageSnap,
        moodStSnap,
        analysisSnap,
        prepSnap,
        ctrlSnap,
        previewsSnap,
        resSnap,
        moodSnap,
        sessSnap,
        evSnap,
        batchReqsSnap,
      ] = await Promise.all([
        tx.get(ref),
        tx.get(usageRef),
        tx.get(stRef),
        tx.get(analysisRef),
        tx.get(prepRef),
        tx.get(controlRef),
        tx.get(previewsQuery),
        tx.get(resultsQuery),
        tx.get(moodQuery),
        tx.get(sessionsQuery),
        tx.get(eventsQuery),
        tx.get(batchReqsCol),
      ]);
      if (!examSnap.exists) fail('找不到考卷');
      const e = examSnap.data()!;
      if (e.archived) fail('已封存考卷不可刪除場次');
      const target = (e.sittings || []).find((s: any) => s.id === sittingId);
      if (!target) fail('找不到場次');
      if (target.results || target.pendingCleanup || (target.deletedRevision || 0) > 0)
        fail('這場小考已有成績紀錄，不能刪除');
      if (!resSnap.empty || !moodSnap.empty) fail('這場小考已有作答或情緒紀錄，不能刪除');
      if (e.answerMode === 'platform' && (!sessSnap.empty || !evSnap.empty))
        fail('這場小考已有學生作答或切出紀錄，不能刪除');
      if (analysisSnap.exists || prepSnap.exists) fail('這場小考已有分析快取紀錄，不能刪除');
      if (moodStSnap.exists && moodStSnap.data()?.sittingId === sittingId) fail('這場小考仍有課前情緒狀態，不能刪除');
      const now = nowMs();
      if (previewsSnap.docs.some((doc) => !((doc.data()?.expiresAt ?? 0) < now)))
        fail('有進行中的成績匯入預覽，請完成匯入或等預覽失效後再刪除');
      const signalKeys = [...new Set([
        ...(target.classIds || []),
        ...(ctrlSnap.exists && ctrlSnap.data()?.classId ? [ctrlSnap.data()!.classId] : []),
      ])].map((cl) => db.collection('quizSignals').doc(quizSignalKey(courseId, cl)));
      const signalSnaps = signalKeys.length ? await Promise.all(signalKeys.map((r) => tx.get(r))) : [];
      if (e.answerMode === 'platform') {
        if (ctrlSnap.exists) {
          const ctrl = ctrlSnap.data()!;
          if (ctrl.state === 'announced') fail('這場小考已公告給學生，請先撤回公告再刪除');
          if (ctrl.state !== 'prepared' || ctrl.round !== 0 || ctrl.releasedRound >= 0 || ctrl.openedAt || ctrl.closedAt)
            fail('這場小考已進入或完成作答流程，不能刪除');
        } else if (target.platformState && target.platformState !== 'prepared') {
          fail('只有待公告且無使用紀錄的場次可以刪除');
        }
        if (signalSnaps.some((sig) => sig.exists && sig.data()?.sittingId === sittingId))
          fail('這場小考尚有學生端訊號，請先撤回公告再刪除');
        tx.delete(controlRef);
        tx.delete(controlRef.collection('monitor').doc('summary'));
        tx.delete(controlRef.collection('private').doc('paper'));
        tx.delete(controlRef.collection('private').doc('roster'));
      }
      for (const prevDoc of previewsSnap.docs) tx.delete(prevDoc.ref);
      for (const batchDoc of batchReqsSnap.docs) {
        const d = batchDoc.data();
        if (!d.invalidated && (d.sittings || []).some((row: any) => row.id === sittingId)) {
          tx.update(batchDoc.ref, { invalidated: true, invalidatedAt: now });
        }
      }
      const nextSittings = (e.sittings || []).filter((s: any) => s.id !== sittingId);
      const q = adjustUsage(usageSnap.data()?.q || {}, e.items || [], -1, now);
      tx.update(ref, { sittings: nextSittings });
      tx.set(usageRef, { q });
      tx.create(db.collection(`courses/${courseId}/zuvioCleanupLog`).doc(), {
        op: 'deleteSitting', examId, title: e.title, sittingIds: [sittingId], classIds: target.classIds || [], actorUid: p.uid, at: now,
      });
    });
    return { ok: true };
  });

  const zuvioDeleteExam = onCall('zuvioDeleteExam', options, async (req) => {
    const { p, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId'], '刪除考卷');
    const examId = examIdOf(req.data.examId);
    const ref = examRef(courseId, examId);
    const usageRef = db.doc(`courses/${courseId}/zuvioMeta/usage`);
    const stRef = moodStateRef(courseId);
    const previewsCol = ref.collection('previews');
    const batchReqsCol = ref.collection('batchRequests');
    const resultsQuery = ref.collection('results').limit(1);
    const analysisQuery = ref.collection('analysis').limit(1);
    const prepQuery = ref.collection('prep').limit(1);
    await transaction(async (tx) => {
      const [examSnap, usageSnap, moodStSnap, previewsSnap, batchReqsSnap, resSnap, anaSnap, prepSnap] = await Promise.all([
        tx.get(ref),
        tx.get(usageRef),
        tx.get(stRef),
        tx.get(previewsCol),
        tx.get(batchReqsCol),
        tx.get(resultsQuery),
        tx.get(analysisQuery),
        tx.get(prepQuery),
      ]);
      if (!examSnap.exists) fail('找不到考卷');
      if (!resSnap.empty || !anaSnap.empty || !prepSnap.empty)
        fail('這份考卷已有作答或成績紀錄，不能刪除；請改用封存');
      const e = examSnap.data()!;
      if (moodStSnap.exists && moodStSnap.data()?.examId === examId) fail('這份考卷仍有課前情緒狀態，不能刪除');
      const now = nowMs();
      if (previewsSnap.docs.some((doc) => !((doc.data()?.expiresAt ?? 0) < now)))
        fail('有進行中的成績匯入預覽，請完成匯入或等預覽失效後再刪除');
      const sittings: any[] = e.sittings || [];
      const platform = e.answerMode === 'platform';
      const ctrlRefs = platform ? sittings.map((s) => db.doc(`courses/${courseId}/platformQuizzes/${s.id}`)) : [];
      const [ctrlSnaps, moodSnaps, sessSnaps, evSnaps] = await Promise.all([
        ctrlRefs.length ? Promise.all(ctrlRefs.map((r) => tx.get(r))) : Promise.resolve([]),
        sittings.length
          ? Promise.all(sittings.map((s) => tx.get(moodResponsesCol(courseId, examId, s.id).limit(1))))
          : Promise.resolve([]),
        ctrlRefs.length
          ? Promise.all(ctrlRefs.map((r) => tx.get(r.collection('sessions').limit(1))))
          : Promise.resolve([]),
        ctrlRefs.length
          ? Promise.all(ctrlRefs.map((r) => tx.get(r.collection('events').limit(1))))
          : Promise.resolve([]),
      ]);
      if (moodSnaps.some((snap) => !snap.empty))
        fail('這份考卷已有情緒簽到紀錄，不能刪除；請改用封存');
      if (platform && (sessSnaps.some((snap) => !snap.empty) || evSnaps.some((snap) => !snap.empty)))
        fail('這份考卷包含已有作答紀錄的場次，不能刪除；請改用封存');
      const signalClasses = [...new Set([
        ...sittings.flatMap((s) => s.classIds || []),
        ...ctrlSnaps.map((snap) => snap.data()?.classId).filter(Boolean),
      ])];
      const signalRefs = platform ? signalClasses.map((cl) => db.collection('quizSignals').doc(quizSignalKey(courseId, cl))) : [];
      const signalSnaps = signalRefs.length ? await Promise.all(signalRefs.map((r) => tx.get(r))) : [];
      const sittingIdSet = new Set(sittings.map((s) => s.id));
      if (signalSnaps.some((sig) => sig.exists && sittingIdSet.has(sig.data()?.sittingId)))
        fail('這份考卷尚有已公告的場次，請先撤回公告再刪除');
      for (let i = 0; i < sittings.length; i++) {
        const s = sittings[i];
        if (s.results || s.pendingCleanup || (s.deletedRevision || 0) > 0)
          fail('這份考卷包含已有成績的場次，不能刪除');
        if (platform) {
          const ctrlSnap = ctrlSnaps[i];
          if (ctrlSnap?.exists) {
            const ctrl = ctrlSnap.data()!;
            if (ctrl.state === 'announced') fail('這份考卷包含已公告場次，請先撤回公告再刪除');
            if (ctrl.state !== 'prepared' || ctrl.round !== 0 || ctrl.releasedRound >= 0 || ctrl.openedAt || ctrl.closedAt)
              fail('這份考卷包含已開放或已作答的場次，不能刪除');
          } else if (s.platformState && s.platformState !== 'prepared') {
            fail('這份考卷包含不可刪除的場次');
          }
        }
      }
      for (const ctrlRef of ctrlRefs) {
        tx.delete(ctrlRef);
        tx.delete(ctrlRef.collection('monitor').doc('summary'));
        tx.delete(ctrlRef.collection('private').doc('paper'));
        tx.delete(ctrlRef.collection('private').doc('roster'));
      }
      for (const prevDoc of previewsSnap.docs) tx.delete(prevDoc.ref);
      for (const batchDoc of batchReqsSnap.docs) tx.delete(batchDoc.ref);
      tx.delete(ref.collection('batchMeta').doc('retired'));
      if (sittings.length > 0) {
        const q = adjustUsage(usageSnap.data()?.q || {}, e.items || [], -sittings.length, now);
        tx.set(usageRef, { q });
      }
      if (isImportUnit(e.items?.[0]?.unitId || '')) {
        const bank = importBankRefs(courseId, e.items);
        const images = (e.sceneImages || []).map((group: number) => sceneImageRef(db, courseId, e.items[0], group));
        for (const doc of [...bank.chunks, ...images, bank.grading, bank.root]) tx.delete(doc);
      }
      tx.delete(ref);
      tx.create(db.collection(`courses/${courseId}/zuvioCleanupLog`).doc(), {
        op: 'deleteExam', examId, title: e.title, sittingIds: sittings.map((s) => s.id), classIds: e.classIds || [], actorUid: p.uid, at: now,
      });
    });
    return { ok: true };
  });

  const zuvioUpdateSittingStart = onCall('zuvioUpdateSittingStart', options, async (req) => {
    const { courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId', 'startsAt'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    const rawStartsAt = req.data.startsAt;
    if (typeof rawStartsAt !== 'number' || !Number.isFinite(rawStartsAt) || rawStartsAt <= 0) bad('開考時間格式錯誤');
    const startsAt = Math.floor(rawStartsAt);
    const ref = examRef(courseId, examId);
    await transaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) fail('找不到考卷');
      const e = s.data()!;
      if (e.answerMode === 'platform') fail('平台作答以實際開放時刻為準');
      const idx = (e.sittings || []).findIndex((x: any) => x.id === sittingId);
      if (idx < 0) fail('找不到場次');
      const next = (e.sittings || []).map((x: any, i: number) => (i === idx ? { ...x, startsAt } : x));
      tx.update(ref, { sittings: next });
      tx.delete(ref.collection('prep').doc(sittingId));
    });
    return { ok: true, startsAt };
  });

  const zuvioClassDirectory = onCall('zuvioClassDirectory', options, async (req) => {
    const { c } = await teacher(req);
    obj(req.data, ['courseId'], '班級');
    const classIds: string[] = c.published?.classIds || [];
    return classIds
      .map((classId) => ({ classId, name: c.published?.classNames?.[classId] || classId, test: isTestClass(classId) }))
      .sort((a, b) => Number(a.test) - Number(b.test));
  });

  // ---------- 成績匯入 ----------
  function sanitizeParsed(raw: any): ZParsed {
    if (Buffer.byteLength(JSON.stringify(raw ?? null)) > 1_000_000) bad('成績資料超過 1 MB');
    obj(raw, ['title', 'blocks', 'summaryIds', 'problems'], '成績資料');
    const title = str(raw.title, 200, '考卷名稱');
    if (!Array.isArray(raw.blocks) || raw.blocks.length > LIMITS.blocks) bad('題數超過上限');
    const blocks: ZBlock[] = raw.blocks.map((b: any) => {
      obj(b, ['n', 'stem', 'score', 'correctNo', 'options', 'responses'], '題目區塊');
      if (!Number.isInteger(b.n) || !Number.isInteger(b.correctNo)) bad('題目區塊格式錯誤');
      if (!Array.isArray(b.options) || b.options.length > LIMITS.options) bad('選項過多');
      if (!Array.isArray(b.responses) || b.responses.length > LIMITS.students) bad('作答人數超過上限');
      return {
        n: b.n, stem: str(b.stem, 2000, '題幹'), score: str(b.score, 20, '配分'), correctNo: b.correctNo,
        options: b.options.map((o: any) => { obj(o, ['no', 'text'], '選項'); if (!Number.isInteger(o.no)) bad('選項格式錯誤'); return { no: o.no, text: str(o.text, 1000, '選項') }; }),
        responses: b.responses.map((r: any) => { obj(r, ['studentId', 'answerText', 'row'], '作答'); return { studentId: sid(r.studentId), answerText: str(r.answerText, 1000, '回答'), row: Number.isInteger(r.row) ? r.row : 0 }; }),
      };
    });
    const summaryIds = Array.isArray(raw.summaryIds) ? raw.summaryIds.slice(0, LIMITS.students).map(sid) : [];
    const problems = Array.isArray(raw.problems) ? raw.problems.slice(0, 20).map((x: any) => str(x, 200, '問題')) : [];
    return { title, blocks, summaryIds, problems };
  }
  async function rosterLookup(courseId: string, ids: string[], c: any) {
    if (c.rosterVersion !== 2) fail('此課程仍是舊版名冊，請先完成名冊遷移再匯入 Zuvio 成績');
    const published: string[] = c.published?.classIds || [];
    const map = new Map<string, ZRosterInfo | null>();
    await Promise.all(ids.map(async (s) => {
      const key = await db.doc(`courses/${courseId}/studentIds/${s}`).get();
      const email = key.data()?.email;
      if (!email) return map.set(s, null);
      const en = (await db.doc(`enrollments/${courseId}__${email}`).get()).data();
      if (!en || en.courseId !== courseId || en.studentId !== s) return map.set(s, null);
      map.set(s, { classId: en.classId, enabled: en.enabled === true && published.includes(en.classId) });
    }));
    return map;
  }
  async function computeImport(courseId: string, c: any, examId: string, sittingId: string, parsed: ZParsed) {
    const snap = await examRef(courseId, examId).get();
    if (!snap.exists) fail('找不到考卷');
    const e = snap.data()!;
    if (e.archived) fail('考卷已封存');
    if (e.answerMode === 'platform') fail('平台作答考卷不能匯入 Zuvio 成績');
    const sitting = (e.sittings || []).find((s: any) => s.id === sittingId);
    if (!sitting) fail('找不到場次');
    const { view } = await buildView(courseId, e, new Set());
    const match = matchExam(view, parsed);
    const ids = [...new Set(parsed.blocks.flatMap((b) => b.responses.map((r) => r.studentId)))];
    if (ids.length > LIMITS.students) bad('整場作答人數超過上限');
    const roster = await rosterLookup(courseId, ids, c);
    const built = buildResults(view, parsed, match, (s) => roster.get(s) || null, sitting.classIds);
    const rosterSha = sha(JSON.stringify([...roster].sort(([a], [b]) => a.localeCompare(b))));
    return { e, sitting, built, match, rosterSha };
  }
  const zuvioImportResults = onCall('zuvioImportResults', { ...options, timeoutSeconds: 120 }, async (req) => {
    const { p, c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId', 'parsed', 'confirm', 'previewId'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    if (req.data.confirm !== undefined && typeof req.data.confirm !== 'boolean') bad('confirm 需為布林');
    const parsed = sanitizeParsed(req.data.parsed);
    const payloadSha = sha(JSON.stringify(parsed));
    const { e, sitting, built, match, rosterSha } = await computeImport(courseId, c, examId, sittingId, parsed);
    const ref = examRef(courseId, examId);
    if (req.data.confirm !== true) {
      const previewId = randomUUID();
      const baseRevision = Math.max(sitting.results?.revision || 0, sitting.deletedRevision || 0);
      if (!built.blocking.length) {
        await transaction(async (tx) => {
          const es = await tx.get(ref);
          if (!es.exists) fail('找不到考卷');
          const curExam = es.data()!;
          if (curExam.archived) fail('考卷已封存');
          if (curExam.answerMode === 'platform') fail('平台作答考卷不能匯入 Zuvio 成績');
          const curSitting = (curExam.sittings || []).find((s: any) => s.id === sittingId);
          if (!curSitting) fail('找不到場次');
          const curBaseRev = Math.max(curSitting.results?.revision || 0, curSitting.deletedRevision || 0);
          if (curBaseRev !== baseRevision) fail('成績已被其他操作變更，請重新預覽');
          tx.set(ref.collection('previews').doc(previewId), {
            teacherUid: p.uid, sittingId, payloadSha, rosterSha, revision: baseRevision, expiresAt: nowMs() + PREVIEW_MS,
          });
        });
      }
      return { previewId: built.blocking.length ? '' : previewId, matched: built.results.size, counts: built.counts, blocking: built.blocking, details: built.details, garbled: match.garbled, replaces: !!sitting.results };
    }
    const previewId = examIdOf(req.data.previewId);
    if (built.blocking.length) fail('資料仍有問題，不能匯入');
    const prevRef = ref.collection('previews').doc(previewId);
    // 先驗證預覽有效與代次一致，且每次確認產生獨立的 gen，避免重送失敗預覽覆寫有效明細。
    const preCheck = await prevRef.get();
    const pvPre = preCheck.data();
    const curBaseRev = Math.max(sitting.results?.revision || 0, sitting.deletedRevision || 0);
    if (!pvPre || pvPre.teacherUid !== p.uid || pvPre.sittingId !== sittingId || pvPre.expiresAt < nowMs()) fail('預覽已失效，請重新選檔');
    if (pvPre.payloadSha !== payloadSha || pvPre.rosterSha !== rosterSha) fail('檔案或名冊已變更，請重新預覽');
    if (curBaseRev !== pvPre.revision || e.archived) fail('成績已被其他操作變更，請重新預覽');

    // D1：僅在開啟情緒／試題分析功能時計算單場分析摘要（保留 #61 既有匯入不受保護名單上限阻斷）。
    let analysisPayload: { maskedKey: string; analysis: ReturnType<typeof analyzeExam> } | null = null;
    if (c.features?.zuvioMood) {
      const maskedSet = await protectedIds(courseId, c);
      const { view: rawView, masked } = await buildView(courseId, e, maskedSet);
      const maskedView = maskView(rawView, masked);
      const maskedKey = sha([...masked].sort().join(','));
      const analysis = analyzeExam(maskedView, [...built.results.values()]);
      analysisPayload = { maskedKey, analysis };
    }

    const nextRevision = curBaseRev + 1;
    const gen = randomUUID();
    const resultsCol = ref.collection('results');
    const entries = [...built.results];
    const needsCleanup = curBaseRev > 0 || !!sitting.pendingCleanup;
    // 整場 <= 300 人，全部寫入與場次 metadata、摘要、預覽消耗放進同一交易原子提交（<= 303 ops <= 500）。
    await transaction(async (tx) => {
      const [pv, es] = [await tx.get(prevRef), await tx.get(ref)];
      if (!es.exists) fail('找不到考卷，成績無法匯入');
      const v = pv.data();
      const exData = es.data()!;
      const cur = (exData.sittings || []).find((s: any) => s.id === sittingId);
      if (!cur) fail('找不到場次，成績無法匯入');
      const curRev = Math.max(cur.results?.revision || 0, cur.deletedRevision || 0);
      const now = nowMs();
      if (!v || v.teacherUid !== p.uid || v.sittingId !== sittingId || v.expiresAt < now) fail('預覽已失效，請重新選檔');
      if (v.payloadSha !== payloadSha || v.rosterSha !== rosterSha) fail('檔案或名冊已變更，請重新預覽');
      if (curRev !== v.revision || exData.archived || exData.answerMode === 'platform') fail('成績已被其他操作變更，請重新預覽');
      const results = { importedAt: now, revision: nextRevision, gen, matched: built.results.size, counts: built.counts as ZCounts,
        average: entries.length ? entries.reduce((sum, [, row]) => sum + row.score, 0) / entries.length : null };
      for (const [s, r] of entries) {
        tx.set(resultsCol.doc(`${gen}_${s}`), { sittingId, gen, revision: nextRevision, studentId: s, classId: r.classId, answers: r.answers, correct: r.correct, score: r.score });
      }
      tx.update(ref, {
        sittings: exData.sittings.map((s: any) => {
          if (s.id !== sittingId) return s;
          const nextSitting: any = { ...s, results };
          if (needsCleanup || s.pendingCleanup) nextSitting.pendingCleanup = true;
          else delete nextSitting.pendingCleanup;
          return nextSitting;
        }),
      });
      if (analysisPayload) {
        tx.set(ref.collection('analysis').doc(sittingId), {
          revision: nextRevision,
          gen,
          analysisVersion: ANALYSIS_CACHE_VERSION,
          maskedKey: analysisPayload.maskedKey,
          analysis: analysisPayload.analysis,
          computedAt: now,
        });
      }
      tx.delete(prevRef);
    });
    if (needsCleanup) {
      try {
        await cleanup(resultsCol, sittingId, nextRevision);
        await clearPendingCleanup(ref, sittingId, nextRevision);
      } catch (cleanupErr) {
        // 交易已提交，保留 pendingCleanup: true 以利後續追蹤與重試，不得誤報失敗。
        console.warn('zuvioImportResults cleanup deferred:', cleanupErr);
      }
    }
    await centerOf().syncSitting(courseId, examId, sittingId).catch((err) => console.warn('examCenter summary sync deferred:', err));
    return { ok: true, matched: built.results.size };
  });
  async function clearPendingCleanup(ref: FirebaseFirestore.DocumentReference, sittingId: string, expectedRev: number) {
    await transaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return;
      const e = s.data()!;
      const cur = (e.sittings || []).find((x: any) => x.id === sittingId);
      if (!cur) return;
      const curRev = Math.max(cur.results?.revision || 0, cur.deletedRevision || 0);
      if (curRev !== expectedRev || !cur.pendingCleanup) return;
      tx.update(ref, {
        sittings: (e.sittings || []).map((x: any) => {
          if (x.id !== sittingId) return x;
          const { pendingCleanup: _drop, ...rest } = x;
          return rest;
        }),
      });
    });
  }
  async function cleanup(col: FirebaseFirestore.CollectionReference, sittingId: string, beforeRevision: number) {
    const snap = await col.where('sittingId', '==', sittingId).get();
    // 僅清理已被此代次取代的舊代明細（revision < beforeRevision），不得誤刪後來或待提交的較新代次。
    const stale = snap.docs.filter((d) => {
      const rev = d.data().revision;
      return typeof rev === 'number' && rev < beforeRevision;
    });
    for (let i = 0; i < stale.length; i += 400) {
      const b = db.batch();
      stale.slice(i, i + 400).forEach((d) => b.delete(d.ref));
      await b.commit();
    }
  }
  const zuvioDeleteResults = onCall('zuvioDeleteResults', options, async (req) => {
    const { courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId', 'cleanupOnly'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    if (req.data.cleanupOnly !== undefined && typeof req.data.cleanupOnly !== 'boolean') bad('cleanupOnly 需為布林');
    const ref = examRef(courseId, examId);
    if (req.data.cleanupOnly === true) {
      const snap = await ref.get();
      if (!snap.exists) fail('找不到考卷');
      if (snap.data()?.answerMode === 'platform') fail('平台成績由場次結算管理');
      const target = (snap.data()!.sittings || []).find((x: any) => x.id === sittingId);
      if (!target) fail('找不到場次');
      if (!target.pendingCleanup) return { ok: true, cleaned: false };
      const targetRev = Math.max(target.results?.revision || 0, target.deletedRevision || 0);
      await cleanup(ref.collection('results'), sittingId, targetRev);
      await clearPendingCleanup(ref, sittingId, targetRev);
      return { ok: true, cleaned: true };
    }
    let deletedRevision = 0;
    await transaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) fail('找不到考卷');
      const e = s.data()!;
      if (e.answerMode === 'platform') fail('平台成績由場次結算管理');
      const target = (e.sittings || []).find((x: any) => x.id === sittingId);
      deletedRevision = Math.max(target?.results?.revision || 0, target?.deletedRevision || 0) + 1;
      tx.update(ref, { sittings: (e.sittings || []).map((x: any) => (x.id === sittingId ? { id: x.id, label: x.label, date: x.date, ...(x.startsAt ? { startsAt: x.startsAt } : {}), classIds: x.classIds, deletedRevision, pendingCleanup: true } : x)) });
      tx.delete(ref.collection('analysis').doc(sittingId));
    });
    try {
      await cleanup(ref.collection('results'), sittingId, deletedRevision);
      await clearPendingCleanup(ref, sittingId, deletedRevision);
    } catch (cleanupErr) {
      // 刪除交易已提交，保留 pendingCleanup: true，教師可於考卷頁直接重試清理，不得誤報失敗。
      console.warn('zuvioDeleteResults cleanup deferred:', cleanupErr);
    }
    await centerOf().syncSitting(courseId, examId, sittingId).catch((err) => console.warn('examCenter summary sync deferred:', err));
    return { ok: true };
  });

  // 試務中心（1.18.0）：延後建立，避免引用尚未宣告的輔助函式。
  let center: ReturnType<typeof createExamCenterHandlers> | undefined;
  const centerOf = () => (center ??= createExamCenterHandlers(db, options, { teacher, examRef, buildView, classRoster: classRosterDocs }));

  // ---------- 考前情緒（zuvioMood） ----------
  const PREP_CACHE_VERSION = 2;
  const ANALYSIS_CACHE_VERSION = 2;
  const moodStateRef = (courseId: string) => db.doc(`courses/${courseId}/zuvioMoodState/current`);
  const moodResponsesCol = (courseId: string, examId: string, sittingId: string) =>
    examRef(courseId, examId).collection('moods').doc(sittingId).collection('responses');

  async function classRosterDocs(courseId: string, c: any, classIds: string[]) {
    if (c.rosterVersion !== 2) fail('此課程仍是舊版名冊，請先完成名冊遷移');
    const chunks: string[][] = [];
    for (let i = 0; i < classIds.length; i += 30) chunks.push(classIds.slice(i, i + 30));
    const snaps = await measure('rosterMs', () => Promise.all(
      chunks.map((ids) =>
        db.collection('enrollments').where('courseId', '==', courseId).where('classId', 'in', ids).get(),
      ),
    ));
    return snaps.flatMap((s) => s.docs.map((d) => d.data())).filter((x) => x.enabled === true);
  }

  const zuvioOpenMood = onCall('zuvioOpenMood', options, async (req) => {
    const { c, courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId', 'durationMinutes'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    const mins = req.data.durationMinutes === undefined ? 10 : req.data.durationMinutes;
    if (typeof mins !== 'number' || !Number.isInteger(mins) || mins < 1 || mins > 120) bad('開放分鐘數需為 1–120 整數');
    const exRef = examRef(courseId, examId);
    const snap = await exRef.get();
    if (!snap.exists) fail('找不到考卷');
    const ePre = snap.data()!;
    if (ePre.archived) fail('考卷已封存');
    const sittingPre = (ePre.sittings || []).find((s: any) => s.id === sittingId);
    if (!sittingPre) fail('找不到場次');
    const roster = await classRosterDocs(courseId, c, sittingPre.classIds);
    const classroomStateRef = db.doc(`courses/${courseId}/classroomState/current`);
    const moodSigRef = liveSignalRef(db, courseId, 'mood');
    let stateDoc: any;
    await transaction(async (tx) => {
      const [exSnap, cs, moodSigSnap] = [await tx.get(exRef), await tx.get(classroomStateRef), await tx.get(moodSigRef)];
      if (!exSnap.exists) fail('找不到考卷');
      const e = exSnap.data()!;
      if (e.answerMode === 'platform') fail('平台小考會在交卷後自動邀請情緒簽到');
      if (e.archived) fail('考卷已封存');
      const sitting = (e.sittings || []).find((s: any) => s.id === sittingId);
      if (!sitting) fail('找不到場次');
      const now = Date.now();
      const closesAt = now + mins * 60 * 1000;
      stateDoc = {
        open: true,
        examId,
        sittingId,
        sittingLabel: sitting.label,
        classIds: sitting.classIds,
        openedAt: now,
        closesAt,
        closedAt: null,
        eligibleCount: roster.length,
      };
      const curUntil = cs.data()?.pollingActiveUntil || 0;
      tx.set(moodStateRef(courseId), stateDoc);
      tx.set(classroomStateRef, { pollingActiveUntil: Math.max(curUntil, now + 3 * 60 * 60 * 1000) }, { merge: true });
      writeSignalInTx(tx, moodSigRef, moodSigSnap, {
        active: true,
        sittingId,
        examId,
        classIds: sitting.classIds || [],
        closesAt,
      }, now);
    });
    return stateDoc;
  });

  const zuvioCloseMood = onCall('zuvioCloseMood', options, async (req) => {
    const { courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'sittingId'], '請求');
    const sittingId = req.data.sittingId === undefined ? undefined : examIdOf(req.data.sittingId);
    const ref = moodStateRef(courseId);
    const moodSigRef = liveSignalRef(db, courseId, 'mood');
    let closed = false;
    await transaction(async (tx) => {
      const [s, moodSigSnap] = [await tx.get(ref), await tx.get(moodSigRef)];
      const d = s.data();
      if (!s.exists || !d) return;
      if (sittingId && d.sittingId !== sittingId) return;
      if (d.open) {
        const now = Date.now();
        tx.update(ref, { open: false, closedAt: now });
        writeSignalInTx(tx, moodSigRef, moodSigSnap, {
          active: false,
          sittingId: d.sittingId || '',
          examId: d.examId || '',
          classIds: d.classIds || [],
          closesAt: d.closesAt || 0,
        }, now);
        closed = true;
      }
    });
    return { ok: true, closed };
  });

  const zuvioGetMoodLive = onCall('zuvioGetMoodLive', options, async (req) => {
    const { c, courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId'], '請求');
    const stateSnap = await moodStateRef(courseId).get();
    const st = stateSnap.exists ? stateSnap.data()! : null;
    const hasExamReq = req.data.examId !== undefined && req.data.examId !== '';
    const hasSittingReq = req.data.sittingId !== undefined && req.data.sittingId !== '';
    if (hasExamReq !== hasSittingReq) bad('請同時指定考卷與場次');
    const examId = hasExamReq ? examIdOf(req.data.examId) : st?.examId;
    const sittingId = hasSittingReq ? examIdOf(req.data.sittingId) : st?.sittingId;
    const counts = Object.fromEntries(MOOD_CODES.map((code) => [code, 0])) as Record<MoodCode, number>;
    let totalResponded = 0;
    if (examId && sittingId) {
      const respSnap = await moodResponsesCol(courseId, examId, sittingId).get();
      for (const d of respSnap.docs) {
        const m = d.data()?.mood as MoodCode;
        if (m && m in counts) {
          counts[m]++;
          totalResponded++;
        }
      }
    }
    const now = Date.now();
    if (!examId || !sittingId) {
      return { state: null, eligibleCount: 0, totalResponded, counts };
    }
    const isCurrent = !!st && st.examId === examId && st.sittingId === sittingId;
    const examSnap = await examRef(courseId, examId).get();
    if (!examSnap.exists) fail('找不到考卷');
    const ex = examSnap.data()!;
    const sitting = (ex.sittings || []).find((s: any) => s.id === sittingId);
    if (!sitting && !isCurrent) fail('找不到場次');
    if (isCurrent) {
      const open = !ex.archived && !!st.open && now <= (st.closesAt || 0);
      return {
        state: { ...st, open },
        eligibleCount: st.eligibleCount || 0,
        totalResponded,
        counts,
      };
    }
    const roster = await classRosterDocs(courseId, c, sitting?.classIds || []);
    const eligibleCount = roster.length;
    return {
      state: {
        open: false,
        examId,
        sittingId,
        sittingLabel: sitting?.label || '',
        classIds: sitting?.classIds || [],
        openedAt: null,
        closesAt: null,
        closedAt: null,
        eligibleCount,
      },
      eligibleCount,
      totalResponded,
      counts,
    };
  });

  const zuvioDeleteMood = onCall('zuvioDeleteMood', options, async (req) => {
    const { courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    const col = moodResponsesCol(courseId, examId, sittingId);
    const snap = await col.get();
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = db.batch();
      snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
      await b.commit();
    }
    const stRef = moodStateRef(courseId);
    const moodSigRef = liveSignalRef(db, courseId, 'mood');
    await transaction(async (tx) => {
      const [s, moodSigSnap] = [await tx.get(stRef), await tx.get(moodSigRef)];
      if (s.exists && s.data()?.sittingId === sittingId) {
        tx.delete(stRef);
        writeSignalInTx(tx, moodSigRef, moodSigSnap, {
          active: false,
          sittingId: '',
          examId: '',
          classIds: [],
          closesAt: 0,
        });
      }
    });
    return { ok: true, deleted: snap.size };
  });

  const zuvioGetActiveMood = onCall('zuvioGetActiveMood', options, async (req) => {
    obj(req.data, ['courseId'], '請求');
    const courseId = req.data.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) bad('課程代碼格式錯誤');
    const { p } = await guardedMood(req, courseId);
    const stSnap = await moodStateRef(courseId).get();
    if (!stSnap.exists) return { active: false };
    const st = stSnap.data()!;
    const now = Date.now();
    const withinWindow = st.open === true && now <= (st.closesAt || 0);
    if (!withinWindow) return { active: false };
    const exSnap = await examRef(courseId, st.examId).get();
    if (!exSnap.exists || exSnap.data()?.archived === true) return { active: false };
    if (!p.teacher && !(st.classIds || []).includes(p.classId)) return { active: false };
    const existing = p.teacher
      ? null
      : await moodResponsesCol(courseId, st.examId, st.sittingId).doc(p.uid).get();
    const myMood = existing?.exists ? (existing.data()?.mood as MoodCode) : undefined;
    return {
      active: true,
      examId: st.examId,
      sittingId: st.sittingId,
      sittingLabel: st.sittingLabel,
      closesAt: st.closesAt,
      submitted: !!myMood,
      ...(myMood ? { myMood, feedback: MOOD_BY_CODE[myMood]?.feedback || '' } : {}),
      question: MOOD_QUESTION,
      subnote: MOOD_SUBNOTE,
      options: MOOD_STUDENT_STATES,
    };
  });

  const zuvioSubmitMood = onCall('zuvioSubmitMood', options, async (req) => {
    obj(req.data, ['courseId', 'sittingId', 'mood'], '請求');
    const courseId = req.data.courseId;
    if (typeof courseId !== 'string' || !safeCode(courseId)) bad('課程代碼格式錯誤');
    const sittingId = examIdOf(req.data.sittingId);
    const mood = req.data.mood as MoodCode;
    if (!MOOD_CODES.includes(mood)) bad('情緒選項無效');
    const { p } = await guardedMood(req, courseId);
    if (p.teacher) fail('預覽不能寫入正式作答');
    const stRef = moodStateRef(courseId);
    const now = Date.now();
    return transaction(async (tx) => {
      const stSnap = await tx.get(stRef);
      if (!stSnap.exists) fail('目前沒有開放中的課前情緒簽到');
      const st = stSnap.data()!;
      if (st.sittingId !== sittingId) fail('簽到場次已變更');
      const exSnap = await tx.get(examRef(courseId, st.examId));
      if (!exSnap.exists || exSnap.data()?.archived === true) fail('考卷已封存，簽到已結束');
      if (!(exSnap.data()?.sittings || []).some((s: any) => s.id === sittingId)) fail('簽到場次已變更或不存在');
      if (!(st.classIds || []).includes(p.classId)) throw new HttpsError('permission-denied', '班級不屬於本場次');
      const closedAt = st.open ? st.closesAt : (st.closedAt ?? st.closesAt);
      const deadline = Math.min(closedAt || 0, st.closesAt || 0) + 3000;
      if (now > deadline) fail('簽到已結束');
      const respRef = moodResponsesCol(courseId, st.examId, sittingId).doc(p.uid);
      const prev = await tx.get(respRef);
      if (prev.exists) {
        const prevMood = prev.data()?.mood as MoodCode;
        return {
          ok: true,
          alreadySubmitted: true,
          mood: prevMood,
          feedback: MOOD_BY_CODE[prevMood]?.feedback || '',
        };
      }
      tx.create(respRef, {
        uid: p.uid,
        studentId: p.studentId || '',
        classId: p.classId,
        mood,
        submittedAt: now,
      });
      return {
        ok: true,
        alreadySubmitted: false,
        mood,
        feedback: MOOD_BY_CODE[mood].feedback,
      };
    });
  });

  // ---------- 考前練習快取（依 startsAt） ----------
  interface SittingPrepRecord {
    uid: string;
    studentId: string;
    name: string;
    classId: string;
    status: PreExamStatus;
    attemptCount: number;
    passedUnitCount: number;
    activityCount: number;
    itemStatuses: Record<string, ItemPreExamStatus>;
    practicedItemCount: number;
    practicedWrongItemCount: number;
    coverage: number;
    passedUnits: boolean;
    completedActivities: boolean;
  }

  const tsMs = (v: any): number => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (v && typeof v.toMillis === 'function') return v.toMillis();
    if (v && typeof v.seconds === 'number') return v.seconds * 1000;
    return Number.POSITIVE_INFINITY;
  };

  function allowedActivityKeysForUnits(published: any, unitIds: string[]): string[] {
    const unitSet = new Set(unitIds);
    const keys = new Set<string>();
    const units = (published?.units || []) as Unit[];
    const chNames = new Set(units.filter((u) => unitSet.has(u.id)).map((u) => chapterName(u)));
    const chapters = published?.chapters || {};
    for (const ch of chNames) {
      const acts = chapters[ch]?.activities || [];
      for (const a of acts) {
        if (!a?.id) continue;
        keys.add(chapterActivityKey(ch, a.id));
        keys.add(a.id);
      }
    }
    for (const u of units) {
      if (!unitSet.has(u.id)) continue;
      for (const a of (u as any).activities || []) {
        if (!a?.id) continue;
        keys.add(`${u.id}_${a.id}`);
        keys.add(chapterActivityKey(chapterName(u), a.id));
        keys.add(a.id);
      }
    }
    return [...keys];
  }

  async function ensureSittingPrep(
    courseId: string,
    c: any,
    ref: FirebaseFirestore.DocumentReference,
    sitting: any,
    unitIds: string[],
    questionIds: string[],
  ): Promise<{ students: Record<string, SittingPrepRecord>; incomplete: boolean }> {
    if (sitting.platformState === 'prepared' || sitting.platformState === 'announced')
      return { students: {}, incomplete: false };
    const startsAt = typeof sitting.startsAt === 'number' ? sitting.startsAt : Date.now();
    const unitIdsKey = [...new Set(unitIds)].sort().join(',');
    const questionIdsKey = [...new Set(questionIds)].sort().join(',');
    const prepRef = ref.collection('prep').doc(sitting.id);
    const cached = await prepRef.get();
    if (cached.exists) {
      const d = cached.data()!;
      if (
        d.prepVersion === PREP_CACHE_VERSION &&
        d.startsAt === startsAt &&
        d.unitIdsKey === unitIdsKey &&
        d.questionIdsKey === questionIdsKey &&
        d.finalized === true &&
        !d.incomplete &&
        d.students
      ) {
        return { students: d.students as Record<string, SittingPrepRecord>, incomplete: false };
      }
    }

    const roster = await classRosterDocs(courseId, c, sitting.classIds);
    const uniqueUnits = [...new Set(unitIds)];
    const uniqueQuestions = [...new Set(questionIds)];
    const allowedActivityIds = allowedActivityKeysForUnits(c.published, uniqueUnits);
    const attemptsByUid = new Map<
      string,
      Array<{ unitId: string; at: number; answers: Array<{ questionId: string; correct: boolean }> }>
    >();
    const cutoffTs = Timestamp.fromMillis(startsAt);
    const pageSize = typeof options?.prepPageSize === 'number' && options.prepPageSize > 0 ? options.prepPageSize : 2000;
    const maxAttemptsPerUnit =
      typeof options?.prepMaxAttempts === 'number' && options.prepMaxAttempts > 0 ? options.prepMaxAttempts : 20000;
    let incomplete = false;

    for (const classId of sitting.classIds as string[]) {
      for (const unitId of uniqueUnits) {
        let fetched = 0;
        let lastDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
        while (fetched < maxAttemptsPerUnit) {
          const take = Math.min(pageSize, maxAttemptsPerUnit - fetched);
          let q = db
            .collection(`courses/${courseId}/attempts`)
            .where('classId', '==', classId)
            .where('unitId', '==', unitId)
            .where('receivedAt', '<', cutoffTs)
            .orderBy('receivedAt', 'desc')
            .limit(take);
          if (lastDoc) q = q.startAfter(lastDoc);
          const snap = await q.get();
          for (const doc of snap.docs) {
            const ad = doc.data();
            if (!ad?.uid) continue;
            const at = tsMs(ad.receivedAt);
            if (!Number.isFinite(at) || at >= startsAt) continue;
            const answers = Array.isArray(ad.answers)
              ? ad.answers
                  .map((x: any) => ({ questionId: String(x?.questionId || ''), correct: Boolean(x?.correct) }))
                  .filter((x: { questionId: string }) => x.questionId)
              : [];
            const arr = attemptsByUid.get(ad.uid) || [];
            arr.push({ unitId: ad.unitId, at, answers });
            attemptsByUid.set(ad.uid, arr);
          }
          fetched += snap.docs.length;
          if (snap.docs.length < take) break;
          lastDoc = snap.docs[snap.docs.length - 1];
          if (fetched >= maxAttemptsPerUnit) {
            const probe = await db
              .collection(`courses/${courseId}/attempts`)
              .where('classId', '==', classId)
              .where('unitId', '==', unitId)
              .where('receivedAt', '<', cutoffTs)
              .orderBy('receivedAt', 'desc')
              .startAfter(lastDoc)
              .limit(1)
              .get();
            if (!probe.empty) incomplete = true;
            break;
          }
        }
      }
    }

    // V1：正式名冊（enrollments）不保證帶 uid；比照 statsRoster 以 email 反查 profiles 取得真實 UID。
    const missingEmails = [
      ...new Set(
        roster
          .filter((r) => !r.uid && typeof r.email === 'string' && r.email.trim())
          .map((r) => String(r.email).trim()),
      ),
    ];
    const byEmail = new Map<string, string>();
    for (let i = 0; i < missingEmails.length; i += 30) {
      const ps = await db.collection('profiles').where('email', 'in', missingEmails.slice(i, i + 30)).get();
      for (const pDoc of ps.docs) {
        const pe = pDoc.data()?.email;
        if (typeof pe === 'string' && pe) {
          byEmail.set(pe, pDoc.id);
          byEmail.set(pe.trim().toLowerCase(), pDoc.id);
        }
      }
    }
    const resolvedUids = roster.map((r) => {
      if (typeof r.uid === 'string' && r.uid) return r.uid;
      if (typeof r.email === 'string' && r.email.trim()) {
        const em = r.email.trim();
        return byEmail.get(em) || byEmail.get(em.toLowerCase()) || '';
      }
      return '';
    });
    const uids = [...new Set(resolvedUids.filter(Boolean))];
    const progressByUid = new Map<string, any>();
    for (let i = 0; i < uids.length; i += 100) {
      const refs = uids.slice(i, i + 100).map((uid) => db.doc(`courses/${courseId}/progress/${uid}`));
      const snaps = refs.length ? await db.getAll(...refs) : [];
      snaps.forEach((s, idx) => {
        if (s.exists) progressByUid.set(uids[i + idx], s.data());
      });
    }

    const students: Record<string, SittingPrepRecord> = {};
    roster.forEach((r, idx) => {
      const realUid = resolvedUids[idx];
      const uid = realUid || `sid:${r.studentId}`;
      const cls = classifyPreExamPractice({
        startsAt,
        unitIds: uniqueUnits,
        questionIds: uniqueQuestions,
        allowedActivityIds,
        attempts: realUid ? attemptsByUid.get(realUid) || [] : [],
        progress: realUid ? progressByUid.get(realUid) || null : null,
      });
      students[r.studentId] = {
        uid,
        studentId: r.studentId,
        name: r.name || '',
        classId: r.classId,
        ...cls,
      };
    });

    const now = nowMs();
    const finalized = !incomplete && now >= startsAt;
    await transaction(async (tx) => {
      const exSnap = await tx.get(ref);
      if (!exSnap.exists) return;
      const curExam = exSnap.data()!;
      const curSitting = (curExam.sittings || []).find((s: any) => s.id === sitting.id);
      if (!curSitting) return;
      if (curSitting.platformState === 'prepared' || curSitting.platformState === 'announced') return;
      const curStartsAt = typeof curSitting.startsAt === 'number' ? curSitting.startsAt : startsAt;
      const curUnitIds = [...new Set((curExam.items || []).map((it: ZItem) => it.unitId))].sort().join(',');
      const curQuestionIds = [...new Set((curExam.items || []).map((it: ZItem) => it.questionId))].sort().join(',');
      if (curStartsAt !== startsAt || curUnitIds !== unitIdsKey || curQuestionIds !== questionIdsKey) return;
      tx.set(prepRef, {
        prepVersion: PREP_CACHE_VERSION,
        startsAt,
        unitIdsKey,
        questionIdsKey,
        finalized,
        incomplete,
        computedAt: now,
        students,
      });
    });
    return { students, incomplete };
  }

  async function ensureSittingAnalysis(
    ref: FirebaseFirestore.DocumentReference,
    sitting: any,
    maskedView: ZExamView,
    maskedKey: string,
    resultsForSitting: ZResult[],
  ) {
    const rev = sitting.results?.revision || 0;
    const gen = sitting.results?.gen || '';
    const analysisRef = ref.collection('analysis').doc(sitting.id);
    if (gen) {
      const cached = await analysisRef.get();
      if (cached.exists) {
        const d = cached.data()!;
        if (
          d.analysisVersion === ANALYSIS_CACHE_VERSION &&
          d.revision === rev &&
          d.gen === gen &&
          d.maskedKey === maskedKey &&
          d.analysis
        ) {
          return d.analysis;
        }
      }
    }
    const analysis = analyzeExam(maskedView, resultsForSitting);
    if (gen) {
      await transaction(async (tx) => {
        const exSnap = await tx.get(ref);
        if (!exSnap.exists) return;
        const curSitting = (exSnap.data()?.sittings || []).find((s: any) => s.id === sitting.id);
        if (!curSitting?.results || curSitting.results.revision !== rev || curSitting.results.gen !== gen) return;
        tx.set(analysisRef, {
          revision: rev,
          gen,
          analysisVersion: ANALYSIS_CACHE_VERSION,
          maskedKey,
          analysis,
          computedAt: Date.now(),
        });
      });
    }
    return analysis;
  }

  async function sittingMoods(courseId: string, examId: string, sittingId: string) {
    const snap = await moodResponsesCol(courseId, examId, sittingId).get();
    const byUid = new Map<string, { uid: string; studentId: string; classId: string; mood: MoodCode; submittedAt: number | null }>();
    const byStudentId = new Map<string, MoodCode>();
    const submittedAtByStudentId = new Map<string, number | null>();
    const classIdByStudentId = new Map<string, string>();
    for (const d of snap.docs) {
      const x = d.data();
      if (MOOD_CODES.includes(x.mood)) {
        const subAt = typeof x.submittedAt === 'number' && Number.isFinite(x.submittedAt) ? x.submittedAt : null;
        byUid.set(d.id, { uid: d.id, studentId: x.studentId || '', classId: x.classId || '', mood: x.mood, submittedAt: subAt });
        if (x.studentId) {
          byStudentId.set(x.studentId, x.mood);
          submittedAtByStudentId.set(x.studentId, subAt);
          if (x.classId) classIdByStudentId.set(x.studentId, x.classId);
        }
      }
    }
    return { byUid, byStudentId, submittedAtByStudentId, classIdByStudentId };
  }

  async function courseResearchSalt(courseId: string): Promise<string> {
    return transaction(async (tx) => {
      const root = db.doc(`courses/${courseId}`);
      const doc = await tx.get(root);
      const stored = doc.data()?.reflectionSalt;
      if (stored) return stored as string;
      const next = randomUUID();
      tx.set(root, { reflectionSalt: next }, { merge: true });
      return next;
    });
  }

  /** 讀取平台場次中被教師標記〔不在場〕（成績不採計）的學號集合；每場最多 1 次讀取。 */
  async function platformAbsentMap(courseId: string, sittings: any[]): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    const platformSittings = sittings.filter((s: any) => s?.platformState);
    if (!platformSittings.length) return out;
    const refs = platformSittings.map((s: any) => db.doc(`courses/${courseId}/platformQuizzes/${s.id}`));
    const snaps = await db.getAll(...refs);
    snaps.forEach((snap, i) => {
      const absentIds = (snap.data() as QuizControl | undefined)?.presence?.absentIds;
      if (absentIds?.length) out.set(platformSittings[i].id, new Set(absentIds));
    });
    return out;
  }

  // ---------- 報表 ----------
  async function sittingResults(ref: FirebaseFirestore.DocumentReference, s: any) {
    if (!s?.results) return new Map<string, ZResult>();
    const query = ref.collection('results').where('sittingId', '==', s.id).where('gen', '==', s.results.gen);
    const snap = await query.get();
    if (s.platformState) {
      const current = (await ref.get()).data()?.sittings?.find((row: any) => row.id === s.id);
      if (current?.results?.gen !== s.results.gen) fail('成績已更新，請重新整理報表');
    }
    return new Map(snap.docs.map((d) => {
      const x = d.data();
      return [x.studentId, {
        classId: x.classId, answers: x.answers, correct: x.correct, score: x.score,
        ...(x.makeup ? { makeup: x.makeup } : {}), ...(x.blankStart ? { blankStart: true } : {}),
        ...(x.extendedSeconds ? { extendedSeconds: x.extendedSeconds } : {}),
      } satisfies ZResult];
    }));
  }
  const zuvioReport = onCall('zuvioReport', options, async (req) => {
    const { c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingIds', 'classId', 'threshold'], '請求');
    const examId = examIdOf(req.data.examId);
    const ids = req.data.sittingIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10) bad('請選 1–10 個場次');
    ids.forEach(examIdOf);
    if (req.data.classId !== undefined && (typeof req.data.classId !== 'string' || !safeCode(req.data.classId))) bad('班級格式錯誤');
    const threshold = req.data.threshold === undefined ? 80 : req.data.threshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) bad('門檻需為 0–100');
    const ref = examRef(courseId, examId);
    const snap = await ref.get();
    if (!snap.exists) fail('找不到考卷');
    const e = snap.data()!;
    const rawSittings = ids.map((id: string) => (e.sittings || []).find((s: any) => s.id === id));
    if (rawSittings.some((s: any) => !s)) fail('找不到場次');
    if (req.data.classId && !rawSittings.some((s: any) => s.classIds.includes(req.data.classId))) bad('班級不在所選場次範圍');
    const sittings = [...rawSittings].sort(
      (a: any, b: any) => (a.startsAt || 0) - (b.startsAt || 0) || (a.date || '').localeCompare(b.date || ''),
    );
    const maskedSet = await protectedIds(courseId, c);
    const { view, masked } = await buildView(courseId, e, maskedSet);
    const maskedView = maskView(view, masked);
    const maskedKey = sha([...masked].sort().join(','));
    const rawMaps = await Promise.all(sittings.map((s: any) => sittingResults(ref, s)));
    const absentBySitting = await platformAbsentMap(courseId, sittings);
    // 試題分析不排除未到場學生；統計、平均、分布、情緒與考前分析均排除不在場者（規格第 5 之二節）。
    const allForAnalysis = rawMaps.flatMap((m) => [...m.values()]).filter((r) => !req.data.classId || r.classId === req.data.classId);
    let excludedByPresenceCount = 0;
    const maps = sittings.map((s: any, idx: number) => {
      const absent = absentBySitting.get(s.id);
      if (!absent?.size) return rawMaps[idx];
      const filtered = new Map<string, ZResult>();
      for (const [studentId, row] of rawMaps[idx]) {
        if (absent.has(studentId)) {
          if (!req.data.classId || row.classId === req.data.classId) excludedByPresenceCount++;
          continue;
        }
        filtered.set(studentId, row);
      }
      return filtered;
    });
    const all = maps.flatMap((m) => [...m.values()]).filter((r) => !req.data.classId || r.classId === req.data.classId);
    const titles = new Map((c.published?.units || []).map((u: Unit) => [u.id, u.title]));
    const report = examReport(maskedView, all, (u) => (titles.get(u) as string) || importUnitTitle(u));
    const platform = e.answerMode === 'platform';
    if (platform && (sittings.some((s: any) => s.classIds.length !== 1 || s.classIds[0] !== sittings[0].classIds[0]) ||
      (req.data.classId && req.data.classId !== sittings[0].classIds[0]))) bad('請選同一班級的場次');
    const reportMaps = req.data.classId ? maps.map((map) => new Map([...map].filter(([, row]) => row.classId === req.data.classId))) : maps;
    const compare = ids.length === 2 ? compareSittings(view, reportMaps[0], reportMaps[1]) : null;
    const platformStats = platform
      ? platformScoreDistribution(all.map((row) => row.score), view.items.length * view.score)
      : undefined;
    if (!c.features?.zuvioMood && !platform) return { report, compare, moodEnabled: false };

    const analysis =
      sittings.length === 1 && !req.data.classId
        ? await ensureSittingAnalysis(ref, sittings[0], maskedView, maskedKey, allForAnalysis)
        : analyzeExam(maskedView, allForAnalysis);
    const presenceMeta = excludedByPresenceCount > 0 ? { excludedByPresenceCount, analysisIncludesAbsent: true } : {};
    if (!c.features?.zuvioMood)
      return { report, compare, moodEnabled: false, analysis, ...(platformStats ? { platformStats } : {}), ...presenceMeta };
    const unitIds = [...new Set((e.items || []).map((it: ZItem) => it.unitId))] as string[];
    const questionIds = (e.items || []).map((it: ZItem) => it.questionId) as string[];
    const [prepResList, moodList] = await Promise.all([
      Promise.all(sittings.map((s: any) => ensureSittingPrep(courseId, c, ref, s, unitIds, questionIds))),
      Promise.all(sittings.map((s: any) => sittingMoods(courseId, examId, s.id))),
    ]);
    const prepList = prepResList.map((r) => r.students);
    const preExamIncomplete = prepResList.some((r) => r.incomplete);

    const itemCount = maskedView.items.length;
    const maxScore = itemCount * (maskedView.score || 1);
    const preExamCounts: Record<PreExamStatus, number> = { passed: 0, practiced: 0, infographic_only: 0, none: 0 };
    const moodPairs: Array<{
      uid: string;
      mood?: MoodCode;
      score: number | null;
      correct: number | null;
      percentage: number | null;
      hasResult: boolean;
      answers: Record<string, string>;
    }> = [];
    const preExamRows: Array<{
      answers: Record<string, string>;
      percentage: number | null;
      hasResult: boolean;
      coverage: number;
      itemStatuses: Record<string, ItemPreExamStatus>;
    }> = [];
    let laterPairs: typeof moodPairs | undefined;

    sittings.forEach((_s: any, idx: number) => {
      const resMap = maps[idx];
      const prepMap = prepList[idx];
      const { byStudentId, classIdByStudentId } = moodList[idx];

      for (const rec of Object.values(prepMap)) {
        if (req.data.classId && rec.classId !== req.data.classId) continue;
        preExamCounts[rec.status]++;
      }

      const allStudentIds = new Set<string>([...resMap.keys(), ...byStudentId.keys(), ...Object.keys(prepMap)]);
      const curSittingMoodPairs: typeof moodPairs = [];

      for (const studentId of allStudentIds) {
        const res = resMap.get(studentId);
        const prep = prepMap[studentId];
        const mood = byStudentId.get(studentId);
        const classId = res?.classId || classIdByStudentId.get(studentId) || prep?.classId || '';
        if (req.data.classId && classId !== req.data.classId) continue;

        const hasResult = Boolean(res);
        const pct = res ? calcScorePercentage(res.correct, itemCount, res.score, maxScore) : null;

        if (res || mood) {
          const pair = {
            uid: studentId,
            mood,
            score: res?.score ?? null,
            correct: res?.correct ?? null,
            percentage: pct,
            hasResult,
            answers: res?.answers || {},
          };
          moodPairs.push(pair);
          curSittingMoodPairs.push(pair);
        }

        if (res || prep) {
          preExamRows.push({
            answers: res?.answers || {},
            percentage: pct,
            hasResult,
            coverage: prep?.coverage ?? 0,
            itemStatuses: prep?.itemStatuses || {},
          });
        }
      }
      if (sittings.length === 2 && idx === 1) {
        laterPairs = curSittingMoodPairs;
      }
    });

    let prevMoods: Record<string, MoodCode> | undefined;
    if (sittings.length === 2) {
      prevMoods = {};
      for (const [studentId, m] of moodList[0].byStudentId.entries()) {
        if (req.data.classId) {
          const rec = prepList[0][studentId];
          const res = maps[0].get(studentId);
          const cl = res?.classId || moodList[0].classIdByStudentId.get(studentId) || rec?.classId;
          if (cl && cl !== req.data.classId) continue;
        }
        prevMoods[studentId] = m;
      }
    }
    const moodSummary = summarizeMoodResults(maskedView, moodPairs, threshold, prevMoods, laterPairs);
    const preExamDetail = summarizePreExamReport(maskedView, preExamRows);
    return { report, compare, moodEnabled: true, analysis, moodSummary, preExamCounts, preExamDetail, preExamIncomplete, ...(platformStats ? { platformStats } : {}), ...presenceMeta };
  });

  const zuvioCareList = onCall('zuvioCareList', options, async (req) => {
    const { c, courseId } = await moodTeacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingId', 'classId', 'threshold'], '請求');
    const examId = examIdOf(req.data.examId);
    const sittingId = examIdOf(req.data.sittingId);
    if (req.data.classId !== undefined && (typeof req.data.classId !== 'string' || !safeCode(req.data.classId))) bad('班級格式錯誤');
    const threshold = req.data.threshold === undefined ? 80 : req.data.threshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) bad('門檻需為 0–100');
    const ref = examRef(courseId, examId);
    const snap = await ref.get();
    if (!snap.exists) fail('找不到考卷');
    const e = snap.data()!;
    const targetSitting = (e.sittings || []).find((s: any) => s.id === sittingId);
    if (!targetSitting) fail('找不到場次');

    const unitIds = [...new Set((e.items || []).map((it: ZItem) => it.unitId))] as string[];
    const questionIds = (e.items || []).map((it: ZItem) => it.questionId) as string[];
    const targetItemCount = (e.items || []).length;
    const targetMaxScore = targetItemCount * (e.score || 1);

    const [curRes, curPrepRes, curMoodObj, allExamsSnap, curAbsentMap] = await Promise.all([
      sittingResults(ref, targetSitting),
      ensureSittingPrep(courseId, c, ref, targetSitting, unitIds, questionIds),
      sittingMoods(courseId, examId, sittingId),
      db.collection(`courses/${courseId}/zuvioExams`).get(),
      platformAbsentMap(courseId, [targetSitting]),
    ]);
    const curAbsent = curAbsentMap.get(sittingId);
    const curPrep = curPrepRes.students;
    const preExamIncomplete = curPrepRes.incomplete;

    const targetStart = typeof targetSitting.startsAt === 'number' ? targetSitting.startsAt : Date.now();
    const candidateSittings: Array<{
      examId: string;
      examRef: FirebaseFirestore.DocumentReference;
      exam: any;
      sitting: any;
      startsAt: number;
    }> = [];
    for (const d of allExamsSnap.docs) {
      const ex = d.data();
      if (ex?.archived) continue;
      for (const s of ex.sittings || []) {
        if (d.id === examId && s.id === sittingId) continue;
        const stAt = typeof s.startsAt === 'number' ? s.startsAt : 0;
        if (stAt > targetStart) continue;
        if (stAt === targetStart && (s.date || '') > (targetSitting.date || '')) continue;
        candidateSittings.push({ examId: d.id, examRef: d.ref, exam: ex, sitting: s, startsAt: stAt });
      }
    }
    candidateSittings.sort(
      (a, b) => b.startsAt - a.startsAt || (b.sitting.date || '').localeCompare(a.sitting.date || ''),
    );

    const targetClasses: string[] = req.data.classId
      ? [req.data.classId]
      : [...new Set((targetSitting.classIds || []) as string[])];
    const neededMap = new Map<string, (typeof candidateSittings)[number]>();
    for (const cl of targetClasses) {
      let picked = 0;
      for (const cs of candidateSittings) {
        if (!(cs.sitting.classIds || []).includes(cl)) continue;
        neededMap.set(`${cs.examId}:${cs.sitting.id}`, cs);
        picked++;
        if (picked >= 2) break;
      }
    }
    const bySittingDesc = (a: (typeof candidateSittings)[number], b: (typeof candidateSittings)[number]) =>
      b.startsAt - a.startsAt || (b.sitting.date || '').localeCompare(a.sitting.date || '');
    const neededHistory = [...neededMap.values()].sort(bySittingDesc);

    const histData: Array<{
      cs: (typeof candidateSittings)[number];
      resMap: Map<string, ZResult>;
      absentSet?: Set<string>;
      moodMap: Map<string, MoodCode>;
      hItemCount: number;
      hMaxScore: number;
    }> = [];
    for (let i = 0; i < neededHistory.length; i += 10) {
      const batch = await Promise.all(
        neededHistory.slice(i, i + 10).map(async (cs) => {
          const [resMap, moodObj, histAbsentMap] = await Promise.all([
            sittingResults(cs.examRef, cs.sitting),
            sittingMoods(courseId, cs.examId, cs.sitting.id),
            platformAbsentMap(courseId, [cs.sitting]),
          ]);
          const hItemCount = (cs.exam.items || []).length;
          const hMaxScore = hItemCount * (cs.exam.score || 1);
          return { cs, resMap, absentSet: histAbsentMap.get(cs.sitting.id), moodMap: moodObj.byStudentId, hItemCount, hMaxScore };
        }),
      );
      histData.push(...batch);
    }
    histData.sort((a, b) => bySittingDesc(a.cs, b.cs));

    const inputs = Object.values(curPrep)
      .filter((rec) => !req.data.classId || rec.classId === req.data.classId)
      .map((rec) => {
        const isPresenceAbsent = curAbsent?.has(rec.studentId) === true;
        const res = isPresenceAbsent ? undefined : curRes.get(rec.studentId);
        const pct = res ? calcScorePercentage(res.correct, targetItemCount, res.score, targetMaxScore) : null;
        const eligibleHist = histData
          .filter((h) => (h.cs.sitting.classIds || []).includes(rec.classId))
          .slice(0, 2);
        return {
          uid: rec.uid,
          studentId: rec.studentId,
          name: rec.name,
          classId: rec.classId,
          score: res?.score ?? null,
          percentage: pct,
          mood: curMoodObj.byStudentId.get(rec.studentId) ?? null,
          preExamStatus: rec.status,
          practicedItemCount: rec.practicedItemCount,
          coverage: rec.coverage,
          hasWrongInExam: res ? res.correct < targetItemCount : false,
          preExamIncomplete,
          ...(isPresenceAbsent ? { presenceAbsent: true } : {}),
          ...(res?.makeup ? { makeup: res.makeup } : {}),
          recentHistory: eligibleHist.map((h) => {
            const hRes = h.absentSet?.has(rec.studentId) ? undefined : h.resMap.get(rec.studentId);
            const hPct = hRes ? calcScorePercentage(hRes.correct, h.hItemCount, hRes.score, h.hMaxScore) : null;
            return {
              score: hRes?.score ?? null,
              percentage: hPct,
              mood: h.moodMap.get(rec.studentId) ?? null,
              preExamStatus: 'none' as PreExamStatus,
            };
          }),
        };
      });

    return { entries: buildCareList(inputs, threshold), threshold, preExamIncomplete };
  });

  const zuvioExportCsv = onCall('zuvioExportCsv', options, async (req) => {
    const { c, courseId } = await teacher(req);
    obj(req.data, ['courseId', 'examId', 'sittingIds', 'classId', 'kind'], '請求');
    const examId = examIdOf(req.data.examId);
    const ids = req.data.sittingIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10) bad('請選 1–10 個場次');
    ids.forEach(examIdOf);
    if (req.data.classId !== undefined && (typeof req.data.classId !== 'string' || !safeCode(req.data.classId))) bad('班級格式錯誤');
    const kind = req.data.kind;
    if (!['itemAnalysis', 'researchAnon', 'researchNamed'].includes(kind)) bad('匯出類型無效');
    const ref = examRef(courseId, examId);
    const snap = await ref.get();
    if (!snap.exists) fail('找不到考卷');
    const e = snap.data()!;
    const sittings = ids.map((id: string) => (e.sittings || []).find((s: any) => s.id === id));
    if (sittings.some((s: any) => !s)) fail('找不到場次');
    const platform = e.answerMode === 'platform';
    if (!c.features?.zuvioMood && (!platform || kind !== 'itemAnalysis'))
      throw new HttpsError('permission-denied', '此課程尚未開放此功能');
    if (platform && (sittings.some((s: any) => s.classIds.length !== 1 || s.classIds[0] !== sittings[0].classIds[0]) ||
      (req.data.classId && req.data.classId !== sittings[0].classIds[0]))) bad('請選同一班級的場次');
    const { view, masked } = await buildView(courseId, e, await protectedIds(courseId, c));
    const maskedView = maskView(view, masked);
    const maskedKey = sha([...masked].sort().join(','));
    const maps = await Promise.all(sittings.map((s: any) => sittingResults(ref, s)));
    const absentBySitting = await platformAbsentMap(courseId, sittings);
    const all = maps.flatMap((m) => [...m.values()]).filter((r) => !req.data.classId || r.classId === req.data.classId);

    if (kind === 'itemAnalysis') {
      const analysis =
        sittings.length === 1 && !req.data.classId
          ? await ensureSittingAnalysis(ref, sittings[0], maskedView, maskedKey, all)
          : analyzeExam(maskedView, all);
      return {
        filename: `${e.title}-試題分析.csv`,
        csv: itemAnalysisCsv(e.title, analysis),
      };
    }

    const deidentified = kind === 'researchAnon';
    const salt = deidentified ? await courseResearchSalt(courseId) : '';
    const unitIds = [...new Set((e.items || []).map((it: ZItem) => it.unitId))] as string[];
    const questionIds = (e.items || []).map((it: ZItem) => it.questionId) as string[];
    const [prepResList, moodList] = await Promise.all([
      Promise.all(sittings.map((s: any) => ensureSittingPrep(courseId, c, ref, s, unitIds, questionIds))),
      Promise.all(sittings.map((s: any) => sittingMoods(courseId, examId, s.id))),
    ]);
    if (prepResList.some((r) => r.incomplete)) {
      fail('部分單元作答紀錄超過單次查詢上限，考前練習資料不完整，暫停匯出研究 CSV');
    }
    const prepList = prepResList.map((r) => r.students);

    const itemCount = maskedView.items.length;
    const maxScore = itemCount * (maskedView.score || 1);
    const rows = sittings.flatMap((s: any, idx: number) => {
      const resMap = maps[idx];
      const absentSet = absentBySitting.get(s.id);
      const prepMap = prepList[idx];
      const moodMap = moodList[idx].byStudentId;
      const subAtMap = moodList[idx].submittedAtByStudentId;
      const allStudentIds = new Set([...Object.keys(prepMap), ...resMap.keys()]);
      return [...allStudentIds]
        .map((studentId) => {
          const prep = prepMap[studentId];
          const rawRes = resMap.get(studentId);
          const isAbsent = absentSet?.has(studentId) === true;
          const res = isAbsent ? undefined : rawRes;
          const classId = rawRes?.classId || prep?.classId || '';
          if (req.data.classId && classId !== req.data.classId) return null;
          return {
            ...(deidentified
              ? { researchId: createHmac('sha256', salt).update(JSON.stringify([courseId, studentId])).digest('hex') }
              : { studentId, name: prep?.name || '' }),
            classId,
            sittingLabel: s.label,
            startsAt: typeof s.startsAt === 'number' ? s.startsAt : null,
            mood: moodMap.get(studentId) ?? null,
            moodSubmittedAt: subAtMap.get(studentId) ?? null,
            preExamStatus: prep?.status || 'none',
            coverage: prep?.coverage ?? 0,
            passedUnits: prep?.passedUnits ?? false,
            completedActivities: prep?.completedActivities ?? false,
            score: res?.score ?? null,
            percentage: res ? calcScorePercentage(res.correct, itemCount, res.score, maxScore) : null,
            correct: res?.correct ?? null,
            answers: res?.answers || {},
            itemPreExam: prep?.itemStatuses || {},
            ...(res?.makeup ? { makeup: res.makeup } : {}),
            ...(isAbsent ? { presenceAbsent: true } : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
    });

    return {
      filename: deidentified ? `${e.title}-研究資料-去識別.csv` : `${e.title}-研究資料-含個資.csv`,
      csv: researchCsv(maskedView, rows, deidentified),
    };
  });

  return {
    ...centerOf().callables,
    ...createQuizPresenceHandlers(db, access, options, deps),
    ...createPlatformQuizHandlers(db, access, options, {
      async paper(courseId, exam, course) {
        const { view, explanations, masked } = await buildView(courseId, exam, await protectedIds(courseId, course));
        if (masked.length) fail('考卷含已列為正式測驗保留的題目，請改用其他考卷');
        return { ...view, explanations };
      },
      async roster(courseId, c, classes) {
        return (await classRosterDocs(courseId, c, classes)).map(({ studentId, name, classId, email }) =>
          ({ studentId, name, classId, email }));
      },
      prep: ensureSittingPrep,
      analysis: (paper, results, revision, gen, now) => ({
        revision, gen, analysisVersion: ANALYSIS_CACHE_VERSION, maskedKey: sha(''),
        analysis: analyzeExam(paper, results), computedAt: now,
      }),
      cleanup: (ref, sittingId, revision) => cleanup(ref.collection('results'), sittingId, revision),
    }, { presenceTimeoutMs: deps.presenceTimeoutMs, recomputePresence: deps.recomputePresence }),
    zuvioPool,
    zuvioCreateExam,
    zuvioListExams,
    zuvioClassDirectory,
    zuvioGetExam,
    zuvioExamImage,
    zuvioArchiveExam,
    zuvioCreateSitting,
    zuvioIssueBatchToken,
    zuvioCreateSittingBatch,
    zuvioAddExamClasses,
    zuvioDeleteSitting,
    zuvioDeleteExam,
    zuvioUpdateSittingStart,
    zuvioImportResults,
    zuvioDeleteResults,
    zuvioReport,
    zuvioOpenMood,
    zuvioCloseMood,
    zuvioGetMoodLive,
    zuvioDeleteMood,
    zuvioGetActiveMood,
    zuvioSubmitMood,
    zuvioCareList,
    zuvioExportCsv,
  };
}
