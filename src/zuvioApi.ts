import { importUnitId, toBankQuestions, validateImportQuestions, validateSceneImages, type SceneUpload, type ImportQuestion } from '../shared/examImport';
import type { QuizAnswerMode, QuizState, platformScoreDistribution } from '../shared/platformQuiz';
import type { QuizPresenceSummary } from '../shared/quizPresence';
import {
  ZPoolEntry, ZItem, ZExamView, ZParsed, ZResult, ZCounts, examCsv, matchExam, buildResults, examReport, compareSittings,
  eligibility, shuffle, optionOrderFor,
} from '../shared/zuvio';
import {
  MOOD_CODES, analyzeExam, buildCareList, calcScorePercentage, itemAnalysisCsv, researchCsv, summarizeMoodResults, summarizePreExamReport,
  type CareListEntry, type ExamItemAnalysis, type MoodCode, type MoodReportSummary, type PreExamDetailReport, type PreExamStatus,
} from '../shared/zuvioExt';

export interface Sitting { id: string; label: string; date: string; startsAt?: number; classIds: string[]; pendingCleanup?: boolean; platformState?: QuizState; opensAt?: number; round?: number; presence?: QuizPresenceSummary; results?: { importedAt: number; revision: number; matched: number; counts: ZCounts; average?: number | null } }
export interface ExamSummary { id: string; title: string; createdAt: number; count: number; score: number; archived: boolean; answerMode?: QuizAnswerMode; source?: 'import'; sittings: Sitting[] }
export type ClassSitting = Pick<Sitting, 'id' | 'label' | 'date' | 'startsAt' | 'classIds' | 'platformState' | 'opensAt' | 'presence'> & {
  results?: Pick<NonNullable<Sitting['results']>, 'matched' | 'revision' | 'average'>;
};
export type ClassExamSummary = Pick<ExamSummary, 'id' | 'title' | 'createdAt' | 'answerMode' | 'source'> & { sittings: ClassSitting[] };
export interface ImportPreview { previewId: string; matched: number; counts: ZCounts; blocking: string[]; details: string[]; garbled: number; replaces: boolean }
export interface FullZuvioReport {
  report: ReturnType<typeof examReport>;
  compare: ReturnType<typeof compareSittings> | null;
  moodEnabled?: boolean;
  analysis?: ExamItemAnalysis;
  moodSummary?: MoodReportSummary;
  preExamCounts?: Record<PreExamStatus, number>;
  preExamDetail?: PreExamDetailReport;
  preExamIncomplete?: boolean;
  platformStats?: ReturnType<typeof platformScoreDistribution>;
  excludedByPresenceCount?: number;
  analysisIncludesAbsent?: boolean;
}
export interface MoodLiveState {
  state: { open: boolean; examId: string; sittingId: string; sittingLabel?: string; classIds: string[]; closesAt: number } | null;
  eligibleCount: number;
  totalResponded: number;
  counts: Record<MoodCode, number>;
}
export interface ZuvioApi {
  sample: boolean;
  pool(): Promise<{ entries: ZPoolEntry[]; excluded: Record<string, number>; usage: Record<string, { n: number; last: number }>; classes: string[]; unitClasses?: Record<string, string[]> }>;
  createExam(input: { examId: string; title: string; score: number; classIds: string[]; items: ZItem[]; answerMode?: QuizAnswerMode }): Promise<{ examId: string; csv: string | null }>;
  createImportedExam(input: { examId: string; title: string; score: number; classIds: string[]; questions: ImportQuestion[]; images?: SceneUpload[]; keepQuestionOrder: boolean; keepOptionOrder: boolean }): Promise<{ examId: string }>;
  listExams(includeArchived?: boolean): Promise<ExamSummary[]>;
  listClassExams(classId: string): Promise<ClassExamSummary[]>;
  listClassExamsWithClock?(classId: string): Promise<{ exams: ClassExamSummary[]; serverAt?: number }>;
  getExam(examId: string): Promise<{ summary: ExamSummary; view: ZExamView; csv: string | null; classIds: string[]; masked?: number }>;
  /** 匯入卷的情境圖片（base64 JPEG）。 */
  examImage(examId: string, image: string): Promise<{ data: string }>;
  createSitting(examId: string, s: { label: string; date: string; classIds: string[]; startsAt?: number; durationSeconds?: number }): Promise<Sitting>;
  issueBatchToken?(examId: string): Promise<{ requestId: string; issuedAt: number; expiresAt: number }>;
  createSittingBatch(examId: string, input: {
    requestId?: string;
    items: { classId: string; label: string; date: string; startsAt?: number; durationSeconds?: number }[];
  }): Promise<{ sittings: Sitting[]; idempotent?: boolean }>;
  addExamClasses(examId: string, addClassIds: string[]): Promise<{ classIds: string[]; added: string[] }>;
  deleteSitting(examId: string, sittingId: string): Promise<{ ok: boolean }>;
  deleteExam(examId: string): Promise<{ ok: boolean }>;
  updateSittingStart(examId: string, sittingId: string, startsAt: number): Promise<{ ok: boolean; startsAt: number }>;
  previewImport(examId: string, sittingId: string, parsed: ZParsed): Promise<ImportPreview>;
  confirmImport(examId: string, sittingId: string, previewId: string): Promise<void>;
  deleteResults(examId: string, sittingId: string, cleanupOnly?: boolean): Promise<void>;
  report(examId: string, sittingIds: string[], classId?: string): Promise<ReturnType<typeof examReport>>;
  fullReport(examId: string, sittingIds: string[], classId?: string, threshold?: number): Promise<FullZuvioReport>;
  careList(examId: string, sittingId: string, classId?: string, threshold?: number): Promise<{ entries: CareListEntry[]; threshold: number; preExamIncomplete?: boolean }>;
  exportCsv(examId: string, sittingIds: string[], kind: 'itemAnalysis' | 'researchAnon' | 'researchNamed', classId?: string): Promise<{ filename: string; csv: string }>;
  openMood(examId: string, sittingId: string, durationMinutes?: number): Promise<any>;
  closeMood(sittingId?: string): Promise<{ ok: boolean; closed?: boolean }>;
  getMoodLive(examId?: string, sittingId?: string): Promise<MoodLiveState>;
  deleteMood(examId: string, sittingId: string): Promise<{ ok: boolean }>;
  compare(examId: string, a: string, b: string): Promise<ReturnType<typeof compareSittings>>;
  archive(examId: string, archived: boolean): Promise<void>;
}

const uuid = () => (crypto as any).randomUUID?.() || Math.random().toString(16).slice(2) + Date.now().toString(16);

/** 樣張用：全部在記憶體；題目取自 W8 示範題、學生為合成（T001…）。 */
export function sampleZuvioApi(pool: ZPoolEntry[]): ZuvioApi {
  const classes = ['甲班', '乙班', '丙班'];
  const roster = new Map<string, { classId: string; enabled: boolean }>();
  for (let i = 1; i <= 90; i++) roster.set('T' + String(i).padStart(3, '0'), { classId: classes[(i - 1) % 3], enabled: i !== 7 });
  const exams = new Map<string, { summary: ExamSummary; view: ZExamView; classIds: string[]; results: Map<string, Map<string, ZResult>> }>();
  const usage: Record<string, { n: number; last: number }> = {};
  const examImages = new Map<string, string>();
  const previews = new Map<string, { examId: string; sittingId: string; results: Map<string, ZResult>; counts: ZCounts; matched: number }>();
  const batchReqs = new Map<string, { payload: string; sittings: Sitting[] }>();
  const viewFor = (title: string, score: number, items: ZItem[]): ZExamView => ({
    title, score,
    items: items.map((it) => { const q = pool.find((e) => e.question.id === it.questionId)!.question; return { ...it, text: q.text, options: q.options, answer: q.answer }; }),
  });
  // 預先放一份已考過兩場的示範考卷
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const demoItems: ZItem[] = shuffle(pool.filter((e) => e.group === '呼吸'), rand).slice(0, 10)
    .map((e) => ({ questionId: e.question.id, unitId: e.unitId, version: e.version, optionOrder: optionOrderFor(e.question, true, rand) }));
  const demoView = viewFor('11/3 呼吸小考', 4, demoItems);
  const mk = (skill: number, cls: string[]) => {
    const m = new Map<string, ZResult>();
    for (const [sid, r] of roster) {
      if (!cls.includes(r.classId) || !r.enabled) continue;
      const res: ZResult = { classId: r.classId, answers: {}, correct: 0, score: 0 };
      demoView.items.forEach((it) => {
        const ok = rand() < skill;
        const a = ok ? it.answer : it.optionOrder.filter((x) => x !== it.answer)[Math.floor(rand() * (it.optionOrder.length - 1))];
        res.answers[it.questionId] = a;
        if (ok) { res.correct++; res.score += 4; }
      });
      m.set(sid, res);
    }
    return m;
  };
  const counts0: ZCounts = { notInRoster: 0, disabled: 0, wrongClass: 0, needTextId: 0, duplicate: 0 };
  const s1: Sitting = { id: 's1', label: '甲班 第1次', date: '2026-11-03', classIds: ['甲班'] };
  const s2: Sitting = { id: 's2', label: '甲班 重考', date: '2026-11-05', classIds: ['甲班'] };
  const s3: Sitting = { id: 's3', label: '乙班 第1次', date: '2026-11-04', classIds: ['乙班'] };
  const r1 = mk(0.55, ['甲班']), r2 = mk(0.72, ['甲班']), r3 = mk(0.6, ['乙班']);
  s1.results = { importedAt: Date.now() - 3e8, revision: 1, matched: r1.size, counts: counts0 };
  s2.results = { importedAt: Date.now() - 1e8, revision: 1, matched: r2.size, counts: counts0 };
  s3.results = { importedAt: Date.now() - 2e8, revision: 1, matched: r3.size, counts: counts0 };
  exams.set('demo-exam', {
    summary: { id: 'demo-exam', title: demoView.title, createdAt: Date.now() - 4e8, count: demoItems.length, score: 4, archived: false, sittings: [s1, s3, s2] },
    view: demoView, classIds: classes, results: new Map([['s1', r1], ['s2', r2], ['s3', r3]]),
  });
  demoItems.forEach((it) => (usage[it.questionId] = { n: 3, last: Date.now() - 3e8 }));
  const get = (id: string) => { const e = exams.get(id); if (!e) throw Error('找不到考卷'); return e; };
  return {
    sample: true,
    async pool() {
      const excluded = { image: 0, reserved: 0, unsafe: 0 };
      const entries = pool.filter((e) => { const why = eligibility(e.question, new Set()); if (why) (excluded as any)[why]++; return !why; });
      return { entries, excluded, usage: { ...usage }, classes };
    },
    async createExam({ examId, title, score, classIds, items }) {
      const view = viewFor(title, score, items);
      exams.set(examId, { summary: { id: examId, title, createdAt: Date.now(), count: items.length, score, archived: false, sittings: [] }, view, classIds, results: new Map() });
      return { examId, csv: examCsv(view) };
    },
    async createImportedExam({ examId, title, score, classIds, questions, images }) {
      const parsed = validateImportQuestions(questions);
      const uploads = validateSceneImages(images, parsed);
      const refs = new Map(uploads.map((u) => [u.scene, { id: `${examId}-${u.scene}`, width: u.width, height: u.height }]));
      uploads.forEach((u) => examImages.set(refs.get(u.scene)!.id, u.data));
      const items = toBankQuestions(examId, parsed, refs).map((q) => ({
        questionId: q.id, unitId: importUnitId(examId), version: 'sample', optionOrder: q.options.map((o) => o.id), text: q.text, options: q.options, answer: q.answer, ...(q.scene ? { scene: q.scene } : {}),
      }));
      exams.set(examId, { summary: { id: examId, title, createdAt: Date.now(), count: items.length, score, archived: false, answerMode: 'platform', source: 'import', sittings: [] }, view: { title, score, items }, classIds, results: new Map() });
      return { examId };
    },
    async listExams(includeArchived = false) {
      return [...exams.values()].map((e) => e.summary).filter((e) => includeArchived || !e.archived).sort((a, b) => b.createdAt - a.createdAt);
    },
    async listClassExams(classId) {
      return [...exams.values()].filter((e) => e.classIds.includes(classId) && !e.summary.archived)
        .map(({ summary }) => ({ ...summary, sittings: summary.sittings.filter((s) => s.classIds.includes(classId)) }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    async listClassExamsWithClock(classId) {
      const rows = [...exams.values()].filter((e) => e.classIds.includes(classId) && !e.summary.archived)
        .map(({ summary }) => ({ ...summary, sittings: summary.sittings.filter((s) => s.classIds.includes(classId)) }))
        .sort((a, b) => b.createdAt - a.createdAt);
      return { exams: rows, serverAt: Date.now() };
    },
    async getExam(id) { const e = get(id); return { summary: e.summary, view: e.view, csv: e.summary.source === 'import' ? null : examCsv(e.view), classIds: e.classIds }; },
    async examImage(_examId, image) {
      const data = examImages.get(image);
      if (!data) throw Error('找不到這張圖片');
      return { data };
    },
    async createSitting(id, s) {
      const e = get(id);
      const sitting: Sitting = { id: uuid(), startsAt: Date.now(), ...s };
      e.summary.sittings.push(sitting);
      e.view.items.forEach((it) => (usage[it.questionId] = { n: (usage[it.questionId]?.n || 0) + 1, last: Date.now() }));
      return sitting;
    },
    async createSittingBatch(id, input) {
      const e = get(id);
      if (e.summary.archived) throw Error('考卷已封存');
      const key = input.requestId ? `${id}:${input.requestId}` : '';
      const payload = JSON.stringify(input.items);
      if (key && batchReqs.has(key)) {
        const cached = batchReqs.get(key)!;
        if (cached.payload !== payload) throw Error('批次請求識別碼已被使用');
        return { sittings: cached.sittings, idempotent: true };
      }
      for (const item of input.items) {
        if (!e.classIds.includes(item.classId) || !classes.includes(item.classId)) throw Error(`班級「${item.classId}」不屬於這份考卷`);
      }
      if (e.summary.sittings.length + input.items.length > 30) throw Error('場次數超過上限 30');
      const created = input.items.map((item) => ({
        id: uuid(), label: item.label, date: item.date, startsAt: item.startsAt ?? Date.now(),
        classIds: [item.classId], ...(e.summary.answerMode === 'platform' ? { platformState: 'prepared' as const } : {}),
      }));
      e.summary.sittings.push(...created);
      e.view.items.forEach((it) => (usage[it.questionId] = { n: (usage[it.questionId]?.n || 0) + created.length, last: Date.now() }));
      if (key) batchReqs.set(key, { payload, sittings: created });
      return { sittings: created };
    },
    async addExamClasses(id, addClassIds) {
      const e = get(id);
      if (e.summary.archived) throw Error('已封存考卷不可追加班級');
      for (const cl of addClassIds) if (!classes.includes(cl)) throw Error(`班級「${cl}」不在發布名單中`);
      const added = addClassIds.filter((cl) => !e.classIds.includes(cl));
      e.classIds = [...e.classIds, ...added];
      return { classIds: e.classIds, added };
    },
    async deleteSitting(id, sittingId) {
      const e = get(id);
      const target = e.summary.sittings.find((s) => s.id === sittingId);
      if (!target) throw Error('找不到場次');
      if (target.results || target.pendingCleanup || (target.platformState && target.platformState !== 'prepared'))
        throw Error('只有待公告且無使用紀錄的場次可以刪除');
      e.summary.sittings = e.summary.sittings.filter((s) => s.id !== sittingId);
      e.view.items.forEach((it) => {
        if (usage[it.questionId]) usage[it.questionId].n = Math.max(0, usage[it.questionId].n - 1);
      });
      return { ok: true };
    },
    async deleteExam(id) {
      const e = get(id);
      if (e.summary.sittings.some((s) => s.results || s.pendingCleanup || (s.platformState && s.platformState !== 'prepared')))
        throw Error('考卷已有使用紀錄，不能刪除');
      const count = e.summary.sittings.length;
      if (count) e.view.items.forEach((it) => {
        if (usage[it.questionId]) usage[it.questionId].n = Math.max(0, usage[it.questionId].n - count);
      });
      exams.delete(id);
      return { ok: true };
    },
    async updateSittingStart(id, sittingId, startsAt) {
      const e = get(id);
      const s = e.summary.sittings.find((x) => x.id === sittingId);
      if (s) s.startsAt = startsAt;
      return { ok: true, startsAt };
    },
    async previewImport(id, sittingId, parsed) {
      const e = get(id);
      const sitting = e.summary.sittings.find((s) => s.id === sittingId)!;
      const match = matchExam(e.view, parsed);
      const lookup = (sid: string) => roster.get(sid) || (/^\d+$/.test(sid) && [...roster.keys()].some((k) => k.replace(/^0+/, '') === sid) ? { classId: '', enabled: true, numericOnlyMatch: true } : null);
      const r = buildResults(e.view, parsed, match, lookup, sitting.classIds);
      const previewId = uuid();
      previews.set(previewId, { examId: id, sittingId, results: r.results, counts: r.counts, matched: r.results.size });
      return { previewId, matched: r.results.size, counts: r.counts, blocking: r.blocking, details: r.details, garbled: match.garbled, replaces: !!sitting.results };
    },
    async confirmImport(id, sittingId, previewId) {
      const p = previews.get(previewId);
      if (!p || p.examId !== id || p.sittingId !== sittingId) throw Error('預覽已失效，請重新選檔');
      const e = get(id);
      const s = e.summary.sittings.find((x) => x.id === sittingId)!;
      e.results.set(sittingId, p.results);
      s.results = { importedAt: Date.now(), revision: (s.results?.revision || 0) + 1, matched: p.matched, counts: p.counts };
      previews.delete(previewId);
    },
    async deleteResults(id, sittingId, cleanupOnly) {
      const e = get(id);
      const s = e.summary.sittings.find((x) => x.id === sittingId)!;
      if (cleanupOnly) {
        delete s.pendingCleanup;
        return;
      }
      e.results.delete(sittingId);
      delete s.results;
      delete s.pendingCleanup;
      for (const [k, p] of previews) if (p.sittingId === sittingId) previews.delete(k);
    },
    async report(id, sittingIds, classId) {
      const e = get(id);
      const all = sittingIds.flatMap((s) => [...(e.results.get(s)?.values() || [])]).filter((r) => !classId || r.classId === classId);
      return examReport(e.view, all, (u) => pool.find((p) => p.unitId === u)?.unitTitle || u);
    },
    async fullReport(id, sittingIds, classId, threshold = 80) {
      const e = get(id);
      const all = sittingIds.flatMap((s) => [...(e.results.get(s)?.values() || [])]).filter((r) => !classId || r.classId === classId);
      const report = examReport(e.view, all, (u) => pool.find((p) => p.unitId === u)?.unitTitle || u);
      const compare = sittingIds.length === 2 ? compareSittings(e.view, e.results.get(sittingIds[0]) || new Map(), e.results.get(sittingIds[1]) || new Map()) : null;
      const analysis = analyzeExam(e.view, all);
      const itemCount = e.view.items.length;
      const maxScore = itemCount * (e.view.score || 1);
      const pairs = sittingIds.flatMap((s) =>
        [...(e.results.get(s)?.entries() || [])]
          .filter(([, r]) => !classId || r.classId === classId)
          .map(([sid, r], idx) => ({
            uid: `${s}:${sid}`,
            mood: MOOD_CODES[idx % MOOD_CODES.length],
            score: r.score,
            correct: r.correct,
            percentage: calcScorePercentage(r.correct, itemCount, r.score, maxScore) ?? 0,
            hasResult: true,
            answers: r.answers,
          })),
      );
      const moodSummary = summarizeMoodResults(e.view, pairs, threshold);
      const preExamCounts: Record<PreExamStatus, number> = { passed: Math.round(all.length * 0.4), practiced: Math.round(all.length * 0.25), infographic_only: Math.round(all.length * 0.15), none: Math.max(0, all.length - Math.round(all.length * 0.4) - Math.round(all.length * 0.25) - Math.round(all.length * 0.15)) };
      const preExamDetail = summarizePreExamReport(
        e.view,
        pairs.map((p, idx) => ({
          answers: p.answers,
          percentage: p.percentage,
          hasResult: true,
          coverage: idx % 2 === 0 ? 100 : 50,
          itemStatuses: Object.fromEntries(e.view.items.map((it, qi) => [it.questionId, (idx + qi) % 3 === 0 ? 'practiced' : (idx + qi) % 3 === 1 ? 'practiced_wrong' : 'none'])),
        })),
      );
      return { report, compare, moodEnabled: true, analysis, moodSummary, preExamCounts, preExamDetail, preExamIncomplete: false };
    },
    async careList(id, sittingId, classId, threshold = 80) {
      const e = get(id);
      const itemCount = e.view.items.length;
      const maxScore = itemCount * (e.view.score || 1);
      const entries = [...(e.results.get(sittingId)?.entries() || [])]
        .filter(([, r]) => !classId || r.classId === classId)
        .map(([sid, r], idx) => ({
          uid: sid,
          studentId: sid,
          name: `示範生${sid.slice(-2)}`,
          classId: r.classId,
          score: r.score,
          percentage: calcScorePercentage(r.correct, itemCount, r.score, maxScore),
          mood: MOOD_CODES[idx % MOOD_CODES.length],
          preExamStatus: (['passed', 'practiced', 'infographic_only', 'none'] as PreExamStatus[])[idx % 4],
          practicedItemCount: idx % 2 === 0 ? itemCount : 0,
          coverage: idx % 2 === 0 ? 100 : 0,
          hasWrongInExam: r.correct < itemCount,
        }));
      return { entries: buildCareList(entries, threshold), threshold };
    },
    async exportCsv(id, sittingIds, kind, classId) {
      const e = get(id);
      const all = sittingIds.flatMap((s) => [...(e.results.get(s)?.values() || [])]).filter((r) => !classId || r.classId === classId);
      if (kind === 'itemAnalysis') {
        return { filename: `${e.summary.title}-試題分析.csv`, csv: itemAnalysisCsv(e.summary.title, analyzeExam(e.view, all)) };
      }
      const deidentified = kind === 'researchAnon';
      const rows = sittingIds.flatMap((s) =>
        [...(e.results.get(s)?.entries() || [])]
          .filter(([, r]) => !classId || r.classId === classId)
          .map(([sid, r], idx) => ({
            researchId: `SAMPLE_${sid}`,
            studentId: sid,
            name: `示範生${sid.slice(-2)}`,
            classId: r.classId,
            sittingLabel: s,
            startsAt: Date.now(),
            mood: MOOD_CODES[idx % MOOD_CODES.length],
            preExamStatus: 'practiced' as PreExamStatus,
            score: r.score,
            correct: r.correct,
            answers: r.answers,
          })),
      );
      return {
        filename: deidentified ? `${e.summary.title}-研究資料-去識別.csv` : `${e.summary.title}-研究資料-含個資.csv`,
        csv: researchCsv(e.view, rows, deidentified),
      };
    },
    async openMood(examId, sittingId, durationMinutes = 10) {
      return { open: true, examId, sittingId, classIds: ['甲班'], closesAt: Date.now() + durationMinutes * 60000, eligibleCount: 30 };
    },
    async closeMood() { return { ok: true }; },
    async getMoodLive(examId, sittingId) {
      return {
        state: examId && sittingId ? { open: false, examId, sittingId, classIds: ['甲班'], closesAt: Date.now() } : null,
        eligibleCount: 30,
        totalResponded: 0,
        counts: { red_volcano: 0, yellow_rubberband: 0, blue_caterpillar: 0, green_flow: 0, gray_fog: 0 },
      };
    },
    async deleteMood() { return { ok: true }; },
    async compare(id, a, b) { const e = get(id); return compareSittings(e.view, e.results.get(a) || new Map(), e.results.get(b) || new Map()); },
    async archive(id, archived) { get(id).summary.archived = archived; },
  };
}

/** 正式：經教師限定 callable（functions/src/zuvioExams.ts）。 */
export function cloudZuvioApi(api: { call<T = any>(name: string, data?: any): Promise<T> }, courseId: string): ZuvioApi {
  const parsedByPreview = new Map<string, ZParsed>();
  return {
    sample: false,
    pool: () => api.call('zuvioPool', { courseId }),
    createExam: (input) => api.call('zuvioCreateExam', { courseId, ...input }),
    createImportedExam: (input) => api.call('zuvioCreateExam', { courseId, ...input, answerMode: 'platform' }),
    listExams: (includeArchived) => api.call('zuvioListExams', { courseId, ...(includeArchived ? { includeArchived: true } : {}) }),
    listClassExams: (classId) => api.call('zuvioListExams', { courseId, classId }),
    listClassExamsWithClock: async (classId) => {
      const res = await api.call<ClassExamSummary[] | { exams: ClassExamSummary[]; serverAt?: number }>(
        'zuvioListExams',
        { courseId, classId, includeServerAt: true },
      );
      return Array.isArray(res) ? { exams: res } : res;
    },
    getExam: (examId) => api.call('zuvioGetExam', { courseId, examId }),
    examImage: (examId, image) => api.call('zuvioExamImage', { courseId, examId, image }),
    createSitting: (examId, s) => api.call('zuvioCreateSitting', { courseId, examId, ...s }),
    issueBatchToken: (examId) => api.call('zuvioIssueBatchToken', { courseId, examId }),
    createSittingBatch: (examId, input) => api.call('zuvioCreateSittingBatch', { courseId, examId, ...input }),
    addExamClasses: (examId, addClassIds) => api.call('zuvioAddExamClasses', { courseId, examId, addClassIds }),
    deleteSitting: (examId, sittingId) => api.call('zuvioDeleteSitting', { courseId, examId, sittingId }),
    deleteExam: (examId) => api.call('zuvioDeleteExam', { courseId, examId }),
    updateSittingStart: (examId, sittingId, startsAt) => api.call('zuvioUpdateSittingStart', { courseId, examId, sittingId, startsAt }),
    async previewImport(examId, sittingId, parsed) {
      const r = await api.call<ImportPreview>('zuvioImportResults', { courseId, examId, sittingId, parsed });
      if (r.previewId) parsedByPreview.set(r.previewId, parsed);
      return r;
    },
    async confirmImport(examId, sittingId, previewId) {
      const parsed = parsedByPreview.get(previewId);
      if (!parsed) throw Error('預覽已失效，請重新選檔');
      await api.call('zuvioImportResults', { courseId, examId, sittingId, parsed, confirm: true, previewId });
      parsedByPreview.delete(previewId);
    },
    deleteResults: (examId, sittingId, cleanupOnly) =>
      api.call('zuvioDeleteResults', { courseId, examId, sittingId, ...(cleanupOnly ? { cleanupOnly: true } : {}) }),
    async report(examId, sittingIds, classId) {
      return (await api.call<any>('zuvioReport', { courseId, examId, sittingIds, ...(classId ? { classId } : {}) })).report;
    },
    fullReport: (examId, sittingIds, classId, threshold = 80) =>
      api.call('zuvioReport', { courseId, examId, sittingIds, ...(classId ? { classId } : {}), threshold }),
    careList: (examId, sittingId, classId, threshold = 80) =>
      api.call('zuvioCareList', { courseId, examId, sittingId, ...(classId ? { classId } : {}), threshold }),
    exportCsv: (examId, sittingIds, kind, classId) =>
      api.call('zuvioExportCsv', { courseId, examId, sittingIds, kind, ...(classId ? { classId } : {}) }),
    openMood: (examId, sittingId, durationMinutes = 10) =>
      api.call('zuvioOpenMood', { courseId, examId, sittingId, durationMinutes }),
    closeMood: (sittingId) => api.call('zuvioCloseMood', { courseId, ...(sittingId ? { sittingId } : {}) }),
    getMoodLive: (examId, sittingId) =>
      api.call('zuvioGetMoodLive', { courseId, ...(examId ? { examId } : {}), ...(sittingId ? { sittingId } : {}) }),
    deleteMood: (examId, sittingId) => api.call('zuvioDeleteMood', { courseId, examId, sittingId }),
    async compare(examId, a, b) {
      return (await api.call<any>('zuvioReport', { courseId, examId, sittingIds: [a, b] })).compare;
    },
    archive: (examId, archived) => api.call('zuvioArchiveExam', { courseId, examId, archived }),
  };
}
