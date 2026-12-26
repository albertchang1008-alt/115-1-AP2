// 完成度看板 V2 的計算契約：每班的「底」只存狀態代碼，顯示範圍與時間在讀取時才套用。
import {
  chapterCompletion,
  CURRENT_COMPLETION_FORMULA_VERSION,
  emptyProgress,
  orderedChapters,
  requiredActivities,
  type Course,
  type Progress,
} from './model';
import {
  chapterProgressState,
  completionBoardCourse,
  currentClassCourse,
  type ChapterRate,
} from './completionBoard';

/** 底的格式版本。曾停止寫入 completionUpdatedAt（例如後端退版）後重新啟用，要加 1 讓所有底失效。 */
export const BOARD_SCHEMA = 1;
/** d 完成、l 逾期完成、p 進行中、n 未開始；未開放與逾期隨時間改變，不存進底。 */
export type BoardCode = 'd' | 'l' | 'p' | 'n';
/** k 學號（名冊身分）、u 帳號（未登入為空字串）、s 依 chapters 順序每個單元一個代碼。 */
export interface BoardRow {
  k: string;
  u: string;
  s: string;
}
export interface BoardStates {
  chapters: string[];
  rows: BoardRow[];
}

const bySource = (a: unknown, b: unknown) => {
  const x = JSON.stringify(a),
    y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};
/**
 * 只列出會改變底的條件；傳入的課程須已依功能開關去掉停用的作業（completionCourse）。
 * 說明、標題、排序、開放時間與「目前／已考完」不在內，改了不需要重算。
 */
export function boardConditions(published: Course, classId: string) {
  const course = completionBoardCourse(published, classId);
  return [
    BOARD_SCHEMA,
    CURRENT_COMPLETION_FORMULA_VERSION,
    !!course.chapters,
    orderedChapters(course)
      .map(({ name, chapter, units }) => [
        name,
        !!chapter.required,
        chapter.threshold ?? null,
        chapter.dueAt || '',
        requiredActivities(chapter).map((a) => a.id).sort(),
        units.map((u) => [u.id, !!u.bankVersion]).sort(bySource),
        // 舊格式課程的活動鍵取決於該單元第一個分類。
        course.chapters ? '' : units[0]?.id || '',
      ])
      .sort(bySource),
  ];
}
export function boardChapters(published: Course, classId: string) {
  return orderedChapters(completionBoardCourse(published, classId)).map((x) => x.name);
}
/** course 為 completionBoardCourse 的結果。 */
export function boardCodes(course: Course, chapters: readonly string[], progress: Progress | undefined) {
  const p = progress || emptyProgress();
  return chapters
    .map((name): BoardCode => {
      const x = chapterProgressState(course, name, p);
      return x.result.done ? (x.lateDone ? 'l' : 'd') : x.started ? 'p' : 'n';
    })
    .join('');
}

export interface BoardSummary {
  classId: string;
  count: number;
  allDone: number;
  doneSum: number;
  totalSum: number;
  /** 沒有應完成單元（或沒有學生）時為 null，畫面顯示「—」。 */
  averageDone: number | null;
  requiredTotal: number | null;
  rates: Record<string, ChapterRate>;
}
/** 各班比較的資料；只有各班摘要，不含學生資料。由 getCompletionBoard 的回應展開。 */
export interface BoardResponse {
  /** 依課程順序；只在部分班級適用的單元也在內。 */
  chapters: { name: string; title: string }[];
  classes: {
    classId: string;
    status: 'ok' | 'stale' | 'unavailable';
    updatedAt: number;
    summary: BoardSummary | null;
    duplicateAccounts: number;
  }[];
  total: BoardSummary | null;
  incomplete: boolean;
  testClasses: string[];
}
/**
 * scope current：拿掉已考完的單元（看板）；all：全部已發布單元（AI 工具查詢沿用原範圍）。
 * 先套班級範圍，再判斷是否已考完：該班只剩已考完分類的單元，不算進目前完成率（舊看板順序相反）。
 */
export function boardSummary(
  published: Course,
  classId: string,
  base: BoardStates,
  scope: 'current' | 'all' = 'current',
): BoardSummary {
  const course = (scope === 'current' ? currentClassCourse : completionBoardCourse)(published, classId);
  const index = new Map(base.chapters.map((name, i) => [name, i]));
  const chapters = orderedChapters(course).map(({ name, chapter }) => {
    const at = index.get(name);
    if (at === undefined) throw Error('看板的底與目前單元不符');
    const { eligible, totalRequired } = chapterCompletion(course, name, emptyProgress());
    return { name, chapter, at, eligible, content: totalRequired > 0 };
  });
  const isDone = (row: BoardRow, at: number) => row.s[at] === 'd' || row.s[at] === 'l';
  const required = chapters.filter((x) => x.eligible),
    count = base.rows.length;
  const done = base.rows.map((row) => required.filter((x) => isDone(row, x.at)).length),
    doneSum = done.reduce((s, n) => s + n, 0);
  return {
    classId,
    count,
    allDone: required.length ? done.filter((n) => n === required.length).length : 0,
    doneSum,
    totalSum: required.length * count,
    averageDone: count && required.length ? doneSum / count : null,
    requiredTotal: required.length,
    rates: Object.fromEntries(
      chapters.map(({ name, chapter, at, content }) => {
        // 沒有題庫也沒有必做活動的單元，公式會判為完成；沒有可完成的項目就不列完成率。
        const n = content ? base.rows.filter((row) => isDone(row, at)).length : 0,
          total = content ? count : 0;
        return [
          name,
          {
            done: n,
            total,
            percent: total ? (n / total) * 100 : null,
            required: !!chapter.required,
            dueAt: chapter.dueAt || '',
          },
        ];
      }),
    ),
  };
}
/** 由已讀進全班進度的學生明細算出同一份摘要；與各班比較用同一個公式。 */
export function rowsSummary(
  published: Course,
  classId: string,
  rows: { progress: Progress }[],
) {
  const course = completionBoardCourse(published, classId),
    chapters = boardChapters(published, classId);
  return boardSummary(published, classId, {
    chapters,
    rows: rows.map((r) => ({ k: '', u: '', s: boardCodes(course, chapters, r.progress) })),
  });
}
/** 對到同一個帳號的多出列數；這些列都保留在名冊人數內，只標示供教師更正名冊。 */
export const duplicateAccounts = (rows: BoardRow[]) => {
  const used = rows.filter((row) => row.u).map((row) => row.u);
  return used.length - new Set(used).size;
};
/**
 * 以人數與機會數加總，不平均各班百分比；沒有應完成單元的班級只計人數，不進平均的分母。
 * 同一單元有的班必做、有的班選看時，單元完成率只算必做的班級；全部選看才以選看人數計算。
 */
export function boardTotal(summaries: BoardSummary[]): BoardSummary {
  const applicable = summaries.filter((s) => s.requiredTotal),
    people = applicable.reduce((s, x) => s + x.count, 0),
    sum = (key: 'count' | 'allDone' | 'doneSum' | 'totalSum') =>
      summaries.reduce((s, x) => s + x[key], 0);
  const rates: Record<string, ChapterRate> = {};
  const requiredNames = new Set(
    summaries.flatMap((s) => Object.keys(s.rates).filter((name) => s.rates[name].required)),
  );
  // 期限看所有適用的班級，不受完成率只算必做班影響。
  const dues = new Map<string, Set<string>>();
  for (const s of summaries)
    for (const [name, rate] of Object.entries(s.rates)) dues.set(name, (dues.get(name) || new Set()).add(rate.dueAt));
  for (const summary of summaries)
    for (const [name, rate] of Object.entries(summary.rates)) {
      if (requiredNames.has(name) && !rate.required) continue;
      const old = rates[name],
        done = (old?.done || 0) + rate.done,
        total = (old?.total || 0) + rate.total;
      rates[name] = {
        done,
        total,
        percent: total ? (done / total) * 100 : null,
        required: rate.required,
        dueAt: dues.get(name)!.size > 1 ? '各班不同' : rate.dueAt,
      };
    }
  return {
    classId: '全部班級',
    count: sum('count'),
    allDone: sum('allDone'),
    doneSum: sum('doneSum'),
    totalSum: sum('totalSum'),
    averageDone: people ? sum('doneSum') / people : null,
    requiredTotal: people ? sum('totalSum') / people : null,
    rates,
  };
}

/**
 * getCompletionBoard 實際傳輸的格式：單元名稱與期限只送一次，各班依 chapters 順序排成短資料。
 * marks：r 必做、o 選看、R／O 同前但沒有可完成的項目、- 不適用；done、due 依 marks 中適用的單元排列。
 */
export interface BoardPayload {
  /** 標題與名稱相同時省略標題。 */
  chapters: [name: string, title?: string][];
  dues: string[];
  classes: (Omit<BoardResponse['classes'][number], 'summary'> & {
    summary: null | { count: number; allDone: number; doneSum: number; eligible: number; marks: string; done: number[]; due: number[] };
  })[];
  withTotal: boolean;
  incomplete: boolean;
  testClasses: string[];
}
export function packBoard(board: Omit<BoardResponse, 'total'>, withTotal: boolean): BoardPayload {
  const chapters = board.chapters.filter(({ name }) => board.classes.some((x) => x.summary?.rates[name])),
    dues: string[] = [],
    dueIndex = (due: string) => (dues.includes(due) ? dues.indexOf(due) : dues.push(due) - 1);
  return {
    ...board,
    chapters: chapters.map(({ name, title }) => (title === name ? [name] : [name, title])),
    dues,
    classes: board.classes.map((x) => {
      const s = x.summary,
        shown = s ? chapters.flatMap(({ name }) => s.rates[name] || []) : [];
      return {
        ...x,
        summary: s && {
          count: s.count,
          allDone: s.allDone,
          doneSum: s.doneSum,
          eligible: s.requiredTotal || 0,
          marks: chapters
            .map(({ name }) => {
              const rate = s.rates[name],
                mark = rate?.required ? 'r' : 'o';
              return !rate ? '-' : s.count && !rate.total ? mark.toUpperCase() : mark;
            })
            .join(''),
          done: shown.map((rate) => rate.done),
          due: shown.map((rate) => dueIndex(rate.dueAt)),
        },
      };
    }),
    withTotal,
  };
}
export function unpackBoard({ chapters, dues, classes, withTotal, incomplete, testClasses }: BoardPayload): BoardResponse {
  const full = classes.map((x) => {
    const s = x.summary;
    if (!s) return { ...x, summary: null };
    const rates: Record<string, ChapterRate> = {};
    let at = 0;
    [...s.marks].forEach((mark, i) => {
      if (mark === '-') return;
      const done = s.done[at],
        total = mark === 'R' || mark === 'O' ? 0 : s.count;
      rates[chapters[i][0]] = {
        done,
        total,
        percent: total ? (done / total) * 100 : null,
        required: mark.toLowerCase() === 'r',
        dueAt: dues[s.due[at++]],
      };
    });
    const summary: BoardSummary = {
      classId: x.classId,
      count: s.count,
      allDone: s.allDone,
      doneSum: s.doneSum,
      totalSum: s.eligible * s.count,
      averageDone: s.count && s.eligible ? s.doneSum / s.count : null,
      requiredTotal: s.eligible,
      rates,
    };
    return { ...x, summary };
  });
  const summaries = full.flatMap((x) => (x.summary ? [x.summary] : []));
  return {
    chapters: chapters.map(([name, title = name]) => ({ name, title })),
    classes: full,
    total: withTotal && summaries.length ? boardTotal(summaries) : null,
    incomplete,
    testClasses,
  };
}
