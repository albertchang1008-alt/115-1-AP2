import type { Activity, Course } from './model';

export type CourseFeatures = {
  assessments: boolean;
  teachingConsole: boolean;
  classroomInteraction: boolean;
  zuvioExams: boolean;
  zuvioMood: boolean;
  attendance?: boolean;
  /** 帳號單一視窗（1.18.0，預設關）：同一帳號同時只有一個有效視窗。 */
  singleWindow?: boolean;
  /** 錯題處方籤（#85，預設關）。 */
  prescription?: boolean;
  /** 作業上傳（#94，預設關）。 */
  assignments?: boolean;
  readabilityOverlay?: boolean;
  readabilityOverlayExclusions?: string[];
};
export const featureNames = ['assessments', 'teachingConsole', 'classroomInteraction', 'zuvioExams', 'zuvioMood', 'attendance', 'singleWindow', 'prescription', 'assignments'] as const;
export type Feature = (typeof featureNames)[number];
export function featureEnabled(
  course: { features?: Partial<CourseFeatures> } | undefined,
  feature: Feature,
) {
  return course?.features?.[feature] === true;
}

/**
 * 給學生畫面與完成度計算用：`features.assignments` 不是 true 時，去掉作業上傳活動；不改動傳入物件，沒有可去掉的活動時回傳原物件。
 * features 要傳課程紀錄最上層的值（published 內的可能是舊的）。
 * 編輯、保存、發布、合併單元、驗證一律不可使用，否則作業活動會從資料裡消失。
 */
export function withoutDisabledActivities(course: Course, features: Partial<CourseFeatures> | undefined): Course {
  if (features?.assignments === true) return course;
  const has = (list?: Activity[]) => !!list?.some((a) => a.type === 'assignment');
  const strip = <T extends { activities: Activity[] }>(owner: T): T =>
    has(owner.activities) ? { ...owner, activities: owner.activities.filter((a) => a.type !== 'assignment') } : owner;
  if (![...Object.values(course.chapters || {}), ...(course.units || [])].some((x) => has(x.activities))) return course;
  return {
    ...course,
    units: course.units.map(strip),
    ...(course.chapters ? { chapters: Object.fromEntries(Object.entries(course.chapters).map(([name, chapter]) => [name, strip(chapter)])) } : {}),
  };
}

/** Persist all supported settings; missing readability settings are enabled by default. */
export function normalizeCourseFeatures(features?: Partial<CourseFeatures>) {
  return {
    ...Object.fromEntries(featureNames.map((key) => [key, features?.[key] === true])),
    readabilityOverlay: features?.readabilityOverlay !== false,
    readabilityOverlayExclusions: [...(features?.readabilityOverlayExclusions || [])],
  } as CourseFeatures;
}
export function courseFeaturesFromRecord(record: {
  features?: Partial<CourseFeatures>;
  draft?: { features?: Partial<CourseFeatures> };
  published?: { features?: Partial<CourseFeatures> };
}) {
  const fallback = record.draft?.features || record.published?.features;
  return normalizeCourseFeatures({
    ...record.features,
    readabilityOverlay: record.features?.readabilityOverlay ?? fallback?.readabilityOverlay ?? true,
    readabilityOverlayExclusions:
      record.features?.readabilityOverlayExclusions ?? fallback?.readabilityOverlayExclusions ?? [],
  });
}

export function courseFeaturesEqual(a?: Partial<CourseFeatures>, b?: Partial<CourseFeatures>) {
  const na = normalizeCourseFeatures(a);
  const nb = normalizeCourseFeatures(b);
  if (featureNames.some((key) => na[key] !== nb[key])) return false;
  if (na.readabilityOverlay !== nb.readabilityOverlay) return false;
  const ea = na.readabilityOverlayExclusions || [];
  const eb = nb.readabilityOverlayExclusions || [];
  return ea.length === eb.length && ea.every((item, idx) => item === eb[idx]);
}
