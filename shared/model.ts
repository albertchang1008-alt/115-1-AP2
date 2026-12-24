import { addTiming, type TimingStats } from './timingStats';
export type Mode = 'quiz' | 'flashcard' | 'review';
export type Phase = 'before' | 'during' | 'after';
export type UnitVisibility = 'hidden' | 'current' | 'archived';
export const CURRENT_COMPLETION_FORMULA_VERSION = 3;
export interface Question {
  id: string;
  text: string;
  options: { id: string; text: string }[];
  answer: string;
  explanation: string;
  concept?: string;
  image?: string;
  questionType?: 'single' | 'image';
  lectureTitle?: string;
  lectureUrl?: string;
  order?: number;
  /** 複習考題目池保留原始題目分類，供按比例出題與作答分析使用。 */
  source?: string;
  socratic?: {
    // 舊欄位：1.2.0 以前發布的題庫快照沿用這五個鍵，保留供相容顯示。
    concept?: string;
    misconception?: string;
    hint1?: string;
    hint2?: string;
    hint3?: string;
    // 新欄位：對應蘇格拉底式解析總表的五段（①～⑤）。
    keyword?: string;
    chain?: string;
    decide?: string;
    memory?: string;
    trace?: string;
  };
  remedialUrl?: string;
}
export interface ReflectionPrompt {
  id: string;
  kind: 'text' | 'single';
  text: string;
  options?: string[];
  required: boolean;
  maxLength?: number;
}
export interface ReflectionConfig { prompts: ReflectionPrompt[]; allowEdit: boolean; }
export interface ReflectionResponse {
  uid: string; classCode: string; studentId: string; name: string; email: string;
  answers: Record<string, string>; promptsSnapshot: ReflectionPrompt[];
  submittedAt: number; updatedAt: number; editCount: number;
}
/** 作業上傳：時間為台北時間字串；closesAt 空白＝dueAt 即關閉；allowResubmit false＝交一次就不能改（舊資料沒有此欄，讀取時視為可重交）。說明沿用 Activity.description。 */
export interface AssignmentConfig { opensAt: string; dueAt: string; closesAt: string; maxFiles: number; allowResubmit: boolean; }
export type AssignmentContentType = 'image/jpeg' | 'image/png' | 'application/pdf';
export interface AssignmentFile { fileId: string; contentType: AssignmentContentType; size: number; }
export interface AssignmentSubmission {
  uid: string; classCode: string; studentId: string; name: string;
  files: AssignmentFile[]; fileIds: string[]; submittedAt: number; firstSubmittedAt: number;
  submitHistory: number[]; late: boolean; retainUntil: number;
}
export interface Activity {
  id: string;
  title: string;
  type: 'html' | 'youtube' | 'link' | 'quiz' | 'reflection' | 'assignment';
  phase: Phase;
  url: string;
  start?: number;
  end?: number;
  description: string;
  tracking?: 'reading' | 'interactive';
  /** 未設定時沿用活動類型的既有必做推導；設定後可明確覆寫為必做或選做。 */
  required?: boolean;
  reflection?: ReflectionConfig;
  assignment?: AssignmentConfig;
  materialVersion?: string;
  nodeTotal?: number;
  questionTotal?: number;
}
export interface Unit {
  id: string;
  title: string;
  description: string;
  required: boolean;
  threshold: number;
  opensAt: string;
  dueAt: string;
  bankVersion: string;
  questionCount?: number;
  wrongCarry?: Record<string, { from: string; drop: string[] | '*' }>;
  /** 同步寫入順序；資料庫 map 的鍵順序不能當成時間順序。 */
  wrongCarryOrder?: string[];
  activities: Activity[];
  // 研究資料模式預設開啟；教師可逐單元關閉，與成績／完成資格分離。
  research?: { enabled: boolean };
  // 單元（大分類，例如「血液」）；次單元＝這個 Unit 本身。純顯示用分組，沒有值時平鋪顯示。
  group?: string;
  visibility?: UnitVisibility;
  archiveLabel?: string;
  archivedAt?: number;
  visibilityUpdatedAt?: number;
  review?: {
    sourceUnitIds: string[];
    sourceVersions: Record<string, string>;
    drawCount: number;
    allocation: Record<string, number>;
    builtAt: number;
    history: { version: string; drawCount: number; allocation: Record<string, number>; builtAt: number }[];
  };
}
/** Sheet 的「單元」：設定、活動及完成度的單位；Unit 只保留題庫分類。 */
export interface Chapter {
  title: string;
  description: string;
  required: boolean;
  threshold: number;
  opensAt: string;
  dueAt: string;
  activities: Activity[];
  research?: { enabled: boolean };
}
export interface ExplanationResearchEvent {
  id: string;
  questionId: string;
  format: 'guided' | 'traditional';
  action: 'exposed' | 'opened' | 'closed';
  seconds?: number;
  attemptId: string;
  clientAt: number;
}
export interface Course {
  /** Root draft revision returned to editors; not part of the persisted draft payload. */
  revision?: number;
  features?: Partial<import('./features').CourseFeatures>;
  assessmentSources?: { pretest: string[]; posttest: string[] };
  id: string;
  title: string;
  description: string;
  term: string;
  classIds: string[];
  classNames?: Record<string, string>;
  classUnits?: Record<string, string[]>;
  enrollmentClassId?: string;
  /** bootstrap 學生回應專用：該課程本人的名冊姓名，不是整班名冊。 */
  studentName?: string;
  archived?: boolean;
  units: Unit[];
  sheetsUrl: string;
  publishedAt?: number;
  classOverrides?: Record<
    string,
    Record<string, Partial<Pick<Unit, 'threshold' | 'required' | 'opensAt' | 'dueAt'>>>
  >;
  chapters?: Record<string, Chapter>;
  chapterOverrides?: Record<string, Record<string, Partial<Pick<Chapter, 'threshold' | 'required' | 'opensAt' | 'dueAt'>>>>;
  chapterOrder?: string[];
  /** 最近一次題庫同步偵測到、已不在 Sheet 的舊題目分類；只供教師確認清理。 */
  staleUnits?: string[];
  studentNotice?: string;
}
export interface Profile {
  uid: string;
  email: string;
  name: string;
  studentId: string;
  classId: string;
  teacher: boolean;
  enabled: boolean;
}
export interface Roster {
  uid?: string;
  email: string;
  name: string;
  studentId: string;
  classId: string;
  enabled: boolean;
  courseId?: string;
}
export interface Answer {
  questionId: string;
  selected: string;
  correct: boolean;
  seconds: number;
}
export interface Attempt {
  id: string;
  courseId: string;
  unitId: string;
  version: string;
  mode: Mode;
  answers: Answer[];
  score: number;
  full: boolean;
  clientAt: number;
  duration: number;
  leaveCount?: number;
  leaveSeconds?: number;
  integrity?: 'left-screen';
  receivedAt?: number;
  uid?: string;
  classId?: string;
  processed?: boolean;
}
export interface Progress {
  activityUpdatedAt?: number;
  /** 最近一次可能改變完成度的寫入（Firestore 伺服器時間）；只供教師看板增量查詢，不回傳學生端。 */
  completionUpdatedAt?: unknown;
  units: Record<
    string,
    { best: number; attempts: number; updatedAt: number; passedAt?: number; fullAttempts?: number; timing?: TimingStats; wrong?: Record<string, Record<string, WrongEntry> | string[]> }
  >;
  activities: Record<string, { position: number; completed: boolean; updatedAt: number }>;
  /** 互動教材的開啟／走完次數（1.15.6 起，後端寫入；不影響完成度）。 */
  activityHistory?: Record<string, { opens: number; completions: number; firstCompletedAt?: number; lastAt?: number; estimated?: true }>;
  // 抽題練習「已考過優先」用：unitId -> questionId -> true。跨題庫版本保留、只增不減，不影響完成度。
  attempted?: Record<string, Record<string, true>>;
}
export interface WrongEntry { n: number; at: number; ok?: number; rm?: number; }
export function isReviewUnit(unit: Pick<Unit, 'review'>): boolean { return !!unit.review; }
export function isOverdue(unit: Pick<Unit, 'dueAt'>, progressEntry: { passedAt?: number } | undefined) {
  return !!unit.dueAt && !!progressEntry?.passedAt && progressEntry.passedAt > parseCourseTime(unit.dueAt);
}
/** 最大餘數法；來源順序就是同餘時的穩定裁決順序。 */
export function allocateDraw(poolCounts: Record<string, number>, n: number, sourceOrder = Object.keys(poolCounts)): Record<string, number> {
  const ids = sourceOrder.filter((id) => poolCounts[id] > 0);
  const total = ids.reduce((sum, id) => sum + poolCounts[id], 0);
  if (!Number.isInteger(n) || n < ids.length || n > total) throw new Error('複習考抽題數無效');
  const out = Object.fromEntries(ids.map((id) => [id, 1])) as Record<string, number>;
  let remaining = n - ids.length;
  while (remaining) {
    const capacity = ids.filter((id) => out[id] < poolCounts[id]);
    const capTotal = capacity.reduce((sum, id) => sum + (poolCounts[id] - out[id]), 0);
    const shares = capacity.map((id, index) => ({ id, index, raw: remaining * (poolCounts[id] - out[id]) / capTotal }));
    let granted = 0;
    for (const row of shares) { const add = Math.min(poolCounts[row.id] - out[row.id], Math.floor(row.raw)); out[row.id] += add; granted += add; }
    for (const row of shares.sort((a, b) => (b.raw % 1) - (a.raw % 1) || a.index - b.index)) {
      if (granted >= remaining) break;
      if (out[row.id] < poolCounts[row.id]) { out[row.id]++; granted++; }
    }
    remaining -= granted;
  }
  return out;
}
export function drawReviewQuestions(pool: Question[], allocation: Record<string, number>, attemptedIds: ReadonlySet<string>): Question[] {
  return shuffle(Object.entries(allocation).flatMap(([source, count]) => orderForPractice(pool.filter((q) => q.source === source), attemptedIds).slice(0, count)));
}
export function reviewAttemptIsFull(history: NonNullable<Unit['review']>['history'], version: string, questionIds: readonly string[], questionSources: Record<string, string>): boolean {
  return history.some((h) => h.version === version && h.drawCount === questionIds.length && Object.entries(h.allocation).every(([source, count]) => questionIds.filter((id) => questionSources[id] === source).length === count));
}
export function normalizeProgress(p: Partial<Progress> | undefined | null): Progress {
  return { ...(p || {}), units: p?.units || {}, activities: p?.activities || {} } as Progress;
}
/** 唯一版本錯題讀取入口；延續包含 rm，供再次答錯累加，不改動原 progress。 */
export function effectiveWrong(unitProgress: Progress['units'][string] | undefined, unitMeta: Partial<Unit> | undefined, currentVersion: string): Record<string, WrongEntry> {
  const wrong = unitProgress?.wrong || {};
  const normalize = (raw: Record<string, WrongEntry> | string[]) => Array.isArray(raw) ? Object.fromEntries(raw.map(id => [id, { n: 1, at: 0 }])) : { ...raw };
  let version = currentVersion;
  const visited = new Set<string>(), drop = new Set<string>();
  for (let steps = 0; steps <= 10; steps++) {
    if (visited.has(version)) return {};
    visited.add(version);
    if (Object.prototype.hasOwnProperty.call(wrong, version)) {
      return Object.fromEntries(Object.entries(normalize(wrong[version])).filter(([id]) => !drop.has(id)));
    }
    if (steps === 10) return {};
    const carry = unitMeta?.wrongCarry?.[version];
    if (!carry || carry.drop === '*') return {};
    carry.drop.forEach(id => drop.add(id));
    version = carry.from;
  }
  return {};
}
export function wrongEntries(progress: Progress, unitId: string, version: string, unitMeta: Partial<Unit> | undefined): Record<string, WrongEntry> {
  return Object.fromEntries(Object.entries(effectiveWrong(progress.units?.[unitId], unitMeta, version)).filter(([, e]) => e.rm === undefined));
}
export function taipeiDay(at: number): number { return Math.floor((at + 8 * 3600000) / 86400000); }
export function wrongGroups(entries: Record<string, WrongEntry>, now = Date.now()) {
  const active = Object.entries(entries).filter(([, e]) => e.rm === undefined);
  return {
    today: Object.fromEntries(active.filter(([, e]) => taipeiDay(e.at) === taipeiDay(now))),
    due: Object.fromEntries(active.filter(([, e]) => e.at === 0 || taipeiDay(e.at) < taipeiDay(now))),
  };
}
export function reviewIds(entries: Record<string, WrongEntry>, count: number, now = Date.now()): string[] {
  return Object.entries(wrongGroups(entries, now).due).sort((a, b) => b[1].n - a[1].n || a[1].at - b[1].at || a[0].localeCompare(b[0])).slice(0, count).map(([id]) => id);
}
export function reviewCounts(count: number): number[] { return [10, 20, 30, 50, ...(count > 0 && count <= 50 && ![10,20,30,50].includes(count) ? [count] : [])]; }
export interface WrongSummary { removed: number; todayCorrect: number; wrong: number; }
export function updateWrong(prior: Record<string, WrongEntry>, answers: Answer[], at: number) {
  const entries = { ...prior };
  const summary: WrongSummary = { removed: 0, todayCorrect: 0, wrong: 0 };
  for (const answer of answers) {
    const old = entries[answer.questionId];
    if (!answer.correct) { entries[answer.questionId] = { n: (old?.n || 0) + 1, at }; summary.wrong++; }
    else if (old && old.rm === undefined) {
      if (old.at === 0 || taipeiDay(at) > taipeiDay(old.at)) {
        const { ok: _ok, ...rest } = old;
        entries[answer.questionId] = { ...rest, rm: at }; summary.removed++;
      } else if (taipeiDay(at) === taipeiDay(old.at)) {
        entries[answer.questionId] = { ...old, ok: at }; summary.todayCorrect++;
      }
    }
  }
  return { entries, summary };
}
export type ItemStatus = 'done' | 'partial' | 'todo' | 'locked';
export interface ItemProgress {
  kind: 'category' | 'activity';
  id: string;
  title: string;
  required: boolean;
  phase?: 'pre' | 'class' | 'post';
  status: ItemStatus;
  best?: number;
  threshold?: number;
  questionCount?: number;
  attempted?: number;
  wrongCount?: number;
  fullAttempts?: number;
  detail?: string;
}
export interface UnitProgressSummary {
  unitId: string;
  required: boolean;
  state: 'done' | 'inProgress' | 'todo' | 'overdue' | 'locked';
  dueAt?: string;
  daysLeft?: number;
  requiredItems: ItemProgress[];
  optionalItems: ItemProgress[];
  doneCount: number;
  totalCount: number;
  next?: ItemProgress;
}
type ProgressUnit = Pick<Unit, 'id' | 'title' | 'required' | 'threshold' | 'opensAt' | 'dueAt' | 'bankVersion' | 'questionCount' | 'activities'>;
export function itemStatusForCategory(unit: ProgressUnit, progress: Progress, now = Date.now()): ItemProgress {
  const entry = progress.units?.[unit.id];
  const locked = !!unit.opensAt && parseCourseTime(unit.opensAt) > now;
  const best = entry?.best ?? -1;
  const attempted = Object.keys(progress.attempted?.[unit.id] || {}).length;
  const wrongCount = Object.keys(wrongEntries(progress, unit.id, unit.bankVersion, unit)).length;
  const hasRecord = !!entry?.attempts || attempted > 0 || wrongCount > 0;
  return {
    kind: 'category', id: unit.id, title: unit.title, required: unit.required,
    status: locked ? 'locked' : best >= unit.threshold ? 'done' : hasRecord ? 'partial' : 'todo',
    best, threshold: unit.threshold, questionCount: unit.questionCount,
    attempted, wrongCount, fullAttempts: entry?.fullAttempts,
  };
}
export function itemStatusForActivity(activity: Activity, ownerKey: string, progress: Progress, opensAt = '', now = Date.now(), legacyOwnerKey = ''): ItemProgress {
  const entry = progress.activities?.[`${ownerKey}_${activity.id}`] || (legacyOwnerKey ? progress.activities?.[`${legacyOwnerKey}_${activity.id}`] : undefined);
  const locked = !!opensAt && parseCourseTime(opensAt) > now;
  const required = isRequiredActivity(activity);
  const partial = !!entry && (!!entry.position || !entry.completed);
  const phase = phaseTabForProgress(activity.phase);
  return {
    kind: 'activity', id: activity.id, title: activity.title, required, phase,
    status: locked ? 'locked' : entry?.completed ? 'done' : partial ? 'partial' : 'todo',
    detail: activity.type === 'html' && activity.tracking === 'interactive' && entry?.position
      ? `節點 ${entry.position}${activity.nodeTotal ? ` / ${activity.nodeTotal}` : ''}`
      : activity.type === 'youtube' && entry?.position ? `看到 ${Math.floor(entry.position / 60)}:${String(Math.floor(entry.position % 60)).padStart(2, '0')}` : undefined,
  };
}
function phaseTabForProgress(phase: Phase): 'pre' | 'class' | 'post' { return phase === 'before' ? 'pre' : phase === 'during' ? 'class' : 'post'; }
/** Chapter 可傳入 categories，讓首頁在同一張單元卡彙整它的題目分類。 */
export function summarizeUnit(unit: ProgressUnit & { categories?: ProgressUnit[]; activityOwnerKey?: string; legacyActivityOwnerKey?: string }, progress: Progress, now = Date.now()): UnitProgressSummary {
  const categories = (unit.categories || (unit.bankVersion ? [unit] : [])).filter((category) => !!category.bankVersion);
  const categoryItems = categories.map((category) => itemStatusForCategory({ ...category, required: unit.required, opensAt: unit.opensAt, dueAt: unit.dueAt, threshold: unit.threshold }, progress, now));
  const ownerKey = unit.activityOwnerKey || unit.id;
  const activityItems = (unit.activities || []).map((activity) => {
    const effective = unit.required ? activity : { ...activity, required: false };
    return itemStatusForActivity(effective, ownerKey, progress, unit.opensAt, now, unit.legacyActivityOwnerKey || categories[0]?.id || '');
  });
  const all = [...categoryItems, ...activityItems];
  const requiredItems = all.filter((item) => item.required);
  const optionalItems = all.filter((item) => !item.required);
  const doneCount = requiredItems.filter((item) => item.status === 'done').length;
  const locked = !!unit.opensAt && parseCourseTime(unit.opensAt) > now;
  const dueAt = unit.dueAt || undefined;
  const daysLeft = dueAt ? Math.ceil((parseCourseTime(dueAt) - now) / 86400000) : undefined;
  const state = locked ? 'locked' : doneCount === requiredItems.length ? 'done'
    : dueAt && parseCourseTime(dueAt) < now ? 'overdue'
    : requiredItems.some((item) => item.status !== 'todo') ? 'inProgress' : 'todo';
  const next = [...requiredItems.filter((item) => item.status === 'partial'), ...requiredItems.filter((item) => item.status === 'todo')][0]
    || optionalItems.find((item) => item.status === 'todo' || item.status === 'partial');
  return { unitId: unit.id, required: unit.required, state, dueAt, daysLeft, requiredItems, optionalItems, doneCount, totalCount: requiredItems.length, next };
}
export interface Stat {
  students: number;
  wrong: number;
  options: Record<string, number>;
  reviewStudents: number;
  reviewWrong: number;
  reviews: number;
}
export interface Report {
  id: string;
  unitId: string;
  version: string;
  classId: string;
  updatedAt: number;
  modes: Record<string, Record<string, Stat>>;
}
export const emptyProgress = (): Progress => ({ units: {}, activities: {} });
// 後台的開放時間／期限是 <input type="datetime-local"> 的字串（例如 2026-09-19T20:00），沒有時區。
// 瀏覽器會當台灣時間，但 Cloud Functions 執行環境是 UTC，會晚 8 小時才判定開放 → 交卷被拒。
// 一律以台灣時間（+08:00）解讀沒有時區的字串；空字串回傳 NaN（視為沒有設定）。
export function parseCourseTime(value: string | undefined): number {
  if (!value) return NaN;
  const v = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) return Date.parse(v + '+08:00');
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Date.parse(v + 'T00:00:00+08:00');
  return Date.parse(v);
}
export function unitVisibility(unit: Unit): UnitVisibility { return unit.visibility || 'current'; }
export function chapterName(unit: Unit) { return unit.group || unit.title || unit.id; }
/** 舊課程沒有 chapters 時，從每個群組的第一個分類推導，絕不寫回舊資料。 */
export function chaptersOf(course: Course): Record<string, Chapter> {
  const inferred: Record<string, Chapter> = {};
  for (const unit of course.units || []) {
    const name = chapterName(unit);
    if (!inferred[name]) inferred[name] = {
      title: name, description: unit.description || '', required: unit.required !== false,
      threshold: unit.threshold ?? 80, opensAt: unit.opensAt || '', dueAt: unit.dueAt || '',
      activities: unit.activities || [],
      ...(unit.research !== undefined ? { research: unit.research } : {}),
    };
  }
  return { ...inferred, ...(course.chapters || {}) };
}
export function orderedChapters(course: Course) {
  const chapters = chaptersOf(course), seen = new Set<string>();
  const names = [...(course.chapterOrder || []), ...course.units.map(chapterName)].filter((name) => !!chapters[name] && !seen.has(name) && !!seen.add(name));
  return names.map((name) => ({ name, chapter: chapters[name], units: course.units.filter((u) => chapterName(u) === name) }));
}
export function chapterActivityKey(name: string, activityId: string) { return `chapter:${name}_${activityId}`; }
/** 只考試的班級：老師明確把這班的單元全部取消勾選（有設定且為空）；沒有設定代表看得到全部單元。 */
export function isExamOnlyClass(course: Pick<Course, 'classUnits'>, classId: string) {
  return course.classUnits?.[classId]?.length === 0;
}
export function forClass(course: Course, classId: string): Course {
  const chapters = chaptersOf(course);
  const visibleUnits = course.units.filter((u) => unitVisibility(u) !== 'hidden' && (!course.classUnits?.[classId] || course.classUnits[classId].includes(u.id)));
  const visibleChapterNames = new Set(visibleUnits.map(chapterName));
  return {
    ...course,
    chapters: Object.fromEntries(Object.entries(chapters).filter(([name]) => visibleChapterNames.has(name)).map(([name, chapter]) => [name, { ...chapter, ...course.chapterOverrides?.[classId]?.[name] }])),
    chapterOrder: (course.chapterOrder || []).filter((name) => visibleChapterNames.has(name)),
    units: visibleUnits.map((u) => {
      const chapter = { ...chapters[chapterName(u)], ...course.chapterOverrides?.[classId]?.[chapterName(u)] };
      // 題目分類一律沿用所屬 Chapter 的必做狀態；班級覆寫也必須同步到 Unit，
      // 因為 1.5.x 的完成度、教師待完成名單與後端儲存仍會讀取 Unit.required。
      // 先移除分類舊設定，避免 Chapter 未設定時回退到舊值；Firestore 不接受 undefined。
      const { threshold: _threshold, opensAt: _opensAt, dueAt: _dueAt, research: _research, ...rest } = u;
      return {
        ...rest, required: chapter.required,
        ...(chapter.threshold !== undefined ? { threshold: chapter.threshold } : {}),
        ...(chapter.opensAt !== undefined ? { opensAt: chapter.opensAt } : {}),
        ...(chapter.dueAt !== undefined ? { dueAt: chapter.dueAt } : {}),
        ...(chapter.research !== undefined ? { research: chapter.research } : {}),
      } as Unit;
    }),
  };
}
export const phases: Record<Phase, string> = {
  before: '課前準備',
  during: '課堂學習',
  after: '課後（學生端顯示：資訊圖表）',
};
export function studentPhaseLabel(
  phase: Phase | 'pre' | 'class' | 'post',
  activities: readonly Pick<Activity, 'phase' | 'type'>[] = [],
): string {
  if (phase === 'before' || phase === 'pre') return '課前';
  if (phase === 'during' || phase === 'class') return '課堂';
  const afterItems = activities.filter((a) => a.phase === 'after');
  return afterItems.length > 0 && afterItems.every((a) => a.type === 'html') ? '資訊圖表' : '課後';
}
export const modes: Record<Mode, string> = {
  quiz: '一般測驗',
  flashcard: '閃卡作答',
  review: '錯題複習',
};
/** 活動可個別覆寫必做性；舊資料沒有 required 時維持 1.5.x 的推導規則。 */
export function isRequiredActivity(activity: Pick<Activity, 'type' | 'tracking' | 'required'>) {
  return activity.required === undefined
    ? (activity.type === 'html' && activity.tracking === 'interactive') || activity.type === 'link'
    : activity.required;
}
export function requiredActivities(source: Pick<Unit | Chapter, 'activities'>) {
  return (source.activities || []).filter(isRequiredActivity);
}
export function unitCompletion(unit: Unit, p: Progress, formulaVersion = CURRENT_COMPLETION_FORMULA_VERSION) {
  // 只交過測驗的學生，progress 文件可能沒有 activities 欄位；先補空物件避免整頁當掉。
  p = { ...p, units: p.units || {}, activities: p.activities || {} };
  const required = requiredActivities(unit), hasBank = !!unit.bankVersion;
  const eligible = formulaVersion === 1 ? unit.required : unit.required && (hasBank || required.length > 0);
  const scoreDone = !hasBank || (p.units[unit.id]?.best ?? -1) >= unit.threshold;
  const activitiesDone = required.every((a) => p.activities[unit.id + '_' + a.id]?.completed);
  const completedActivities = required.filter((a) => p.activities[unit.id + '_' + a.id]?.completed).length;
  const done = formulaVersion === 1 ? (p.units[unit.id]?.best ?? -1) >= unit.threshold : scoreDone && activitiesDone;
  return { eligible, done, hasBank, scoreDone, activitiesDone, completedActivities, totalRequired: required.length + (hasBank ? 1 : 0) };
}
export function complete(unit: Unit, p: Progress, formulaVersion = CURRENT_COMPLETION_FORMULA_VERSION) {
  return unitCompletion(unit, p, formulaVersion).done;
}
/**
 * 一項活動實際採用的進度紀錄；完成公式、個人明細與單一活動名單共用。
 * 沒有 chapters 的舊課程才看第一個分類的舊鍵：新鍵完成 → 舊鍵完成 → 新鍵未完成 → 舊鍵未完成。
 */
export function activityRecord(course: Course, name: string, activityId: string, p: Progress) {
  const key = chapterActivityKey(name, activityId);
  const legacyUnit = !course.chapters ? course.units.find((u) => chapterName(u) === name) : undefined;
  const legacyKey = legacyUnit ? `${legacyUnit.id}_${activityId}` : '';
  const current = p.activities?.[key];
  const legacy = legacyKey ? p.activities?.[legacyKey] : undefined;
  const record = current?.completed ? current : legacy?.completed ? legacy : current ?? legacy;
  const own = p.activityHistory?.[key], old = legacyKey ? p.activityHistory?.[legacyKey] : undefined;
  // 新舊兩個鍵都有歷史時，首次完成時間取較早的，不因換鍵而遺失。
  const firsts = [own?.firstCompletedAt, old?.firstCompletedAt].filter((t): t is number => !!t);
  const history = own && old && firsts.length ? { ...own, firstCompletedAt: Math.min(...firsts) } : own ?? old;
  return { record, history, legacyUnitId: legacyUnit?.id };
}
/** Keep the first-unit fallback for courses that still use legacy activity keys. */
export function chapterRequiredActivityProgress(course: Course, name: string, p: Progress) {
  const chapter = chaptersOf(course)[name];
  if (!chapter) return [];
  return requiredActivities(chapter).map((activity) => {
    const { record } = activityRecord(course, name, activity.id, p);
    return { activity, completed: !!record?.completed, updatedAt: record?.updatedAt };
  });
}
export function chapterCompletion(course: Course, name: string, p: Progress, formulaVersion = CURRENT_COMPLETION_FORMULA_VERSION) {
  p = { ...p, units: p.units || {}, activities: p.activities || {} };
  const chapter = chaptersOf(course)[name];
  const units = course.units.filter((u) => chapterName(u) === name);
  if (!chapter) return { eligible: false, done: false, scoreDone: false, activitiesDone: false, completedActivities: 0, totalRequired: 0 };
  if (formulaVersion < 3) return { ...unitCompletion(units[0] || ({ id: name, ...chapter, bankVersion: '' } as Unit), p, formulaVersion), units };
  const required = chapterRequiredActivityProgress(course, name, p);
  // v3：必做 Chapter 底下所有已發布題目分類都需達標；分類沒有個別選做狀態。
  const scoreUnits = units.filter((u) => !!u.bankVersion);
  const hasBank = scoreUnits.length > 0;
  const scoreDone = scoreUnits.every((u) => (p.units[u.id]?.best ?? -1) >= chapter.threshold);
  const completedActivities = required.filter((row) => row.completed).length;
  const activitiesDone = completedActivities === required.length;
  return { eligible: chapter.required && (hasBank || required.length > 0), done: scoreDone && activitiesDone, scoreDone, activitiesDone, completedActivities, totalRequired: required.length + scoreUnits.length, units };
}
export function completion(course: Course, p: Progress, formulaVersion = CURRENT_COMPLETION_FORMULA_VERSION) {
  if (formulaVersion >= 3) {
    const chapters = orderedChapters(course).map(({ name }) => chapterCompletion(course, name, p, formulaVersion)).filter((x) => x.eligible);
    return { done: chapters.filter((x) => x.done).length, total: chapters.length };
  }
  const units = course.units.filter((u) => unitCompletion(u, p, formulaVersion).eligible);
  return { done: units.filter((u) => complete(u, p, formulaVersion)).length, total: units.length };
}
export function safeId(s: string) {
  return /^[a-zA-Z0-9_-]{1,100}$/.test(s);
}
// 教師自訂的課程、單元、班級代碼：允許中文，不允許空白與標點。
export function safeCode(s: string) {
  return /^[-a-zA-Z0-9_\u3400-\u4dbf\u4e00-\u9fff]{1,50}$/.test(s);
}
export function youtubeId(raw: string) {
  try {
    const u = new URL(raw);
    let id = '';
    if (u.hostname === 'youtu.be') id = u.pathname.slice(1);
    else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(u.hostname)) {
      id =
        u.searchParams.get('v') ||
        (/^\/(shorts|embed)\//.test(u.pathname) ? u.pathname.split('/')[2] : '');
    }
    return /^[\w-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}
export const MAX_BANK_QUESTIONS = 500;
export function validateQuestions(qs: Question[]) {
  const errors: string[] = [];
  const ids = new Set<string>();
  if (!Array.isArray(qs)) return ['題庫必須是陣列'];
  if (!qs.length || qs.length > MAX_BANK_QUESTIONS) errors.push('每個单元需 1–500 題；更多題目請拆分次單元。');
  qs.forEach((q, i) => {
    if (!q || typeof q !== 'object') { errors.push(`第 ${i + 1} 題格式無效`); return; }
    if (q.questionType === 'image' && !q.image) errors.push(`第 ${i + 1} 題缺少圖片`);
    if (q.image && !materialUrl(q.image)) errors.push(`第 ${i + 1} 題圖片需為 HTTPS 網址`);
    if (!safeId(q.id) || ids.has(q.id)) errors.push(`第 ${i + 1} 題 ID 無效或重複`);
    ids.add(q.id);
    if (!q.text || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8)
      errors.push(`第 ${i + 1} 題題幹或選項不完整`);
    else if (
      new Set(q.options.map((o) => o.id)).size !== q.options.length ||
      q.options.some((o) => !safeId(o.id) || !o.text) ||
      !q.options.some((o) => o.id === q.answer)
    )
      errors.push(`第 ${i + 1} 題選項 ID 或正解無效`);
  });
  return errors;
}
// 2026-09-15（使用者要求）：學生登入與名冊比對不再限制信箱網域（原本只接受
// @ctcn.edu.tw，一般 @gmail.com 會被拒絕）。真正的存取控管是每堂課各自的班級
// 名冊（enrollments，見 functions/src/index.ts 的 access()）——不在名冊裡的信箱
// 一樣進不去任何課程，所以這裡放寬網域限制不會讓沒登記的人看到課程內容。
// 仍保留基本信箱格式檢查，避免名冊誤填非信箱內容（例如整欄空白或打錯字）。
const EMAIL_FORMAT = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export function allowedEmail(email: unknown, testEmails: readonly string[] = []) {
  const value = String(email ?? '').trim().toLowerCase();
  if (!value) return false;
  return EMAIL_FORMAT.test(value) || testEmails.some((e) => String(e).trim().toLowerCase() === value);
}
export function validateRoster(rows: Roster[], testEmails: readonly string[] = []) {
  const errors: string[] = [];
  const emails = new Set<string>(),
    ids = new Set<string>();
  rows.forEach((r, i) => {
    if (
      !allowedEmail(r.email, testEmails) ||
      !r.name ||
      !safeId(r.studentId) ||
      !safeCode(r.classId)
    )
      errors.push(`第 ${i + 1} 列：信箱、姓名、學號或班級不完整`);
    const scope = r.courseId || '';
    if (emails.has(scope + ':' + r.email) || ids.has(scope + ':' + r.studentId)) errors.push(`第 ${i + 1} 列：信箱或學號重複`);
    emails.add(scope + ':' + r.email);
    ids.add(scope + ':' + r.studentId);
  });
  return errors;
}
export function grade(
  qs: Question[],
  selections: Record<string, string>,
  times: Record<string, number>,
): Answer[] {
  return qs.map((q) => ({
    questionId: q.id,
    selected: selections[q.id] || '',
    correct: selections[q.id] === q.answer,
    seconds: times[q.id] || 0,
  }));
}
export function applyAttempt(p: Progress, a: Attempt, unitMeta?: Partial<Unit>): Progress {
  // 先開過教材、還沒交過卷的學生，progress 文件只有 activities（saveActivity 以 merge 建立），沒有 units。
  // 不補空物件會在讀 p.units[...] 時丟錯，Cloud Function 回 INTERNAL，所有交卷都卡在本機佇列。
  p = normalizeProgress(p);
  const old = p.units[a.unitId];
  const prior = effectiveWrong(old, unitMeta, a.version);
  const wrongForVersion = updateWrong(prior, a.answers, a.receivedAt ?? a.clientAt).entries;
  const wrong = {
    ...old?.wrong,
    [a.version]: wrongForVersion,
  };
  return {
    ...p,
    units: {
      ...p.units,
      [a.unitId]: {
        ...old,
        // 1.6.0 起只有完整測驗計入最高分；舊的閃卡分數原樣保留。
        best: a.mode === 'quiz' && a.full && a.integrity !== 'left-screen' ? Math.max(old?.best ?? -1, a.score) : (old?.best ?? -1),
        attempts: (old?.attempts || 0) + 1,
        fullAttempts: (old?.fullAttempts || 0) + (a.mode === 'quiz' && a.full ? 1 : 0),
        ...(addTiming(old?.timing, a, unitMeta, !old?.attempts) ? { timing: addTiming(old?.timing, a, unitMeta, !old?.attempts) } : {}),
        wrong,
        updatedAt: a.receivedAt || a.clientAt,
      },
    },
    ...(a.mode === 'review' ? {} : { attempted: mergeAttempted(p.attempted, a.unitId, a.answers.map((x) => x.questionId)) }),
  };
}
// 抽題練習「已考過優先」：把這次出現過的題目 ID 併入紀錄，只增不減，不分題庫版本。
export function mergeAttempted(
  attempted: Progress['attempted'],
  unitId: string,
  questionIds: readonly string[],
): Progress['attempted'] {
  const unit = { ...(attempted?.[unitId] || {}) };
  for (const id of questionIds) unit[id] = true;
  return { ...attempted, [unitId]: unit };
}
export function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
// 抽題練習排序（仿 v1.9 orderQuestionsForQuiz）：未考過的題目洗牌排前面，考過的洗牌排後面；
// 不是「輪完重洗」——題庫全部考過一輪之後就自然退化成純隨機，不會主動重置。
export function orderForPractice<T extends { id: string }>(
  qs: T[],
  attemptedIds: ReadonlySet<string>,
): T[] {
  const unseen = qs.filter((q) => !attemptedIds.has(q.id));
  const seen = qs.filter((q) => attemptedIds.has(q.id));
  return [...shuffle(unseen), ...shuffle(seen)];
}
export interface Seen {
  first: Partial<Record<Mode | 'all', Answer>>;
  review?: Answer;
}
export function aggregate(modesMap: Report['modes'], seen: Record<string, Seen>, a: Attempt) {
  for (const answer of a.answers) {
    const s = (seen[answer.questionId] ??= { first: {} });
    seen[answer.questionId] = s;
    for (const mode of [a.mode, 'all']) {
      const map = (modesMap[mode] ??= {});
      modesMap[mode] = map;
      const stat = (map[answer.questionId] ??= {
        students: 0,
        wrong: 0,
        options: {},
        reviewStudents: 0,
        reviewWrong: 0,
        reviews: 0,
      });
      map[answer.questionId] = stat;
      if (a.mode === 'review') {
        stat.reviews++;
        if (!s.review) stat.reviewStudents++;
        stat.reviewWrong += (answer.correct ? 0 : 1) - (s.review && !s.review.correct ? 1 : 0);
      } else if (!s.first[mode as Mode | 'all']) {
        stat.students++;
        stat.wrong += answer.correct ? 0 : 1;
        stat.options[answer.selected || 'unanswered'] =
          (stat.options[answer.selected || 'unanswered'] || 0) + 1;
        s.first[mode as Mode | 'all'] = answer;
      }
    }
    if (a.mode === 'review') s.review = answer;
  }
}

// GitHub Pages 及其自訂網域皆接受；不接受程式碼、資料或含帳密的網址。
export function materialUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
// 教師後台用的單元樹：依 Unit.group（Sheet「單元」欄）分組，保持第一次出現的順序。
// 單元沒有細分次單元時（該組只有一個、且名稱等於單元名），畫面上以單一節點呈現。
export interface UnitTreeItem { unit: Unit; index: number }
export interface UnitTreeGroup { group: string; items: UnitTreeItem[]; single: boolean }
export function unitTree(units: Unit[]): UnitTreeGroup[] {
  const order: string[] = [];
  const map = new Map<string, UnitTreeItem[]>();
  units.forEach((unit, index) => {
    const key = unit.group || '';
    if (!map.has(key)) { map.set(key, []); order.push(key); }
    map.get(key)!.push({ unit, index });
  });
  return order.map((group) => {
    const items = map.get(group)!;
    const only = items.length === 1 ? items[0].unit : undefined;
    return { group, items, single: !!group && !!only && (only.id === group || only.title === group) };
  });
}
// 找出看起來是舊版匯入錯誤產生的單元：以課程代碼（分頁名稱）當單元代碼。
export function isTabFallbackUnit(course: Pick<Course, 'id'>, unit: Unit) {
  return unit.id === course.id;
}
