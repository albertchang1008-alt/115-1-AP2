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
  const allowResubmit = c.allowResubmit ?? true;
  if (!time(opensAt) || !time(closesAt) || !dueAt || !time(dueAt)) throw Error('作業需設定有效的截止時間（開放與最後收件時間可留白）');
  if (opensAt && parseCourseTime(opensAt) >= parseCourseTime(dueAt)) throw Error('作業開放時間需早於截止時間');
  if (closesAt && parseCourseTime(closesAt) < parseCourseTime(dueAt)) throw Error('最後收件時間不能早於截止時間');
  if (!Number.isInteger(maxFiles) || maxFiles < 1 || maxFiles > ASSIGNMENT_LIMITS.maxFiles) throw Error(`作業檔數上限需為 1–${ASSIGNMENT_LIMITS.maxFiles}`);
  if (typeof allowResubmit !== 'boolean') throw Error('作業交件規則設定無效');
  return { opensAt, dueAt, closesAt, maxFiles, allowResubmit };
}
export function assignmentTemplate(now = Date.now()): AssignmentConfig {
  const due = new Date(now + 7 * 864e5).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 10);
  return { opensAt: '', dueAt: `${due}T23:59`, closesAt: '', maxFiles: ASSIGNMENT_LIMITS.maxFiles, allowResubmit: true };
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
  if (old && !config.allowResubmit) throw Error('這份作業交一次就不能改，先前已經送出，不能再交');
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
/** 交一次就不能改時，同一批檔案重複送出（連點、弱網重試）視為同一次，不當成重交。 */
export function sameSubmission(old: AssignmentSubmission, fileIds: string[]) {
  return old.fileIds.length === fileIds.length && fileIds.every((id) => old.fileIds.includes(id));
}
export type AssignmentRow = {
  uid: string; studentId: string; name: string; classId: string;
  status: 'submitted' | 'late' | 'missing'; submittedAt: number; fileCount: number; files: AssignmentFile[]; submitCount: number;
};
const matches = (r: Roster, x: AssignmentSubmission) => (!!r.uid && x.uid === r.uid) || (!!r.studentId && x.studentId === r.studentId);
/** 對不到任何啟用名冊（停用或改學號）的繳交份數；總表與 ZIP 都不含這些，需提示教師。 */
export function unlistedAssignments(rows: AssignmentSubmission[], roster: Roster[]) {
  return rows.filter((x) => !roster.some((r) => matches(r, x))).length;
}
/** 同一學號可能有多筆不同 uid 的繳交（換 Google 帳號）：取最新送出的一筆；時間相同時以名冊目前的 uid 為準。 */
function latestSubmission(rows: AssignmentSubmission[], r: Roster) {
  return rows.filter((x) => matches(r, x)).reduce<AssignmentSubmission | undefined>((best, x) =>
    !best || x.submittedAt > best.submittedAt || (x.submittedAt === best.submittedAt && !!r.uid && x.uid === r.uid) ? x : best, undefined);
}
/** 名冊每人一列；名冊外的舊繳交不列入，份數由 unlistedAssignments 另計。總表、作品牆、ZIP 與檢視檔案都用這裡選出的同一筆。 */
export function summarizeAssignments(rows: AssignmentSubmission[], roster: Roster[]) {
  const list = roster.map((r): AssignmentRow => {
    const s = latestSubmission(rows, r);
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
/** 單一 ZIP 的檔案總量上限；超過就分成數個，避免瀏覽器記憶體不足。 */
export const ASSIGNMENT_ZIP_LIMIT = 200 * MB;
export type AssignmentZipEntry = { uid: string; fileId: string; size: number; name: string; submittedAt: number };
/** 檔名不可用的字元、控制字元與會改變顯示方向的字元一律換成底線。 */
const cleanName = (v: string) => v.normalize('NFC')
  .replace(/[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '_')
  .replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 60);
/** 檔名「學號_姓名_序號.副檔名」；同名（例如缺學號）時加註，不互相覆蓋。 */
export function assignmentZipEntries(rows: AssignmentRow[]): AssignmentZipEntry[] {
  const used = new Set<string>();
  return rows.flatMap((r) => r.files.map((f, i) => {
    const base = `${cleanName(r.studentId) || '無學號'}_${cleanName(r.name) || '無姓名'}_${i + 1}`;
    const ext = f.contentType === 'application/pdf' ? 'pdf' : f.contentType === 'image/png' ? 'png' : 'jpg';
    let name = `${base}.${ext}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}(${n}).${ext}`;
    used.add(name.toLowerCase());
    return { uid: r.uid, fileId: f.fileId, size: f.size, name, submittedAt: r.submittedAt };
  }));
}
export function splitAssignmentZip(entries: AssignmentZipEntry[], limit: number = ASSIGNMENT_ZIP_LIMIT) {
  const parts: AssignmentZipEntry[][] = [];
  let size = 0;
  for (const e of entries) {
    if (!parts.length || size + e.size > limit) { parts.push([]); size = 0; }
    parts[parts.length - 1].push(e);
    size += e.size;
  }
  return parts;
}
export type AssignmentWallItem = { label: string; uid: string; name: string; file: AssignmentFile };
/** 作品牆：編號依隨機檔案代碼排序，不照學號，投影時無法由順序推回學生。 */
export function assignmentWall(rows: AssignmentRow[]): AssignmentWallItem[] {
  return rows.filter((r) => r.files.length)
    .sort((a, b) => (a.files[0].fileId < b.files[0].fileId ? -1 : 1))
    .flatMap((r, n) => r.files.map((file, i) => ({ label: `作品 ${n + 1}${r.files.length > 1 ? `-${i + 1}` : ''}`, uid: r.uid, name: r.name, file })));
}
/** 前端壓縮：長邊縮到 2000px 以內，不放大。 */
export function scaledSize(width: number, height: number, longEdge: number = ASSIGNMENT_LIMITS.longEdge) {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
