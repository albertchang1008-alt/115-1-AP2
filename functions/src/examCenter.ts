import type { Firestore, DocumentReference } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { onCall } from './callable';
import { safeCode } from '../../shared/model';
import type { ZExamView } from '../../shared/zuvio';
import { importUnitTitle } from '../../shared/examImport';
import { itemAnalysisMatrix } from '../../shared/zuvioExt';
import {
  absentAllDay, applySittingResults, emptySummary, removeSitting, type ClassSummary, type ExportPayload, type ExportResult, type ExportSitting,
  type ResultRow, type SummarySitting,
} from '../../shared/examCenter';
import {
  PRESENCE_LABELS, PRESENCE_MARK_LABELS, actualExamDate,
  type QuizPresenceControl, type QuizPresenceDetail,
} from '../../shared/quizPresence';

type Teacher = (req: any) => Promise<{ c: any; courseId: string; p: any }>;
type Deps = {
  teacher: Teacher;
  examRef(courseId: string, examId: string): DocumentReference;
  buildView(courseId: string, e: any, guard: Set<string>): Promise<{ view: ZExamView }>;
  classRoster(courseId: string, c: any, classIds: string[]): Promise<any[]>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_EXPORT_SITTINGS = 40;
function bad(m: string): never { throw new HttpsError('invalid-argument', m); }
function fail(m: string): never { throw new HttpsError('failed-precondition', m); }

/** 試務中心：成績總表、重建、班級匯出（教師限定）。補考開場在 platformQuiz.ts 的 examCenterMakeup。 */
export function createExamCenterHandlers(db: Firestore, options: any, deps: Deps) {
  const summaryRef = (courseId: string, classId: string) => db.doc(`courses/${courseId}/examCenter/summary_${classId}`);
  const classOf = (c: any, v: unknown) => {
    if (typeof v !== 'string' || !safeCode(v)) bad('班級格式錯誤');
    if (!(c.published?.classIds || []).includes(v)) fail('班級不在發布名冊');
    return v as string;
  };
  const className = (c: any, classId: string) => c.published?.classNames?.[classId] || classId;

  /** 讀該班一份摘要（1 次讀取）。 */
  const examCenterSummary = onCall('examCenterSummary', options, async (req) => {
    const { c, courseId } = await deps.teacher(req);
    const classId = classOf(c, req.data.classId);
    const snap = await summaryRef(courseId, classId).get();
    return { summary: (snap.data() as ClassSummary | undefined) || emptySummary(classId), className: className(c, classId), serverAt: Date.now() };
  });

  async function currentRows(ref: DocumentReference, s: any) {
    const snap = await ref.collection('results').where('sittingId', '==', s.id).where('gen', '==', s.results.gen).get();
    return snap.docs.map((d) => d.data());
  }

  /** 舊資料的補考列沒有開始／交卷時間時，從作答紀錄補（只讀補考的人）。 */
  async function fillMakeupTimes(courseId: string, sittingId: string, rows: any[]) {
    const missing = rows.filter((r) => r.makeup && !r.startedAt);
    if (!missing.length) return;
    const quiz = db.doc(`courses/${courseId}/platformQuizzes/${sittingId}`);
    const sessions = await db.getAll(...missing.map((r) => quiz.collection('sessions').doc(r.studentId)));
    sessions.forEach((snap, i) => {
      const x = snap.data();
      if (x?.startedAt) missing[i].startedAt = x.startedAt;
      if (x?.submittedAt && !missing[i].submittedAt) missing[i].submittedAt = x.submittedAt;
    });
  }

  /** 從各場成績重建該班摘要並保存學生名單（第一次使用或名冊有變動時按〔重新整理〕）。 */
  const examCenterRebuild = onCall('examCenterRebuild', { ...options, timeoutSeconds: 120 }, async (req) => {
    const { c, courseId } = await deps.teacher(req);
    const classId = classOf(c, req.data.classId);
    const [roster, exams, prior] = await Promise.all([
      deps.classRoster(courseId, c, [classId]),
      db.collection(`courses/${courseId}/zuvioExams`).get(),
      summaryRef(courseId, classId).get(),
    ]);
    const now = Date.now();
    const keepPending: ClassSummary['pending'] = {};
    const priorSummary = prior.data() as ClassSummary | undefined;
    let summary: ClassSummary = emptySummary(classId);
    for (const doc of exams.docs) {
      const e = doc.data();
      for (const s of e.sittings || []) {
        if (!(s.classIds || []).includes(classId)) continue;
        const open = e.answerMode === 'platform' && ['announced', 'open', 'closing'].includes(s.platformState);
        if (open) {
          for (const [sid, map] of Object.entries(priorSummary?.pending || {}))
            if (map[s.id]) (keepPending[sid] ??= {})[s.id] = map[s.id];
        }
        if (!s.results?.gen) continue;
        const rows = (await currentRows(doc.ref, s)).filter((r) => !r.classId || r.classId === classId);
        let presence: QuizPresenceControl | undefined;
        if (e.answerMode === 'platform') {
          await fillMakeupTimes(courseId, s.id, rows);
          presence = (await db.doc(`courses/${courseId}/platformQuizzes/${s.id}`).get()).data()?.presence;
        }
        const openedAt = e.answerMode === 'platform' ? (presence?.openedAt || s.startsAt || 0) : (s.startsAt || 0);
        const meta: SummarySitting = {
          examId: doc.id, title: e.title || '', label: s.label || '',
          date: e.answerMode === 'platform' ? actualExamDate(openedAt, s.date || '') : (s.date || ''),
          startsAt: openedAt,
          max: (e.score || 0) * (e.items || []).length, mode: e.answerMode === 'platform' ? 'platform' : 'zuvio',
        };
        summary = applySittingResults(summary, classId, s.id, meta, rows as ResultRow[], now, presence ? {
          absentIds: presence.absentIds || [], pendingIds: presence.pendingIds || [],
        } : undefined);
      }
    }
    summary.pending = keepPending;
    if (c.features?.attendance === true) summary.dayAbsent = await dayAbsence(courseId, classId, summary);
    summary.students = Object.fromEntries(roster.map((r) => [r.studentId, r.name || '']));
    summary.updatedAt = now;
    await summaryRef(courseId, classId).set(summary);
    return { summary, className: className(c, classId) };
  });

  /** 每個考試日期：該班當天已結束的點名節次中，每一節都缺席的學生（重建時才算，平常打開總表不讀點名）。 */
  async function dayAbsence(courseId: string, classId: string, summary: ClassSummary) {
    const out: Record<string, string[]> = {};
    const dates = [...new Set(Object.values(summary.sittings).map((s) => s.date).filter(Boolean))];
    for (const date of dates) {
      const sessions = (await db.collection(`courses/${courseId}/attendance`).where('date', '==', date).get()).docs
        .filter((d) => {
          const s = d.data();
          return s.kind === 'roll' && s.status === 'closed' && !s.deletedAt && (s.classIds || []).includes(classId);
        });
      const records = await Promise.all(sessions.map(async (d) =>
        (await d.ref.collection('records').where('classId', '==', classId).get()).docs.map((r) => r.data() as { studentId: string; status: string })));
      out[date] = absentAllDay(records);
    }
    return out;
  }

  /** 班級多場一次匯出：每班一次呼叫，前端組成 Excel（一班一檔）。 */
  const examCenterExport = onCall('examCenterExport', { ...options, timeoutSeconds: 120 }, async (req) => {
    const { c, courseId, p } = await deps.teacher(req);
    const classId = classOf(c, req.data.classId);
    const picks = req.data.sittings;
    if (!Array.isArray(picks) || !picks.length || picks.length > MAX_EXPORT_SITTINGS)
      bad(`請選 1–${MAX_EXPORT_SITTINGS} 場；超過請分次匯出`);
    for (const x of picks) if (!x || !UUID.test(x.examId) || !UUID.test(x.sittingId)) bad('場次格式錯誤');
    const withAnalysis = req.data.analysis === true;
    const unitTitle = new Map((c.published?.units || []).map((u: any) => [u.id, u.title || u.id]));
    const roster = await deps.classRoster(courseId, c, [classId]);
    const byExam = new Map<string, string[]>();
    for (const x of picks) byExam.set(x.examId, [...(byExam.get(x.examId) || []), x.sittingId]);
    const sittings: ExportSitting[] = [];
    const results: ExportResult[] = [];
    const analysis: NonNullable<ExportPayload['analysis']> = {};
    for (const [examId, sittingIds] of byExam) {
      const ref = deps.examRef(courseId, examId);
      const snap = await ref.get();
      if (!snap.exists) fail('找不到考卷');
      const e = snap.data()!;
      const { view } = await deps.buildView(courseId, e, new Set());
      const items = view.items.map((it) => ({ questionId: it.questionId, answer: it.answer, unit: String(unitTitle.get(it.unitId) || importUnitTitle(it.unitId)) }));
      for (const sittingId of sittingIds) {
        const s = (e.sittings || []).find((x: any) => x.id === sittingId);
        if (!s || !(s.classIds || []).includes(classId)) fail('場次不屬於這個班級');
        const isPlatform = e.answerMode === 'platform';
        const presenceDetail = isPlatform
          ? ((await db.doc(`courses/${courseId}/platformQuizzes/${s.id}/presence/current`).get()).data() as QuizPresenceDetail | undefined)
          : undefined;
        const sittingDate = isPlatform
          ? actualExamDate(presenceDetail?.openedAt || s.startsAt, s.date || '')
          : (s.date || '');
        sittings.push({
          id: s.id, examId, title: e.title || '', label: s.label || '', date: sittingDate,
          mode: isPlatform ? 'platform' : 'zuvio', max: (e.score || 0) * items.length, items,
        });
        if (!s.results?.gen) continue;
        const rows = (await currentRows(ref, s)).filter((r) => !r.classId || r.classId === classId);
        if (isPlatform) await fillMakeupTimes(courseId, s.id, rows);
        for (const r of rows) {
          const pRow = presenceDetail?.rows?.[r.studentId];
          const isAbsent = pRow?.mark === 'absent';
          results.push({
            sittingId: s.id, studentId: r.studentId, score: r.score, correct: r.correct, answers: r.answers || {},
            ...(r.makeup ? { makeup: r.makeup } : {}), ...(r.startedAt ? { startedAt: r.startedAt } : {}),
            ...(r.submittedAt ? { submittedAt: r.submittedAt } : {}), ...(r.extendedSeconds ? { extendedSeconds: r.extendedSeconds } : {}),
            ...(r.blankStart ? { blankStart: true } : {}), ...(typeof r.leaves === 'number' ? { leaves: r.leaves } : {}),
            ...(typeof r.multiWindow === 'number' ? { multiWindow: r.multiWindow } : {}),
            ...(pRow ? {
              rawScore: r.score,
              ...(isAbsent ? { presenceAbsent: true } : {}),
              signinStatus: PRESENCE_LABELS[pRow.result] || '',
              ...(pRow.mark ? { presenceMark: PRESENCE_MARK_LABELS[pRow.mark] } : {}),
              ...(pRow.note ? { presenceNote: pRow.note } : {}),
            } : {}),
          });
        }
        if (withAnalysis) {
          const cached = (await ref.collection('analysis').doc(s.id).get()).data();
          if (cached?.analysis && cached.gen === s.results.gen)
            analysis[s.id] = { rows: itemAnalysisMatrix(e.title || '', cached.analysis).map((r) => r.map((x) => (x == null ? '' : x))) };
        }
      }
    }
    sittings.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    await db.collection(`courses/${courseId}/auditLog`).doc().set({
      type: 'examCenterExport', at: Date.now(), uid: p.uid, classId, sittings: sittings.length, named: true, analysis: withAnalysis,
    });
    const payload: ExportPayload = {
      courseId, classId, className: className(c, classId),
      students: roster.map((r) => ({ studentId: r.studentId, name: r.name || '' })).sort((a, b) => a.studentId.localeCompare(b.studentId)),
      sittings, results, ...(withAnalysis ? { analysis } : {}),
    };
    return payload;
  });

  /**
   * Zuvio 匯入成績、刪除成績、刪除場次或考卷後，同步該場所屬各班的摘要（平台小考由結算時同步）。
   * 失敗不影響原操作；教師仍可按〔重新整理〕重建。
   */
  async function syncSitting(courseId: string, examId: string, sittingId: string, classIds?: string[]) {
    const ref = deps.examRef(courseId, examId);
    const e = (await ref.get()).data();
    const s = (e?.sittings || []).find((x: any) => x.id === sittingId);
    const classes: string[] = s?.classIds || classIds || [];
    const rows = s?.results?.gen ? await currentRows(ref, s) : [];
    const now = Date.now();
    for (const classId of classes) {
      const target = summaryRef(courseId, classId);
      await db.runTransaction(async (tx) => {
        const prior = (await tx.get(target)).data();
        if (!prior) return; // 還沒建立的班級摘要等教師第一次打開時重建
        if (!s || !s.results?.gen) { tx.set(target, removeSitting(prior, classId, sittingId, now)); return; }
        const meta: SummarySitting = {
          examId, title: e!.title || '', label: s.label || '', date: s.date || '', startsAt: s.startsAt || 0,
          max: (e!.score || 0) * (e!.items || []).length, mode: e!.answerMode === 'platform' ? 'platform' : 'zuvio',
        };
        tx.set(target, applySittingResults(prior, classId, sittingId, meta,
          rows.filter((r) => !r.classId || r.classId === classId) as ResultRow[], now));
      });
    }
  }

  return { callables: { examCenterSummary, examCenterRebuild, examCenterExport }, syncSitting };
}
