import { HttpsError } from 'firebase-functions/v2/https';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { onCall } from './callable';
import { requireFeature } from './features';
import {
  assignmentActivity, assignmentPath, assignmentWindow, buildAssignmentSubmission,
  sameSubmission, summarizeAssignments, unlistedAssignments, validateAssignmentFiles, ASSIGNMENT_FILE_ID,
} from '../../shared/assignment';
import { reflectionProgress } from '../../shared/reflection';
import { chapterActivityKey, chaptersOf, normalizeProgress, safeCode, safeId } from '../../shared/model';
import type { AssignmentFile, AssignmentSubmission, Progress, Roster } from '../../shared/model';
import { withoutTiming } from '../../shared/timingStats';

/** 只用到的 Storage 介面；測試以記憶體替身注入。 */
export interface AssignmentBucket {
  file(path: string): {
    getMetadata(): Promise<[{ size?: string | number; contentType?: string }]>;
    delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
    download(): Promise<[Buffer]>;
    getSignedUrl(config: { action: 'read'; expires: number; version?: 'v4' }): Promise<[string]>;
  };
  getFiles(query: { prefix: string }): Promise<[{ name: string }[]]>;
}
const SIGNED_URL_MS = 15 * 60 * 1000;
const fail = (message: string): never => { throw new HttpsError('failed-precondition', message); };
const orFail = <T>(action: () => T): T => { try { return action(); } catch (e) { return fail((e as Error).message); } };

export function createAssignmentHandlers(
  db: Firestore,
  access: (req: any, id: string, teacher?: boolean) => Promise<any>,
  enrollmentRef: (courseId: string, email: string) => FirebaseFirestore.DocumentReference,
  rosterQuery: (courseId: string, c: any) => FirebaseFirestore.Query,
  options: any,
  bucket: () => AssignmentBucket,
) {
  function request(data: any) {
    const courseId = String(data?.courseId ?? ''), activityId = String(data?.activityId ?? ''), chapterId = data?.chapterId;
    if (!safeCode(courseId) || !safeId(activityId)) fail('識別碼格式錯誤');
    if (typeof chapterId !== 'string' || !chapterId || chapterId.length > 200 || chapterId.includes('/')) fail('單元名稱格式錯誤');
    const key = chapterActivityKey(chapterId, activityId);
    return { courseId, chapterId, activityId, key, responses: `courses/${courseId}/assignmentSubmissions/${key}/responses` };
  }
  async function student(req: any) {
    const r = request(req.data), { p, c } = await access(req, r.courseId);
    if (p.teacher) fail('教師預覽不能繳交或讀取學生作業');
    requireFeature(c, 'assignments');
    return { r, p, c };
  }
  const submitAssignment = onCall('submitAssignment', options, async (req) => {
    const { r, p, c } = await student(req);
    const uid = req.auth!.uid;
    const { config } = orFail(() => assignmentActivity(c.published, p.classId, r.chapterId, r.activityId));
    const ids = req.data?.fileIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > config.maxFiles || ids.some((x: unknown) => typeof x !== 'string' || !ASSIGNMENT_FILE_ID.test(x)))
      fail(`請上傳 1–${config.maxFiles} 個檔案`);
    // 以 Storage 實際中繼資料為準，不信任前端回報的類型與大小。
    const files: AssignmentFile[] = await Promise.all((ids as string[]).map(async (fileId) => {
      try {
        const [meta] = await bucket().file(assignmentPath(r.courseId, r.key, uid, fileId)).getMetadata();
        return { fileId, contentType: String(meta.contentType || '') as AssignmentFile['contentType'], size: Number(meta.size) };
      } catch { return fail('有檔案尚未上傳完成，請重新選擇後再送出'); }
    }));
    const checked = orFail(() => validateAssignmentFiles(files, config.maxFiles));
    const responseRef = db.doc(`${r.responses}/${uid}`), progressRef = db.doc(`courses/${r.courseId}/progress/${uid}`);
    const result = await db.runTransaction(async (tx) => {
      const [courseDoc, old, progressDoc, membership] = await Promise.all([
        tx.get(db.doc(`courses/${r.courseId}`)), tx.get(responseRef), tx.get(progressRef), tx.get(enrollmentRef(r.courseId, p.email)),
      ]);
      const course = courseDoc.data(), roster = membership.data();
      // 交易內重查名冊與開關，避免與名冊停用或關閉功能同時發生。
      if (!course || course.archived || course.rosterVersion !== 2 || !roster?.enabled || !course.published?.classIds?.includes(roster.classId))
        throw new HttpsError('permission-denied', '未列入此課程的啟用班級名冊');
      requireFeature(course, 'assignments');
      const now = Date.now();
      const { chapter: current, config: currentConfig } = orFail(() => assignmentActivity(course.published, roster.classId, r.chapterId, r.activityId));
      const previous = old.exists ? (old.data() as AssignmentSubmission) : null;
      // 交一次就不能改：完全相同的檔案清單（重複送出）回覆原紀錄；其餘由 buildAssignmentSubmission 拒收。
      if (previous && !currentConfig.allowResubmit && sameSubmission(previous, checked.map((f) => f.fileId)))
        return { response: previous, progress: withoutTiming(normalizeProgress(progressDoc.data() as Progress)) };
      const row = orFail(() => buildAssignmentSubmission(
        { ...roster, uid } as any, checked, previous,
        currentConfig, assignmentWindow(currentConfig, current.opensAt, now), now,
      ));
      const progress = reflectionProgress(normalizeProgress(progressDoc.data() as Progress), r.key, now);
      tx.set(responseRef, row);
      tx.set(progressRef, { ...progress, activityUpdatedAt: now, uid, classId: roster.classId, completionUpdatedAt: FieldValue.serverTimestamp() });
      return { response: row, progress: withoutTiming(progress) };
    });
    // 只留最新一版：交易成功後刪除資料夾內不在本次清單的檔案（含未送出的暫存）。
    const keep = new Set(result.response.fileIds);
    const [existing] = await bucket().getFiles({ prefix: assignmentPath(r.courseId, r.key, uid) });
    await Promise.all(existing.filter((f) => !keep.has(f.name.split('/').at(-1)!))
      .map((f) => bucket().file(f.name).delete({ ignoreNotFound: true }).catch((e) => console.warn('assignment cleanup', (e as Error).message))));
    return result;
  });
  const getMyAssignment = onCall('getMyAssignment', options, async (req) => {
    const { r, p, c } = await student(req);
    const { chapter, config } = orFail(() => assignmentActivity(c.published, p.classId, r.chapterId, r.activityId));
    const response = (await db.doc(`${r.responses}/${req.auth!.uid}`).get()).data() || null;
    return { response, window: assignmentWindow(config, chapter.opensAt, Date.now()), now: Date.now() };
  });
  function teacherActivity(c: any, r: ReturnType<typeof request>) {
    const activity = c.published && chaptersOf(c.published)[r.chapterId]?.activities.find((a: any) => a.id === r.activityId && a.type === 'assignment');
    if (!activity) fail('作業尚未發布');
    return activity;
  }
  const getAssignmentSubmissions = onCall('getAssignmentSubmissions', options, async (req) => {
    const r = request(req.data), { c } = await access(req, r.courseId, true);
    requireFeature(c, 'assignments');
    teacherActivity(c, r);
    const classId = req.data.classId ? String(req.data.classId) : '';
    if (classId && !c.published.classIds.includes(classId)) fail('班級不屬於已發布課程');
    const roster = (await rosterQuery(r.courseId, c).get()).docs.map((d) => d.data() as Roster)
      .filter((x) => x.enabled && c.published.classIds.includes(x.classId));
    const rows = (await db.collection(r.responses).get()).docs.map((d) => d.data() as AssignmentSubmission);
    // 以目前名冊的班級為準：繳交後轉班的學生仍對得到原本的檔案。
    return {
      ...summarizeAssignments(rows, roster.filter((x) => !classId || x.classId === classId)),
      unlisted: unlistedAssignments(rows.filter((x) => !classId || x.classCode === classId), roster),
    };
  });
  async function submittedFile(r: ReturnType<typeof request>, owner: string, fileId: string): Promise<AssignmentFile> {
    if (!safeId(owner) || !ASSIGNMENT_FILE_ID.test(fileId)) fail('檔案代碼格式錯誤');
    const response = (await db.doc(`${r.responses}/${owner}`).get()).data() as AssignmentSubmission | undefined;
    return response?.files.find((f) => f.fileId === fileId) || fail('找不到這個已繳交的檔案');
  }
  /** 短效（15 分鐘）簽章網址：教師看本課學生的已繳檔案；學生只看自己的已繳檔案。 */
  const assignmentFileUrl = onCall('assignmentFileUrl', options, async (req) => {
    const r = request(req.data), { p, c } = await access(req, r.courseId);
    requireFeature(c, 'assignments');
    const owner = p.teacher ? String(req.data.uid ?? '') : req.auth!.uid, fileId = String(req.data.fileId ?? '');
    if (p.teacher) teacherActivity(c, r);
    else orFail(() => assignmentActivity(c.published, p.classId, r.chapterId, r.activityId));
    const file = await submittedFile(r, owner, fileId);
    const expires = Date.now() + SIGNED_URL_MS;
    const [url] = await bucket().file(assignmentPath(r.courseId, r.key, owner, fileId)).getSignedUrl({ action: 'read', expires, version: 'v4' });
    return { url, expires, contentType: file.contentType };
  });
  /**
   * 教師打包 ZIP 用：逐檔回傳內容。bucket 未設 CORS，瀏覽器不能用 fetch 讀簽章網址，所以由後端讀取。
   * 單檔上限 10MB，base64 後約 13.4MB，低於 callable 32MB 回應上限；限制同時處理數以控制記憶體。
   */
  const assignmentFileContent = onCall('assignmentFileContent', { ...options, memory: '1GiB', concurrency: 8 }, async (req) => {
    const r = request(req.data), { c } = await access(req, r.courseId, true);
    requireFeature(c, 'assignments');
    teacherActivity(c, r);
    const owner = String(req.data.uid ?? ''), fileId = String(req.data.fileId ?? '');
    await submittedFile(r, owner, fileId);
    const [content] = await bucket().file(assignmentPath(r.courseId, r.key, owner, fileId)).download();
    return { data: content.toString('base64') };
  });
  return { submitAssignment, getMyAssignment, getAssignmentSubmissions, assignmentFileUrl, assignmentFileContent };
}
