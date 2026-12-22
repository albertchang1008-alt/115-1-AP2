// 作業上傳測試替身：沿用反思的交易式 Firestore 替身，加上記憶體 Storage。
const reflection = require('./reflection-memory.cjs');
/** 正式 Firestore 交易可序列化：同一文件的並行交易會重跑。替身以排隊執行得到相同結果；真的並行在 assignment:emulator 驗證。 */
function memoryDb() {
  const ctx = reflection.memoryDb(), { getFirestore } = require('firebase-admin/firestore'), db = getFirestore(), run = db.runTransaction;
  let queue = Promise.resolve();
  db.runTransaction = (fn) => { const next = queue.then(() => run(fn)); queue = next.catch(() => {}); return next; };
  return ctx;
}
const courseId = 'assignment-test', chapterId = '心臟基礎', activityId = 'homework';
const key = `chapter:${chapterId}_${activityId}`;
const taipei = (ms) => new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(0, 16).replace(' ', 'T');
const hour = 3600e3;
function memoryBucket() {
  const files = new Map(), deleted = [];
  const bucket = {
    files, deleted,
    put(path, contentType, size, content) { files.set(path, { contentType, size, content }); },
    file: (path) => ({
      getMetadata: async () => { if (!files.has(path)) throw Error('No such object'); const f = files.get(path); return [{ contentType: f.contentType, size: String(f.size) }]; },
      delete: async () => { deleted.push(path); files.delete(path); },
      download: async () => { if (!files.has(path)) throw Error('No such object'); const f = files.get(path); return [f.content || Buffer.alloc(f.size, 7)]; },
      getSignedUrl: async ({ expires }) => [`https://signed.test/${encodeURIComponent(path)}?expires=${expires}`],
    }),
    getFiles: async ({ prefix }) => [[...files.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }))],
  };
  return bucket;
}
function seed(ctx, assignment = {}, extra = {}) {
  const now = Date.now();
  const activity = {
    id: activityId, type: 'assignment', title: '心臟構造手繪圖', description: '拍照上傳手繪心臟構造圖', phase: 'after', url: '', required: true,
    assignment: { opensAt: '', dueAt: taipei(now + 24 * hour), closesAt: '', maxFiles: 5, ...assignment },
  };
  const chapter = { title: chapterId, description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [activity] };
  const course = {
    id: courseId, title: '作業上傳測試課程', term: '115-1', description: '', sheetsUrl: '', classIds: ['護二甲', '護二乙'],
    units: [{ id: 'heart', title: '心臟構造', group: chapterId, bankVersion: 'v1', activities: [], required: true, threshold: 80, opensAt: '', dueAt: '' }],
    chapters: { [chapterId]: chapter }, chapterOrder: [chapterId],
  };
  ctx.data.set('courses/' + courseId, {
    teacherIds: ['teacher'], rosterVersion: 2, features: { assignments: true },
    draft: structuredClone(course), published: structuredClone(course), classIds: course.classIds, ...extra,
  });
  for (const [email, studentId, name, classId, enabled = true] of [
    ['student@example.edu', 'T001', '測試甲', '護二甲'],
    ['missing@example.edu', 'T002', '測試乙', '護二甲'],
    ['other@example.edu', 'T003', '測試丙', '護二乙'],
    ['off@example.edu', 'T004', '測試丁', '護二甲', false],
  ])
    ctx.data.set(`enrollments/${courseId}__${email}`, { courseId, email, studentId, name, classId, enabled });
  return { course, activity };
}
function auth(role = 'student') {
  if (role === 'teacher') return { uid: 'teacher', token: { teacher: true, email: 'teacher@example.edu' } };
  if (role === 'otherTeacher') return { uid: 'stranger', token: { teacher: true, email: 'stranger@example.edu' } };
  const email = { student: 'student@example.edu', other: 'other@example.edu', off: 'off@example.edu', outsider: 'no@example.edu' }[role];
  return { uid: role + '-uid', token: { email, email_verified: true, firebase: { sign_in_provider: 'google.com' } } };
}
const request = (fileIds = [], more = {}) => ({ courseId, chapterId, activityId, fileIds, ...more });
const path = (uid, fileId) => `courses/${courseId}/assignments/${key}/${uid}/${fileId}`;
module.exports = { memoryDb, memoryBucket, seed, auth, request, path, courseId, chapterId, activityId, key, taipei, hour };
