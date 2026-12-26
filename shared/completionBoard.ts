import {
  Course,
  Progress,
  activityRecord,
  chapterCompletion,
  chapterName,
  chapterRequiredActivityProgress,
  chaptersOf,
  completion,
  emptyProgress,
  forClass,
  orderedChapters,
  unitVisibility,
  parseCourseTime,
} from './model';

export type ChapterCellStatus = 'notOpen' | 'done' | 'inProgress' | 'notStarted';
/** 不隨現在時間改變的完成狀態；看板的底與畫面格子共用這一份判定。 */
export function chapterProgressState(course: Course, name: string, p: Progress) {
  const chapter = chaptersOf(course)[name],
    result = chapterCompletion(course, name, p);
  const units = course.units.filter((u) => chapterName(u) === name);
  const due = chapter?.dueAt ? parseCourseTime(chapter.dueAt) : NaN;
  return {
    result,
    due,
    opens: chapter?.opensAt ? parseCourseTime(chapter.opensAt) : NaN,
    started:
      units.some((u) => (p.units?.[u.id]?.attempts || 0) > 0) || result.completedActivities > 0,
    lateDone:
      result.eligible && result.done && units.some((u) => (p.units?.[u.id]?.passedAt || 0) > due),
  };
}
/** Display-only: callers pass the course after forClass; v3 completion is unchanged. */
export function chapterCellState(course: Course, name: string, p: Progress, now = Date.now()) {
  const { result, due, opens, started, lateDone } = chapterProgressState(course, name, p);
  const state: ChapterCellStatus =
    !result.done && opens > now
      ? 'notOpen'
      : result.done
        ? 'done'
        : started
          ? 'inProgress'
          : 'notStarted';
  return {
    state,
    overdue: result.eligible && due < now && !result.done,
    lateDone,
    eligible: result.eligible,
  };
}
export const chapterStateLabels: Record<ChapterCellStatus, string> = {
  notOpen: '未開放',
  done: '完成',
  inProgress: '進行中',
  notStarted: '未開始',
};
export function chapterCellLabel(cell: ReturnType<typeof chapterCellState>) {
  return cell.overdue ? '逾期未完成' : cell.lateDone ? '逾期完成' : chapterStateLabels[cell.state];
}
export interface CompletionStudent {
  name: string;
  studentId: string;
  email: string;
  classId: string;
  enabled: boolean;
  test?: boolean;
  uid?: string | null;
  progress: Progress;
}
export interface ChapterRate {
  done: number;
  total: number;
  percent: number | null;
  required: boolean;
  dueAt: string;
}
export function classCompletionSummary(
  course: Course,
  classId: string,
  rows: CompletionStudent[],
  now = Date.now(),
) {
  const visible = completionBoardCourse(course, classId),
    chapters = orderedChapters(visible);
  const sums = rows.map((r) => completion(visible, r.progress || emptyProgress()));
  const rates: Record<string, ChapterRate> = {};
  for (const { name, chapter } of chapters) {
    const done = rows.filter(
      (r) => chapterCompletion(visible, name, r.progress || emptyProgress()).done,
    ).length;
    rates[name] = {
      done,
      total: rows.length,
      percent: rows.length ? (done / rows.length) * 100 : null,
      required: chapter.required,
      dueAt: chapter.dueAt,
    };
  }
  return {
    classId,
    count: rows.length,
    allDone: sums.filter((x) => x.total > 0 && x.done === x.total).length,
    overdue: rows.filter((r) =>
      chapters.some(
        ({ name }) => chapterCellState(visible, name, r.progress || emptyProgress(), now).overdue,
      ),
    ).length,
    doneSum: sums.reduce((s, n) => s + n.done, 0),
    totalSum: sums.reduce((s, n) => s + n.total, 0),
    averageDone: rows.length ? sums.reduce((s, n) => s + n.done, 0) / rows.length : null,
    requiredTotal: completion(visible, emptyProgress()).total,
    rates,
  };
}
/** Sum people and chapter denominators, never average class percentages. */
export function allClassCompletionSummary(summaries: ReturnType<typeof classCompletionSummary>[]) {
  const count = summaries.reduce((s, x) => s + x.count, 0);
  const rates: Record<string, ChapterRate> = {};
  for (const summary of summaries)
    for (const [name, rate] of Object.entries(summary.rates)) {
      const previous = rates[name];
      rates[name] = {
        done: (previous?.done || 0) + rate.done,
        total: (previous?.total || 0) + rate.total,
        percent: null,
        required: (previous?.required ?? false) || rate.required,
        dueAt: previous?.dueAt === rate.dueAt || !previous ? rate.dueAt : '各班不同',
      };
    }
  for (const rate of Object.values(rates))
    rate.percent = rate.total ? (rate.done / rate.total) * 100 : null;
  const doneSum = summaries.reduce((s, x) => s + x.doneSum, 0),
    totalSum = summaries.reduce((s, x) => s + x.totalSum, 0);
  return {
    classId: '全部班級',
    count,
    allDone: summaries.reduce((s, x) => s + x.allDone, 0),
    overdue: summaries.reduce((s, x) => s + x.overdue, 0),
    doneSum,
    totalSum,
    averageDone: count ? doneSum / count : null,
    requiredTotal: count ? totalSum / count : null,
    rates,
  };
}
export function matrixChapters(course: Course) {
  return orderedChapters(course).sort(
    (a, b) => Number(b.chapter.required) - Number(a.chapter.required),
  );
}
/** 匯出用的欄名：與固定欄位或別的單元同名時附上單元代碼，不讓後面的欄蓋掉前面的。 */
export function uniqueColumns(items: { name: string; label: string }[], reserved: readonly string[]) {
  const used = new Set(reserved),
    counts = new Map<string, number>();
  for (const { label } of items) counts.set(label, (counts.get(label) || 0) + 1);
  return new Map(
    items.map(({ name, label }) => {
      const base = counts.get(label)! > 1 || used.has(label) ? `${label}（${name}）` : label;
      let column = base;
      for (let i = 2; used.has(column); i++) column = `${base}-${i}`;
      used.add(column);
      return [name, column];
    }),
  );
}
const matrixColumns = ['姓名', '學號', '班級', '已完成', '應完成'];
export function matrixCsv(
  course: Course,
  classId: string,
  rows: CompletionStudent[],
  now = Date.now(),
  /** 之後還會加上的欄名，單元欄不得與其相同。 */
  reserved: readonly string[] = [],
): Record<string, string | number>[] {
  const visible = completionBoardCourse(course, classId),
    chapters = matrixChapters(visible),
    columns = uniqueColumns(
      chapters.map(({ name, chapter }) => ({ name, label: (chapter.title || name) + (chapter.required ? '' : '（選看）') })),
      [...matrixColumns, ...reserved],
    );
  return rows.map((r) => ({
    姓名: r.name,
    學號: r.studentId,
    班級: course.classNames?.[classId] || classId,
    已完成: completion(visible, r.progress).done,
    應完成: completion(visible, r.progress).total,
    ...Object.fromEntries(
      chapters.map(({ name }) => [
        columns.get(name)!,
        chapterCellLabel(chapterCellState(visible, name, r.progress, now)),
      ]),
    ),
  }));
}

export const boardStatuses = ['done', 'inProgress', 'notStarted', 'notOpen'] as const;
/** 只記狀態篩選；遮名不記憶，每次開啟一律遮名（教師 2026-11-05 11:35）。 */
export type BoardPreferences = { statuses: ChapterCellStatus[] };
// 新版預設列出全班，舊版記住的篩選不沿用，所以換新的鍵。
export const boardPreferenceKey = 'course-completion-board-display-v2';
export const defaultBoardPreferences = (): BoardPreferences => ({ statuses: [...boardStatuses] });
export function readBoardPreferences(storage: () => Pick<Storage, 'getItem'>): BoardPreferences {
  try {
    const value = JSON.parse(storage().getItem(boardPreferenceKey) ?? 'null');
    if (!Array.isArray(value?.statuses) || !value.statuses.length
        || !value.statuses.every((status: ChapterCellStatus) => boardStatuses.includes(status))) {
      return defaultBoardPreferences();
    }
    return {
      statuses: boardStatuses.filter((status) => value.statuses.includes(status)),
    };
  } catch {
    return defaultBoardPreferences();
  }
}
export function saveBoardPreferences(storage: () => Pick<Storage, 'setItem'>, value: BoardPreferences) {
  try {
    storage().setItem(boardPreferenceKey, JSON.stringify({ statuses: value.statuses }));
    return true;
  } catch {
    return false;
  }
}
export const maskStudentId = (id: string) => {
  const chars = Array.from(id.trim());
  return chars.length <= 3 ? '＊＊＊' : '＊＊＊' + chars.slice(-3).join('');
};
/** 姓名中間字改 O：呂O、呂O岑、四字以上保留首尾；英文名同規則（空白也遮）。 */
export function projectionName(name: string) {
  const chars = Array.from(name.trim());
  if (!chars.length) return '';
  if (chars.length === 1) return 'O';
  if (chars.length === 2) return chars[0] + 'O';
  return chars[0] + 'O'.repeat(chars.length - 2) + chars.at(-1);
}

/** Preserve the legacy key lookup when forClass has inferred chapters. */
export function completionBoardCourse(course: Course, classId: string) {
  const visible = forClass(course, classId);
  return course.chapters ? visible : { ...visible, chapters: undefined };
}

export function statusMatrix(course: Course, students: CompletionStudent[], statuses: readonly ChapterCellStatus[], now: number, onlyOverdue = false) {
  const chapters = matrixChapters(course);
  const all = boardStatuses.every((status) => statuses.includes(status));
  const rows = students.map((student) => {
    const cells = new Map(chapters.map(({ name }) => [name, chapterCellState(course, name, student.progress, now)]));
    for (const [name, cell] of cells) if (!statuses.includes(cell.state)) cells.delete(name);
    const required = [...cells.values()].filter((cell) => cell.eligible);
    return {
      student, cells,
      done: required.filter((cell) => cell.state === 'done').length,
      total: required.length,
      overdue: [...cells.values()].filter((cell) => cell.overdue).length,
    };
  }).filter((row) => (all || row.cells.size > 0) && (!onlyOverdue || row.overdue > 0));
  return { rows, chapters: all ? chapters : chapters.filter(({ name }) => rows.some((row) => row.cells.has(name))) };
}

/** 學生章節明細的逐項資料；完成判定與 chapterCompletion 共用。 */
export function chapterDetailItems(course: Course, name: string, p: Progress) {
  const categories = course.units
    .filter((u) => chapterName(u) === name)
    .map((unit) => {
      const entry = p.units?.[unit.id];
      return { unit, entry, done: !!unit.bankVersion && (entry?.best ?? -1) >= unit.threshold };
    });
  const activities = chapterRequiredActivityProgress(course, name, p).map((row) => {
    const { record, history, legacyUnitId } = activityRecord(course, name, row.activity.id, p);
    return { ...row, done: row.completed, position: record?.position || 0, history, legacyUnitId };
  });
  return { categories, activities };
}
/** 明細項目是否顯示：已完成者需勾「完成」；未完成者勾任一非完成狀態即顯示。 */
export function detailItemVisible(done: boolean, statuses: readonly ChapterCellStatus[]) {
  return done ? statuses.includes('done') : statuses.some((status) => status !== 'done');
}

/** 互動教材是否屬於有紀錄的新版（Antigravity 互動教材，materialVersion 以 -agN 結尾）。 */
export const recordedMaterial = (materialVersion: string | undefined) => /-ag\d+$/.test(materialVersion || '');
/** 題目分類細目：標出第一次達標的那一次（完整測驗、未離開畫面、分數達門檻）。 */
export function markFirstPass<T extends { score: number; mode: string; full: boolean; leftScreen?: boolean }>(rows: T[], threshold: number) {
  const i = rows.findIndex((r) => r.mode === 'quiz' && r.full && !r.leftScreen && r.score >= threshold);
  return rows.map((r, j) => ({ ...r, firstPass: j === i }));
}

/** 已考完的單元：底下的分類全部標為「已考完」（與學生首頁「已考完的單元」相同規則）。 */
export function archivedChapterNames(course: Course) {
  return orderedChapters(course)
    .filter(({ units }) => units.length > 0 && units.every((u) => unitVisibility(u) === 'archived'))
    .map(({ name }) => name);
}
/** 看板的範圍：先套班級，再拿掉該班已全部考完的單元。比較表、學生明細、單一活動與 CSV 共用。 */
export function currentClassCourse(published: Course, classId: string) {
  return withoutArchivedChapters(completionBoardCourse(published, classId));
}
/** 計入人數的學生：啟用且不是測試標記；尚未登入也算。 */
export const boardStudents = <T extends { enabled: boolean; test?: boolean }>(rows: T[]) =>
  rows.filter((r) => r.enabled === true && !r.test);
/** 看板用：拿掉已考完的單元，完成度只算剩下的單元；不改任何資料。 */
export function withoutArchivedChapters(course: Course): Course {
  const names = new Set(archivedChapterNames(course));
  if (!names.size) return course;
  return {
    ...course,
    units: course.units.filter((u) => !names.has(chapterName(u))),
    ...(course.chapters ? { chapters: Object.fromEntries(Object.entries(course.chapters).filter(([name]) => !names.has(name))) } : {}),
    ...(course.chapterOrder ? { chapterOrder: course.chapterOrder.filter((name) => !names.has(name)) } : {}),
  };
}
