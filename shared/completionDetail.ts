// 完成度看板：單一活動名單與作答提醒。只用已讀進來的全班進度計算，不另外讀取。
import {
  activityRecord,
  itemStatusForCategory,
  isRequiredActivity,
  orderedChapters,
  parseCourseTime,
  unitVisibility,
  type Activity,
  type Course,
  type Unit,
} from './model';
import type { CompletionStudent } from './completionBoard';
import { isTestClass, type IntegrityRow, type IntegrityStudent } from './answerIntegrity';
import { timingUnitStats } from './timingStats';

export type ItemKind = 'material' | 'reading' | 'video' | 'link' | 'quiz';
export const itemKindLabels: Record<ItemKind, string> = {
  material: '互動教材',
  reading: '閱讀教材',
  video: '影片',
  link: '連結',
  quiz: '測驗',
};
/** 各類活動唯一可靠的時間；互動教材只有「開啟」時間，不能當成最後學習時間。 */
export const itemTimeLabels: Record<ItemKind, string> = {
  material: '最近開啟',
  reading: '最近儲存',
  video: '最近儲存',
  link: '最近儲存',
  quiz: '最近作答',
};
export interface BoardItem {
  key: string;
  chapter: string;
  title: string;
  kind: ItemKind;
  required: boolean;
  activity?: Activity;
  unit?: Unit;
}
const kindOf = (a: Activity): ItemKind | null =>
  a.type === 'html'
    ? a.tracking === 'interactive'
      ? 'material'
      : 'reading'
    : a.type === 'youtube'
      ? 'video'
      : a.type === 'link'
        ? 'link'
        : null;
/**
 * course 為 currentClassCourse 的結果。作業與反思在「報表與結算」查看，不列入；
 * 沒有題庫的次單元不列為測驗。
 */
export function boardItems(course: Course): { name: string; title: string; items: BoardItem[] }[] {
  return orderedChapters(course)
    .map(({ name, chapter, units }) => ({
      name,
      title: chapter.title || name,
      items: [
        ...(chapter.activities || []).flatMap((activity): BoardItem[] => {
          const kind = kindOf(activity);
          return kind
            ? [
                {
                  key: 'activity:' + activity.id,
                  chapter: name,
                  title: activity.title || activity.id,
                  kind,
                  required: chapter.required && isRequiredActivity(activity),
                  activity,
                },
              ]
            : [];
        }),
        ...units
          .filter((unit) => !!unit.bankVersion)
          .map(
            (unit): BoardItem => ({
              key: 'unit:' + unit.id,
              chapter: name,
              title: unit.title + (unitVisibility(unit) === 'archived' ? '（已考完）' : ''),
              kind: 'quiz',
              required: chapter.required,
              unit,
            }),
          ),
      ],
    }))
    .filter((x) => x.items.length > 0);
}

export type ItemState = 'done' | 'inProgress' | 'notStarted';
export const itemStateLabels: Record<ItemState, string> = {
  done: '已完成',
  inProgress: '進行中',
  notStarted: '未開始',
};
export interface ItemCell {
  state: ItemState;
  /** 單元尚未開放，且學生沒有任何紀錄。 */
  notOpen: boolean;
  /** 最近時間；沒有可靠紀錄時為 undefined，畫面顯示「—」。 */
  at?: number;
  firstDoneAt?: number;
  estimated?: boolean;
  best?: number;
  attempts?: number;
  /** 有走完紀錄，但正式的完成欄位沒有；狀態仍依公式 v3，不自行改為完成。 */
  mismatch?: boolean;
}
export function itemCell(course: Course, item: BoardItem, student: CompletionStudent, now: number): ItemCell {
  const p = student.progress,
    opens = orderedChapters(course).find((x) => x.name === item.chapter)?.chapter.opensAt;
  const closed = !!opens && parseCourseTime(opens) > now;
  const finish = (cell: Omit<ItemCell, 'notOpen'>): ItemCell => ({
    ...cell,
    notOpen: closed && cell.state === 'notStarted',
  });
  if (item.unit) {
    const entry = p.units?.[item.unit.id],
      status = itemStatusForCategory({ ...item.unit, opensAt: '' }, p, now).status;
    return finish({
      state: status === 'done' ? 'done' : status === 'partial' ? 'inProgress' : 'notStarted',
      at: entry?.updatedAt || undefined,
      ...((entry?.best ?? -1) >= 0 ? { best: entry!.best } : {}),
      attempts: entry?.attempts || 0,
    });
  }
  const { record, history } = activityRecord(course, item.chapter, item.activity!.id, p),
    // 沒有次數、只留下首次完成時間的舊紀錄，也是開過的證據。
    finished = !!history?.completions || !!history?.firstCompletedAt,
    started = !!record || !!history?.opens || finished;
  const state = record?.completed ? 'done' : started ? 'inProgress' : 'notStarted';
  return finish(
    item.kind === 'material'
      ? {
          state,
          at: history?.lastAt || undefined,
          firstDoneAt: history?.firstCompletedAt || undefined,
          ...(history?.estimated ? { estimated: true } : {}),
          ...(!record?.completed && finished ? { mismatch: true } : {}),
        }
      : { state, at: record?.updatedAt || undefined },
  );
}

export interface ReminderItem {
  unitId: string;
  title: string;
  medianSeconds: number | null;
  row: IntegrityRow;
}
export interface Reminder {
  /** 偏快、時間平均為分類數；未列成績為次數。 */
  fast: number;
  uniform: number;
  invalid: number;
  /** 有提醒的分類；同一分類兩種提醒只算一次。 */
  items: ReminderItem[];
}
/**
 * 與 getAnswerIntegrityStats 相同的母體與規則：啟用、非測試、有帳號，同一帳號只算一次；
 * 排除複習考。必須傳入全班，不能傳入搜尋或篩選後的名單，否則中位數會改變。
 */
export function answerReminders(course: Course, classId: string, students: CompletionStudent[]) {
  const byStudent = new Map<string, Reminder>(),
    missing = new Set<string>();
  if (isTestClass(classId)) return { byStudent, people: 0, missing: 0 };
  const people = [
    ...new Map(
      students
        .filter((s) => s.uid)
        .map((s): [string, IntegrityStudent] => [
          s.uid!,
          { uid: s.uid!, name: s.name, studentId: s.studentId, classId },
        ]),
    ).values(),
  ];
  const progress = new Map(students.flatMap((s) => (s.uid ? [[s.uid, s.progress] as const] : [])));
  for (const unit of course.units.filter((u) => !u.review)) {
    const stats = timingUnitStats(unit, people, progress, true);
    if (stats.missingTiming)
      for (const { uid } of people) {
        const entry = progress.get(uid)?.units?.[unit.id],
          t = entry?.timing;
        if (entry?.attempts && !(t?.schema === 1 && t.complete && t.classId === classId)) missing.add(uid);
      }
    for (const row of stats.rows) {
      if (!row.reasons.length && !row.invalidCount) continue;
      const r = byStudent.get(row.uid) || { fast: 0, uniform: 0, invalid: 0, items: [] };
      r.fast += Number(row.reasons.includes('fast'));
      r.uniform += Number(row.reasons.includes('uniform'));
      r.invalid += row.invalidCount;
      r.items.push({ unitId: unit.id, title: unit.title, medianSeconds: stats.medianSeconds, row });
      byStudent.set(row.uid, r);
    }
  }
  return { byStudent, people: byStudent.size, missing: missing.size };
}
export function reminderText(r: Reminder | undefined) {
  return r
    ? [
        r.fast && `偏快 ${r.fast} 類`,
        r.uniform && `時間平均 ${r.uniform} 類`,
        r.invalid && `未列成績 ${r.invalid} 次`,
      ].filter(Boolean) as string[]
    : [];
}
