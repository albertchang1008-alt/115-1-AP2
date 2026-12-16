import type {
  AssignmentConfig,
  AssignmentContentType,
  AssignmentFile,
  AssignmentSubmission,
  Course,
  Roster,
} from './model';
import { chaptersOf, forClass, parseCourseTime } from './model';

const MB = 1024 * 1024;
/** 與 storage.rules 一致：照片 5MB、PDF 10MB；一次送出合計 20MB、最多 5 個檔。 */
export const ASSIGNMENT_LIMITS = { photo: 5 * MB, pdf: 10 * MB, total: 20 * MB, maxFiles: 5, longEdge: 2000 } as const;
export const ASSIGNMENT_TYPES: AssignmentContentType[] = ['image/jpeg', 'image/png', 'application/pdf'];
export const ASSIGNMENT_FILE_ID = /^[A-Za-z0-9_-]{10,64}$/;
export type AssignmentWindow = 'notOpen' | 'open' | 'late' | 'closed';

const time = (v: unknown) => typeof v === 'string' && (!v || Number.isFinite(parseCourseTime(v)));
export function validateAssignmentConfig(value: unknown): AssignmentConfig {
  const c = (value || {}) as Partial<AssignmentConfig>;
  const opensAt = c.opensAt ?? '', dueAt = c.dueAt ?? '', closesAt = c.closesAt ?? '', maxFiles = c.maxFiles ?? ASSIGNMENT_LIMITS.maxFiles;
  if (!time(opensAt) || !time(closesAt) || !dueAt || !time(dueAt)) throw Error('作業需設定有效的截止時間（開放與最後收件時間可留白）');
  if (opensAt && parseCourseTime(opensAt) >= parseCourseTime(dueAt)) throw Error('作業開放時間需早於截止時間');
  if (closesAt && parseCourseTime(closesAt) < parseCourseTime(dueAt)) throw Error('最後收件時間不能早於截止時間');
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > ASSIGNMENT_LIMITS.maxFiles) throw Error(`作業檔數上限需為 1–${ASSIGNMENT_LIMITS.maxFiles}`);
  return { opensAt, dueAt, closesAt, maxFiles };
}
export function assignmentTemplate(now = Date.now()): AssignmentConfig {
  const due = new Date(now + 7 * 864e5).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 10);
  return { opensAt: '', dueAt: `${due}T23:59`, closesAt: '', maxFiles: ASSIGNMENT_LIMITS.maxFiles };
}
/** 伺服器時間判定：開放前、準時、遲交（截止後到最後收件前）、已關閉。 */
export function assignmentWindow(config: AssignmentConfig, chapterOpensAt: string, now: number): AssignmentWindow {
  const opens = parseCourseTime(config.opensAt || chapterOpensAt), due = parseCourseTime(config.dueAt);
  const closes = config.closesAt ? parseCourseTime(config.closesAt) : due;
  if (opens > now) return 'notOpen';
  if (now >= closes && now >= due) return 'closed';
  return now < due ? 'open' : 'late';
}
/** 讀 forClass，隱藏單元與班級限制不能繞過。 */
export function assignmentActivity(course: Course | undefined, classId: string, chapterId: string, activityId: string) {
  if (!course) throw Error('課程尚未發布');
  const chapter = chaptersOf(forClass(course, classId))[chapterId];
  const activity = chapter?.activities.find((a) => a.id === activityId);
  if (!chapter || !activity || activity.type !== 'assignment') throw Error('作業未發布或該班不可見');
  if (parseCourseTime(chapter.opensAt) > Date.now()) throw Error('單元尚未開放');
  return { chapter, activity, config: validateAssignmentConfig(activity.assignment) };
}
export function assignmentFileLimit(contentType: string) {
  return contentType === 'application/pdf' ? ASSIGNMENT_LIMITS.pdf : ASSIGNMENT_LIMITS.photo;
}
export function validateAssignmentFiles(files: AssignmentFile[], maxFiles: number) {
  if (!files.length) throw Error('請至少上傳一個檔案');
  if (files.length > Math.min(maxFiles, ASSIGNMENT_LIMITS.maxFiles)) throw Error(`最多上傳 ${maxFiles} 個檔案`);
  if (new Set(files.map((f) => f.fileId)).size !== files.length) throw Error('檔案重複');
  for (const f of files) {
    if (!ASSIGNMENT_FILE_ID.test(f.fileId)) throw Error('檔案代碼格式錯誤');
    if (!ASSIGNMENT_TYPES.includes(f.contentType)) throw Error('只收 JPG、PNG 照片或 PDF');
    if (!Number.isFinite(f.size) || f.size <= 0 || f.size > assignmentFileLimit(f.contentType))
      throw Error(f.contentType === 'application/pdf' ? 'PDF 每個最多 10MB' : '照片每張最多 5MB');
  }
  if (files.reduce((n, f) => n + f.size, 0) > ASSIGNMENT_LIMITS.total) throw Error('一次送出的檔案合計最多 20MB');
  return files.map(({ fileId, contentType, size }) => ({ fileId, contentType, size }));
}
/** 尚無學期結束日欄位：以截止日（台北）加 6 個月為保存期限，P3 排程依此刪檔。 */
export function assignmentRetainUntil(config: AssignmentConfig) {
  const d = new Date(parseCourseTime(config.dueAt));
  d.setUTCMonth(d.getUTCMonth() + 6);
  return d.getTime();
}
export function assignmentPath(courseId: string, key: string, uid: string, fileId = '') {
  return `courses/${courseId}/assignments/${key}/${uid}/${fileId}`;
}
export function buildAssignmentSubmission(
  identity: { uid: string; classId: string; studentId?: string; name?: string },
  files: AssignmentFile[],
  old: AssignmentSubmission | null,
  config: AssignmentConfig,
  window: AssignmentWindow,
  now: number,
): AssignmentSubmission {
  if (window === 'notOpen') throw Error('作業尚未開放');
  if (window === 'closed') throw Error('已超過最後收件時間，不能再繳交');
  return {
    uid: identity.uid,
    classCode: identity.classId,
    studentId: identity.studentId || '',
    name: identity.name || '',
    files,
    fileIds: files.map((f) => f.fileId),
    submittedAt: now,
    firstSubmittedAt: old?.firstSubmittedAt || now,
    submitHistory: [...(old?.submitHistory || []), now].slice(-50),
    late: window === 'late',
    retainUntil: assignmentRetainUntil(config),
  };
}
export type AssignmentRow = {
  uid: string; studentId: string; name: string; classId: string;
  status: 'submitted' | 'late' | 'missing'; submittedAt: number; fileCount: number; files: AssignmentFile[]; submitCount: number;
};
/** 名冊每人一列；名冊外的舊繳交不顯示（停用或轉班者由教師另查）。 */
export function summarizeAssignments(rows: AssignmentSubmission[], roster: Roster[]) {
  const list = roster.map((r): AssignmentRow => {
    const s = rows.find((x) => (r.uid && x.uid === r.uid) || (r.studentId ? x.studentId === r.studentId : false));
    return {
      uid: s?.uid || '', studentId: r.studentId, name: r.name, classId: r.classId,
      status: !s ? 'missing' : s.late ? 'late' : 'submitted',
      submittedAt: s?.submittedAt || 0, fileCount: s?.files.length || 0, files: s?.files || [], submitCount: s?.submitHistory.length || 0,
    };
  }).sort((a, b) => a.classId.localeCompare(b.classId) || a.studentId.localeCompare(b.studentId));
  const count = (s: AssignmentRow['status']) => list.filter((r) => r.status === s).length;
  return { rows: list, counts: { submitted: count('submitted'), late: count('late'), missing: count('missing'), roster: list.length } };
}
const statusLabel = { submitted: '已交', late: '遲交', missing: '未交' } as const;
export function assignmentSheet(rows: AssignmentRow[]) {
  return [
    ['學號', '姓名', '班級', '狀態', '繳交時間', '遲交', '檔數'],
    ...rows.map((r) => [
      r.studentId, r.name, r.classId, statusLabel[r.status],
      r.submittedAt ? new Date(r.submittedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16) : '',
      r.status === 'late' ? '是' : '', r.fileCount,
    ]),
  ];
}
/** 前端壓縮：長邊縮到 2000px 以內，不放大。 */
export function scaledSize(width: number, height: number, longEdge: number = ASSIGNMENT_LIMITS.longEdge) {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
