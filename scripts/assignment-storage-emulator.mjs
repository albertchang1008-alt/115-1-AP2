// 作業上傳 storage.rules 實測：只在 demo 專案＋本機 Firestore／Storage emulator 執行。
// npm run assignment:emulator
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { ref, uploadBytes, getBytes, deleteObject } from 'firebase/storage';

const projectId = process.env.GCLOUD_PROJECT || 'demo-assignment-rules';
if (!projectId.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIREBASE_STORAGE_EMULATOR_HOST || ''))
  throw Error('Only run on a loopback Storage emulator and demo project.');
const [sHost, sPort] = process.env.FIREBASE_STORAGE_EMULATOR_HOST.split(':');
const [fHost, fPort] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const env = await initializeTestEnvironment({
  projectId,
  firestore: { host: fHost, port: Number(fPort), rules: fs.readFileSync('firestore.rules', 'utf8') },
  storage: { host: sHost, port: Number(sPort), rules: fs.readFileSync('storage.rules', 'utf8') },
});
const courseId = 'assign-rules', key = 'chapter:心臟基礎_homework', MB = 1024 * 1024;
const course = (over = {}) => ({ teacherIds: ['teacher'], rosterVersion: 2, features: { assignments: true }, published: { classIds: ['A'] }, ...over });
await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore();
  await setDoc(doc(db, 'courses', courseId), course());
  await setDoc(doc(db, 'courses', 'other-course'), course({ teacherIds: ['stranger'] }));
  await setDoc(doc(db, 'enrollments', `${courseId}__me@example.edu`), { courseId, classId: 'A', enabled: true });
  await setDoc(doc(db, 'enrollments', `${courseId}__off@example.edu`), { courseId, classId: 'A', enabled: false });
  await setDoc(doc(db, 'enrollments', `${courseId}__moved@example.edu`), { courseId, classId: 'Z', enabled: true });
  await setDoc(doc(db, `courses/${courseId}/assignmentSubmissions/${key}/responses/me`), { fileIds: ['submitted-01'] });
});
await env.withSecurityRulesDisabled(async (ctx) => {
  for (const id of ['submitted-01', 'draft-file-01']) await uploadBytes(ref(ctx.storage(), `courses/${courseId}/assignments/${key}/me/${id}`), new Uint8Array(10), { contentType: 'image/jpeg' });
});
const student = (uid, email, extra = {}) => env.authenticatedContext(uid, { email, email_verified: true, firebase: { sign_in_provider: 'google.com' }, ...extra }).storage();
const me = student('me', 'me@example.edu');
const path = (uid, id) => `courses/${courseId}/assignments/${key}/${uid}/${id}`;
const put = (storage, p, size, contentType = 'image/jpeg') => uploadBytes(ref(storage, p), new Uint8Array(size), { contentType });
const results = [];
async function check(name, expect, promise) {
  await (expect ? assertSucceeds(promise) : assertFails(promise));
  results.push(`${expect ? 'ALLOW' : 'DENY '} ${name}`);
}
await check('本人合法上傳照片', true, put(me, path('me', 'photo-ok-01'), 1000));
await check('本人合法上傳 PDF 9MB', true, put(me, path('me', 'pdf-ok-0001'), 9 * MB, 'application/pdf'));
await check('本人讀自己檔案', true, getBytes(ref(me, path('me', 'photo-ok-01'))));
await check('本人刪未送出暫存', true, deleteObject(ref(me, path('me', 'draft-file-01'))));
await check('他人資料夾寫入', false, put(me, path('other', 'photo-ok-02'), 1000));
await check('他人資料夾讀取', false, getBytes(ref(student('other', 'other@example.edu'), path('me', 'photo-ok-01'))));
await check('照片超過 5MB', false, put(me, path('me', 'photo-big-01'), 5 * MB + 1));
await check('PDF 超過 10MB', false, put(me, path('me', 'pdf-big-001'), 10 * MB + 1, 'application/pdf'));
await check('錯誤類型 Word', false, put(me, path('me', 'word-file-01'), 1000, 'application/msword'));
await check('不在名冊', false, put(student('nobody', 'nobody@example.edu'), path('nobody', 'photo-ok-03'), 1000));
await check('停用名冊', false, put(student('off', 'off@example.edu'), path('off', 'photo-ok-04'), 1000));
await check('班級未發布', false, put(student('moved', 'moved@example.edu'), path('moved', 'photo-ok-05'), 1000));
await check('Google 未驗證信箱', false, put(student('me', 'me@example.edu', { email_verified: false }), path('me', 'photo-ok-06'), 1000));
await check('刪除已送出檔案', false, deleteObject(ref(me, path('me', 'submitted-01'))));
await check('覆寫既有檔案', false, put(me, path('me', 'photo-ok-01'), 1000));
await check('檔名不合格', false, put(me, path('me', 'bad'), 1000));
const teacher = env.authenticatedContext('teacher', { teacher: true }).storage();
const stranger = env.authenticatedContext('stranger', { teacher: true }).storage();
await check('本課教師讀取', true, getBytes(ref(teacher, path('me', 'photo-ok-01'))));
await check('本課教師寫入', false, put(teacher, path('me', 'teacher-file-1'), 1000));
await check('他課教師讀取', false, getBytes(ref(stranger, path('me', 'photo-ok-01'))));
await check('他課教師寫入', false, put(stranger, path('me', 'photo-ok-07'), 1000));
await check('未登入讀取', false, getBytes(ref(env.unauthenticatedContext().storage(), path('me', 'photo-ok-01'))));
await check('其他路徑', false, put(me, `courses/${courseId}/other/me/photo-ok-08`, 1000));
await env.withSecurityRulesDisabled(async (ctx) => setDoc(doc(ctx.firestore(), 'courses', courseId), course({ features: { assignments: false } })));
await check('功能未開', false, put(me, path('me', 'photo-ok-09'), 1000));
// 交一次就不能改：以真的 Firestore 交易驗證並行送出（檔案用記憶體替身），重複 10 回。
const require = createRequire(import.meta.url);
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId });
const f = require('../functions/lib/functions/src/index.js'), h = require('../functions/tests/helpers/assignment-memory.cjs');
const db = require('../functions/node_modules/firebase-admin/lib/firestore').getFirestore(), seeded = { data: new Map() }, bucket = h.memoryBucket();
h.seed(seeded, { allowResubmit: false });
for (const [p, v] of seeded.data) await db.doc(p).set(v);
const handlers = f.assignmentHandlersFor(() => bucket), response = db.doc(`courses/${h.courseId}/assignmentSubmissions/${h.key}/responses/student-uid`);
const send = (id) => { bucket.put(h.path('student-uid', id), 'image/jpeg', 1000); return handlers.submitAssignment.run({ auth: h.auth(), data: h.request([id]) }); };
for (let i = 0; i < 10; i++) {
  await response.delete();
  bucket.files.clear();
  const r = await Promise.allSettled([send(`round-${i}-aaaa`), send(`round-${i}-bbbb`)]);
  const won = r.filter((x) => x.status === 'fulfilled'), lost = r.filter((x) => x.status === 'rejected');
  assert.equal(won.length, 1, `第 ${i + 1} 回應只有一份成立：` + lost.map((x) => x.reason.message));
  // 落敗的一份可能在交易被拒，或檔案已先被成功的一份清掉。
  assert.match(lost[0].reason.message, /交一次就不能改|尚未上傳完成/);
  const saved = (await response.get()).data();
  assert.deepEqual([saved.fileIds, saved.submitHistory.length], [won[0].value.response.fileIds, 1]);
  assert(bucket.files.has(h.path('student-uid', saved.fileIds[0])), '成立的檔案仍在');
}
console.log('assignment concurrent submit (allowResubmit=false): 10 rounds PASS');
await env.cleanup();
console.log(results.join('\n'));
console.log(`assignment storage rules: ${results.length} checks PASS`);
