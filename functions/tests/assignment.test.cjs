const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-course-platform' });
const f = require('../lib/functions/src/index.js');
const h = require('./helpers/assignment-memory.cjs');
const MB = 1024 * 1024;
const responsePath = (uid = 'student-uid') => `courses/${h.courseId}/assignmentSubmissions/${h.key}/responses/${uid}`;
function setup(assignment, extra) {
  const ctx = h.memoryDb(), bucket = h.memoryBucket();
  h.seed(ctx, assignment, extra);
  const api = f.assignmentHandlersFor(() => bucket);
  const run = (name, data, role = 'student') => api[name].run({ auth: h.auth(role), data });
  const upload = (fileId, type = 'image/jpeg', size = MB, uid = 'student-uid') => { bucket.put(h.path(uid, fileId), type, size); return fileId; };
  return { ctx, bucket, run, upload };
}
test('準時繳交：伺服器核對檔案、寫繳交紀錄與完成度同一筆交易、保存期限、無 undefined', async () => {
  const { ctx, run, upload } = setup();
  try {
    const ids = [upload('photo-aaaaaa'), upload('report-pdf-1', 'application/pdf', 8 * MB)];
    const r = await run('submitAssignment', h.request(ids));
    assert.equal(r.response.late, false);
    assert.equal(r.response.studentId, 'T001');
    assert.deepEqual(r.response.fileIds, ids);
    assert.equal(r.response.submitHistory.length, 1);
    assert.equal(r.progress.activities[h.key].completed, true);
    assert.deepEqual(ctx.transactions.at(-1), [responsePath(), `courses/${h.courseId}/progress/student-uid`]);
    const due = ctx.data.get('courses/' + h.courseId).published.chapters['心臟基礎'].activities[0].assignment.dueAt;
    const retain = new Date(Date.parse(due + '+08:00')); retain.setUTCMonth(retain.getUTCMonth() + 6);
    assert.equal(r.response.retainUntil, retain.getTime());
    assert(!JSON.stringify(r).includes('@'), '繳交紀錄不存信箱');
    const mine = await run('getMyAssignment', h.request());
    assert.equal(mine.window, 'open');
    assert.equal(mine.response.files.length, 2);
  } finally { ctx.restore(); }
});
test('遲交與關閉：截止後到最後收件前標遲交，最後收件後拒收；未設最後收件＝截止即關', async () => {
  const now = Date.now();
  let s = setup({ dueAt: h.taipei(now - 2 * h.hour), closesAt: h.taipei(now + 2 * h.hour) });
  try {
    const r = await s.run('submitAssignment', h.request([s.upload('late-photo-1')]));
    assert.equal(r.response.late, true);
  } finally { s.ctx.restore(); }
  s = setup({ opensAt: h.taipei(now - 5 * h.hour), dueAt: h.taipei(now - 3 * h.hour), closesAt: h.taipei(now - 2 * h.hour) });
  try {
    await assert.rejects(s.run('submitAssignment', h.request([s.upload('late-photo-2')])), /最後收件/);
    assert.equal(s.ctx.data.has(responsePath()), false);
  } finally { s.ctx.restore(); }
  s = setup({ dueAt: h.taipei(now - h.hour) });
  try {
    await assert.rejects(s.run('submitAssignment', h.request([s.upload('late-photo-3')])), /最後收件/);
    assert.equal((await s.run('getMyAssignment', h.request())).window, 'closed');
  } finally { s.ctx.restore(); }
  s = setup({ opensAt: h.taipei(now + h.hour), dueAt: h.taipei(now + 5 * h.hour) });
  try {
    await assert.rejects(s.run('submitAssignment', h.request([s.upload('early-photo')])), /尚未開放/);
  } finally { s.ctx.restore(); }
});
test('重交只留最新一版：刪除舊檔與未送出暫存，保留每次送出時間與首次送出時間', async () => {
  const { ctx, bucket, run, upload } = setup();
  try {
    const first = await run('submitAssignment', h.request([upload('first-file-1'), upload('first-file-2')]));
    upload('abandoned-01');
    await new Promise((r) => setTimeout(r, 5));
    const second = await run('submitAssignment', h.request([upload('second-file1', 'image/png', 2 * MB)]));
    assert.deepEqual([...bucket.files.keys()], [h.path('student-uid', 'second-file1')]);
    assert.equal(bucket.deleted.length, 3);
    assert.equal(second.response.submitHistory.length, 2);
    assert.equal(second.response.firstSubmittedAt, first.response.submittedAt);
    assert(second.response.submittedAt > first.response.submittedAt);
  } finally { ctx.restore(); }
});
test('數量、總量、類型、單檔上限與未上傳檔案皆拒收', async () => {
  const { ctx, run, upload } = setup({ maxFiles: 3 });
  try {
    await assert.rejects(run('submitAssignment', h.request(['a1', 'b2', 'c3', 'd4'].map((x) => upload('count-file-' + x)))), /1–3 個檔案/);
    await assert.rejects(run('submitAssignment', h.request([])), /1–3 個檔案/);
    await assert.rejects(run('submitAssignment', h.request(['pdf-total-1', 'pdf-total-2', 'pdf-total-3'].map((x) => upload(x, 'application/pdf', 7 * MB)))), /合計最多 20MB/);
    await assert.rejects(run('submitAssignment', h.request([upload('big-photo-1', 'image/jpeg', 6 * MB)])), /照片每張最多 5MB/);
    await assert.rejects(run('submitAssignment', h.request([upload('word-file-1', 'application/msword')])), /只收/);
    await assert.rejects(run('submitAssignment', h.request(['never-uploaded'])), /尚未上傳完成/);
    await assert.rejects(run('submitAssignment', h.request(['../escape-path'])), /1–3 個檔案/);
    assert.equal(ctx.data.has(responsePath()), false);
  } finally { ctx.restore(); }
});
test('權限：非名冊、停用名冊、功能未開、教師預覽皆拒；只能用自己資料夾的檔案', async () => {
  const { ctx, run, upload } = setup();
  try {
    upload('student-file', 'image/jpeg', MB);
    await assert.rejects(run('submitAssignment', h.request(['student-file']), 'outsider'), /名冊/);
    await assert.rejects(run('submitAssignment', h.request(['student-file']), 'off'), /名冊/);
    await assert.rejects(run('submitAssignment', h.request(['student-file']), 'other'), /尚未上傳完成/);
    await assert.rejects(run('submitAssignment', h.request(['student-file']), 'teacher'), /教師預覽/);
    ctx.data.get('courses/' + h.courseId).features.assignments = false;
    await assert.rejects(run('submitAssignment', h.request(['student-file'])), /尚未開放此功能/);
  } finally { ctx.restore(); }
});
test('教師收件總表：名冊每人一列、依班級篩選、簽章網址 15 分鐘、他課教師與學生互看皆拒', async () => {
  const { ctx, run, upload } = setup({ dueAt: h.taipei(Date.now() - h.hour), closesAt: h.taipei(Date.now() + h.hour) });
  try {
    await run('submitAssignment', h.request([upload('late-photo-9')]));
    const all = await run('getAssignmentSubmissions', h.request(), 'teacher');
    assert.deepEqual(all.counts, { submitted: 0, late: 1, missing: 2, roster: 3 });
    const a = await run('getAssignmentSubmissions', h.request([], { classId: '護二甲' }), 'teacher');
    assert.deepEqual(a.rows.map((r) => [r.studentId, r.status]), [['T001', 'late'], ['T002', 'missing']]);
    const before = Date.now();
    const signed = await run('assignmentFileUrl', h.request([], { uid: 'student-uid', fileId: 'late-photo-9' }), 'teacher');
    assert(signed.expires - before <= 15 * 60e3 + 1000 && signed.expires - before >= 15 * 60e3 - 1000);
    await assert.rejects(run('assignmentFileUrl', h.request([], { uid: 'student-uid', fileId: 'not-submitted' }), 'teacher'), /找不到/);
    await assert.rejects(run('getAssignmentSubmissions', h.request(), 'otherTeacher'), /未獲授權/);
    await assert.rejects(run('getAssignmentSubmissions', h.request(), 'student'), /課程未開放/);
    // 學生只能拿自己的檔案；傳別人的 uid 也只查自己的資料夾。
    assert((await run('assignmentFileUrl', h.request([], { fileId: 'late-photo-9' }))).url.includes('student-uid'));
    await assert.rejects(run('assignmentFileUrl', h.request([], { uid: 'student-uid', fileId: 'late-photo-9' }), 'other'), /找不到/);
  } finally { ctx.restore(); }
});
test('saveActivity 不能直接把作業標成完成', async () => {
  const { ctx } = setup();
  try {
    await assert.rejects(f.saveActivity.run({ auth: h.auth(), data: { courseId: h.courseId, chapterName: h.chapterId, activityId: h.activityId, position: 0, completed: true } }), /作業需上傳/);
  } finally { ctx.restore(); }
});
