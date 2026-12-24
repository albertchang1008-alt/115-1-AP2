// 自動開放測試共用：只在本機 Firestore 模擬器上，用合成資料執行真正的後端 handlers。
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

export const projectId = process.env.GCLOUD_PROJECT || '';
if (!projectId.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''))
  throw Error('Only run this on a loopback Firestore emulator and demo project.');
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createZuvioHandlers } = require('./lib/functions/src/zuvioExams.js');
const app = initializeApp({ projectId });
export const db = getFirestore(app);
export const close = async () => { await db.terminate(); await deleteApp(app); };
export const course = 'auto-open-fixture';
export const teacher = { uid: 'teacher-one' };
export const student = (classId, i) => ({ uid: classId + '-' + i, email: classId + '-' + i + '@example.test' });
export const studentId = (classId, i) => classId.toUpperCase() + String(i).padStart(3, '0');
export const cRef = db.doc('courses/' + course);
export const quizRef = (id) => cRef.collection('platformQuizzes').doc(id);
const access = async (req, courseId, teacherOnly) => {
  const c = (await db.doc('courses/' + courseId).get()).data();
  if (req.auth.uid === teacher.uid) return { p: { teacher: true, uid: teacher.uid }, c };
  if (teacherOnly) throw Error('denied');
  const member = (await db.doc('enrollments/' + courseId + '__' + req.auth.email).get()).data();
  if (!member?.enabled) throw Error('denied');
  return { p: { ...member, uid: req.auth.uid, teacher: false }, c };
};
export const handlers = createZuvioHandlers(db, access, {}, {});
export const call = (name, auth, data = {}) => handlers[name].run({ auth, data: { courseId: course, ...data } });
export const view = (id) => call('quizTeacherGet', teacher, { sittingId: id });
/** 用目前資料庫裡的 ctl 送出，不先呼叫 quizTeacherGet（它會順便開放到期場次）。 */
export async function act(id, action, extra = {}) {
  const quiz = (await quizRef(id).get()).data();
  return call('quizControl', teacher, { sittingId: id, action, ctl: quiz.ctl, round: quiz.round, ...extra });
}
export const enroll = (classId, i, extra = {}) => db.doc('enrollments/' + course + '__' + student(classId, i).email).set({
  courseId: course, classId, studentId: studentId(classId, i), uid: student(classId, i).uid,
  email: student(classId, i).email, name: '合成' + classId + i, enabled: true, ...extra,
});
export const examId = randomUUID();
export async function seed(classes, size) {
  const unit = 'unit', version = 'v1';
  const items = Array.from({ length: 5 }, (_, i) => ({ questionId: 'q' + i, unitId: unit, version, optionOrder: ['a', 'b'] }));
  const bank = 'banks/' + [course, unit, version].join('_');
  await Promise.all([
    cRef.set({ teacherIds: [teacher.uid], rosterVersion: 2, features: { zuvioExams: true, zuvioMood: true },
      published: { classIds: classes, units: [{ id: unit, title: '合成單元', bankVersion: version }] } }),
    db.doc(bank).set({ unitId: unit, version, chunks: ['0'] }),
    db.doc(bank + '/chunks/0').set({ questions: items.map((it, i) => ({ id: it.questionId, text: '合成題目 ' + (i + 1) + '：下列何者是示範答案？',
      options: [{ id: 'a', text: '合成選項甲' }, { id: 'b', text: '合成選項乙' }], explanation: '合成解析', answer: 'a' })) }),
    db.doc(bank + '/grading/answers').set({ answers: Object.fromEntries(items.map((it) => [it.questionId, 'a'])) }),
    ...classes.flatMap((c) => Array.from({ length: size(c) }, (_, i) => enroll(c, i))),
  ]);
  await call('zuvioCreateExam', teacher, { examId, title: '合成小考', answerMode: 'platform', score: 20, classIds: classes, items });
}
export const sitting = (classId, label = '第一場', durationSeconds = 600) =>
  call('zuvioCreateSitting', teacher, { examId, label, date: '2026-12-29', classIds: [classId], durationSeconds });
export const answers = Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['q' + i, 'a']));
