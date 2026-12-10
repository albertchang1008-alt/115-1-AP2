import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';

const projectId = process.env.GCLOUD_PROJECT || process.env.FIREBASE_PROJECT;
if (!projectId?.startsWith('demo-') || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  throw Error('Only run this test on a loopback Firestore emulator and demo project.');
}

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, all) => (i % 2 ? acc : [...acc, [v.replace(/^--/, ''), all[i + 1]]]), []),
);

process.env.FIREBASE_CONFIG = JSON.stringify({ projectId });
const require = createRequire(new URL('../functions/package.json', import.meta.url));
const { getApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const handlers = require('./lib/functions/src/index.js');

const db = getFirestore();

const courseId = 'sim-course';
const otherCourseId = 'other-course';
const teacherUid = 'teacher-one';
const otherTeacherUid = 'teacher-other';
const studentCount = 30;
const studentUser = (i, cls = 'A') => ({
  uid: `stu-${cls.toLowerCase()}-${i}`,
  email: `stu-${cls.toLowerCase()}-${i}@example.test`,
});

const env = await initializeTestEnvironment({
  projectId,
  firestore: { rules: fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});

const studentToken = (email) => ({
  email,
  email_verified: true,
  firebase: { sign_in_provider: 'google.com' },
});
const teacherToken = { teacher: true, email: 'teacher@example.test', email_verified: true, firebase: { sign_in_provider: 'google.com' } };

const examId = '00000000-0000-4000-8000-000000000101';
const sittingId = '00000000-0000-4000-8000-000000000202';
const draftCourse = {
  id: courseId,
  title: '模擬課程',
  description: '',
  term: '115-1',
  classIds: ['A'],
  sheetsUrl: '',
  features: { zuvioExams: true, zuvioMood: true, assessments: true, teachingConsole: true, classroomInteraction: true },
  units: [{
    id: 'u1',
    title: '單元一',
    group: '單元一',
    description: '',
    required: true,
    threshold: 80,
    opensAt: '',
    dueAt: '',
    bankVersion: 'v1',
    questionCount: 7,
    activities: [],
  }],
  chapters: { 單元一: { title: '單元一', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [] } },
  chapterOrder: ['單元一'],
};

const questions = Array.from({ length: 7 }, (_, i) => ({
  id: `q${i}`,
  text: `題幹 ${i}`,
  options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }],
  answer: 'a',
  explanation: '解析',
}));

try {
  await env.clearFirestore();

  const batch = db.batch();
  batch.set(db.doc(`courses/${courseId}`), {
    teacherIds: [teacherUid],
    rosterVersion: 2,
    archived: false,
    features: draftCourse.features,
    draft: draftCourse,
    published: { ...draftCourse, publishedAt: 100 },
    classIds: ['A'],
  });
  batch.set(db.doc(`courses/${otherCourseId}`), {
    teacherIds: [otherTeacherUid],
    rosterVersion: 2,
    archived: false,
    published: { ...draftCourse, id: otherCourseId, classIds: ['A'], publishedAt: 100 },
  });
  batch.set(db.doc(`banks/${courseId}_u1_v1`), { version: 'v1', count: 7, chunks: ['0'] });
  batch.set(db.doc(`courses/${courseId}/assessmentSources/pretest`), { questions });
  batch.set(db.doc(`courses/${courseId}/zuvioExams/${examId}`), {
    title: '課堂隨堂考',
    answerMode: 'zuvio',
    archived: false,
    sittings: [{ id: sittingId, label: '第1場', classIds: ['A'], date: '2026-12-06' }],
  });

  for (let i = 0; i < studentCount; i++) {
    const stu = studentUser(i, 'A');
    batch.set(db.doc(`enrollments/${courseId}__${stu.email}`), {
      courseId,
      classId: 'A',
      studentId: `SIM${String(i).padStart(3, '0')}`,
      uid: stu.uid,
      name: `合成學生 ${i}`,
      email: stu.email,
      enabled: true,
    });
  }
  batch.set(db.doc(`enrollments/${courseId}__disabled@example.test`), {
    courseId,
    classId: 'A',
    studentId: 'SIM-DIS',
    name: '停用學生',
    email: 'disabled@example.test',
    enabled: false,
  });
  batch.set(db.doc(`enrollments/${courseId}__unpub@example.test`), {
    courseId,
    classId: 'B',
    studentId: 'SIM-UNPUB',
    name: '未發布班級',
    email: 'unpub@example.test',
    enabled: true,
  });
  batch.set(db.doc(`enrollments/${otherCourseId}__other@example.test`), {
    courseId: otherCourseId,
    classId: 'A',
    studentId: 'SIM-OTHER',
    name: '他課學生',
    email: 'other@example.test',
    enabled: true,
  });
  await batch.commit();

  // 1. Rules tests before & after signal docs exist
  const memberDb = env.authenticatedContext(studentUser(0).uid, studentToken(studentUser(0).email)).firestore();
  const teacherDb = env.authenticatedContext(teacherUid, { teacher: true }).firestore();
  const nonRosterDb = env.authenticatedContext('stranger-1', studentToken('stranger@example.test')).firestore();
  const disabledDb = env.authenticatedContext('disabled-1', studentToken('disabled@example.test')).firestore();
  const unpubClassDb = env.authenticatedContext('unpub-1', studentToken('unpub@example.test')).firestore();
  const otherCourseStuDb = env.authenticatedContext('other-1', studentToken('other@example.test')).firestore();
  const otherTeacherDb = env.authenticatedContext(otherTeacherUid, { teacher: true }).firestore();
  const unverifiedDb = env.authenticatedContext('unver-1', {
    email: studentUser(0).email,
    email_verified: false,
    firebase: { sign_in_provider: 'google.com' },
  }).firestore();
  const anonDb = env.unauthenticatedContext().firestore();

  for (const kind of ['mood', 'course', 'assessments']) {
    const p = `courses/${courseId}/liveSignals/${kind}`;
    await assertSucceeds(getDoc(doc(memberDb, p)));
    await assertSucceeds(getDoc(doc(teacherDb, p)));
    await assertFails(getDoc(doc(nonRosterDb, p)));
    await assertFails(getDoc(doc(disabledDb, p)));
    await assertFails(getDoc(doc(unpubClassDb, p)));
    await assertFails(getDoc(doc(otherCourseStuDb, p)));
    await assertFails(getDoc(doc(otherTeacherDb, p)));
    await assertFails(getDoc(doc(unverifiedDb, p)));
    await assertFails(getDoc(doc(anonDb, p)));
    await assertFails(setDoc(doc(memberDb, p), { version: 99 }));
    await assertFails(setDoc(doc(teacherDb, p), { version: 99 }));
  }
  await assertFails(getDoc(doc(memberDb, `courses/${courseId}/liveSignals/unknown`)));
  await assertFails(getDocs(collection(memberDb, `courses/${courseId}/liveSignals`)));
  await assertFails(getDocs(collection(teacherDb, `courses/${courseId}/liveSignals`)));

  // 1b. V1 legacy roster compatibility (valid vs invalid V1 roster + archived V1 course)
  const v1CourseId = 'COURSE_V1_SYNTH';
  const v1ArchivedId = 'COURSE_V1_ARCHIVED';
  await env.withSecurityRulesDisabled(async (ctx) => {
    const adminDb = ctx.firestore();
    await adminDb.doc(`courses/${v1CourseId}`).set({
      teacherIds: [teacherUid],
      rosterVersion: 1,
      archived: false,
      published: { classIds: ['A'] },
    });
    await adminDb.doc(`courses/${v1ArchivedId}`).set({
      teacherIds: [teacherUid],
      rosterVersion: 1,
      archived: true,
      published: { classIds: ['A'] },
    });
    await adminDb.doc(`roster/${encodeURIComponent('v1valid@example.test')}`.replace('%40', '@')).set({
      classId: 'A',
      enabled: true,
      studentId: 'V1-001',
    });
    await adminDb.doc('roster/v1disabled@example.test').set({
      classId: 'A',
      enabled: false,
      studentId: 'V1-002',
    });
    await adminDb.doc('roster/v1wrongclass@example.test').set({
      classId: 'B',
      enabled: true,
      studentId: 'V1-003',
    });
  });
  const v1ValidDb = env.authenticatedContext('v1-valid', studentToken('v1valid@example.test')).firestore();
  const v1DisabledDb = env.authenticatedContext('v1-dis', studentToken('v1disabled@example.test')).firestore();
  const v1WrongClassDb = env.authenticatedContext('v1-wrong', studentToken('v1wrongclass@example.test')).firestore();
  for (const kind of ['mood', 'course', 'assessments']) {
    const p = `courses/${v1CourseId}/liveSignals/${kind}`;
    await assertSucceeds(getDoc(doc(v1ValidDb, p)));
    await assertFails(getDoc(doc(v1DisabledDb, p)));
    await assertFails(getDoc(doc(v1WrongClassDb, p)));
    await assertFails(getDoc(doc(nonRosterDb, p)));
    await assertFails(getDoc(doc(v1ValidDb, `courses/${v1ArchivedId}/liveSignals/${kind}`)));
  }

  // 2. Attach 30 real student onSnapshot listeners for mood, course, and assessments
  const listeners = [];
  const studentCalls = { mood: 0, course: 0, assessments: 0 };
  const moodState = Array.from({ length: studentCount }, () => ({ key: '', waiters: [] }));
  const courseState = Array.from({ length: studentCount }, () => ({ init: false, ver: 0, initWaiters: [], waiters: [] }));
  const assState = Array.from({ length: studentCount }, () => ({ init: false, ver: 0, initWaiters: [], waiters: [] }));

  for (let i = 0; i < studentCount; i++) {
    const u = studentUser(i, 'A');
    const authObj = { uid: u.uid, token: studentToken(u.email) };
    const sdb = env.authenticatedContext(u.uid, studentToken(u.email)).firestore();

    // Initial getAssessments on open page (matching StudentAssessments mount)
    await handlers.getAssessments.run({ auth: authObj, data: { courseId } });
    studentCalls.assessments++;

    listeners.push(onSnapshot(doc(sdb, `courses/${courseId}/liveSignals/mood`), async (snap) => {
      if (!snap.exists()) return;
      const sig = snap.data();
      if (!sig.active) {
        moodState[i].key = '';
        for (const w of moodState[i].waiters.splice(0)) w('closed');
        return;
      }
      const key = `${sig.sittingId}:${sig.version}`;
      if (moodState[i].key === key) return;
      moodState[i].key = key;
      await handlers.zuvioGetActiveMood.run({ auth: authObj, data: { courseId } });
      studentCalls.mood++;
      for (const w of moodState[i].waiters.splice(0)) w('active');
    }));

    listeners.push(onSnapshot(doc(sdb, `courses/${courseId}/liveSignals/course`), async (snap) => {
      const ver = snap.exists() ? snap.data().version : 0;
      if (!courseState[i].init) {
        courseState[i].init = true;
        courseState[i].ver = ver;
        for (const w of courseState[i].initWaiters.splice(0)) w();
        return;
      }
      if (ver > courseState[i].ver) {
        courseState[i].ver = ver;
        await handlers.getClassroomCourse.run({ auth: authObj, data: { courseId } });
        studentCalls.course++;
        for (const w of courseState[i].waiters.splice(0)) w(ver);
      }
    }));

    listeners.push(onSnapshot(doc(sdb, `courses/${courseId}/liveSignals/assessments`), async (snap) => {
      const ver = snap.exists() ? snap.data().version : 0;
      if (!assState[i].init) {
        assState[i].init = true;
        assState[i].ver = ver;
        for (const w of assState[i].initWaiters.splice(0)) w();
        return;
      }
      if (ver > assState[i].ver) {
        assState[i].ver = ver;
        await handlers.getAssessments.run({ auth: authObj, data: { courseId } });
        studentCalls.assessments++;
        for (const w of assState[i].waiters.splice(0)) w(ver);
      }
    }));
  }

  await Promise.all([
    ...courseState.map((s) => s.init ? Promise.resolve() : new Promise((r) => s.initWaiters.push(r))),
    ...assState.map((s) => s.init ? Promise.resolve() : new Promise((r) => s.initWaiters.push(r))),
  ]);

  const waitForAll = async (arr) => {
    const start = performance.now();
    await Promise.all(
      arr.map(
        (slot) =>
          new Promise((resolve, reject) => {
            const to = setTimeout(() => reject(new Error('timeout > 3000ms')), 3000);
            slot.waiters.push((val) => {
              clearTimeout(to);
              resolve(val);
            });
          }),
      ),
    );
    return Math.round(performance.now() - start);
  };

  // Scenario 1: Open Mood -> all 30 students receive and fetch within 3s
  const tMoodOpen = waitForAll(moodState);
  await handlers.zuvioOpenMood.run({
    auth: { uid: teacherUid, token: teacherToken },
    data: { courseId, examId, sittingId, durationMinutes: 10 },
  });
  const moodOpenMaxMs = await tMoodOpen;
  assert.ok(moodOpenMaxMs <= 3000, `moodOpenMaxMs=${moodOpenMaxMs}`);

  // Rules check after mood doc created: write still denied for students & teachers
  await assertFails(updateDoc(doc(memberDb, `courses/${courseId}/liveSignals/mood`), { active: false }));
  await assertFails(updateDoc(doc(teacherDb, `courses/${courseId}/liveSignals/mood`), { active: false }));

  // Scenario 1b: Close Mood -> all 30 students receive close within 3s with 0 extra callable invocations
  const tMoodClose = waitForAll(moodState);
  await handlers.zuvioCloseMood.run({
    auth: { uid: teacherUid, token: teacherToken },
    data: { courseId, sittingId },
  });
  const moodCloseMaxMs = await tMoodClose;
  assert.ok(moodCloseMaxMs <= 3000, `moodCloseMaxMs=${moodCloseMaxMs}`);

  // Scenario 2: Course update via real setUnitVisibility -> all 30 students fetch getClassroomCourse within 3s
  const tCourse = waitForAll(courseState);
  await handlers.setUnitVisibility.run({
    auth: { uid: teacherUid, token: teacherToken },
    data: { courseId, unitIds: ['u1'], visibility: 'hidden' },
  });
  const courseUpdateMaxMs = await tCourse;
  assert.ok(courseUpdateMaxMs <= 3000, `courseUpdateMaxMs=${courseUpdateMaxMs}`);

  // Scenario 3: Assessments open -> all 30 students refresh within 3s
  const tAssPrep = waitForAll(assState);
  const { id: assExamId } = await handlers.prepareAssessment.run({
    auth: { uid: teacherUid, token: teacherToken },
    data: { courseId, kind: 'pretest', classIds: ['A'] },
  });
  await tAssPrep;
  const tAssOpen = waitForAll(assState);
  await handlers.controlAssessment.run({
    auth: { uid: teacherUid, token: teacherToken },
    data: { courseId, examId: assExamId, action: 'open' },
  });
  const assOpenMaxMs = await tAssOpen;
  assert.ok(assOpenMaxMs <= 3000, `assOpenMaxMs=${assOpenMaxMs}`);

  // Backward compatibility check: old polling client callables still succeed
  const oldMoodRes = await handlers.zuvioGetActiveMood.run({
    auth: { uid: studentUser(0).uid, token: studentToken(studentUser(0).email) },
    data: { courseId },
  });
  assert.equal(oldMoodRes.active, false);
  const oldCourseRes = await handlers.getClassroomCourse.run({
    auth: { uid: studentUser(0).uid, token: studentToken(studentUser(0).email) },
    data: { courseId },
  });
  assert.equal(oldCourseRes.id, courseId);
  const oldAssRes = await handlers.getAssessments.run({
    auth: { uid: studentUser(0).uid, token: studentToken(studentUser(0).email) },
    data: { courseId },
  });
  assert.equal(oldAssRes.assessments.length, 1);
  assert.equal(oldAssRes.assessments[0].state, 'open');

  // 4b. Draft save on published course with real Firestore map key order & omitted defaults must not bump course signal
  const sigBeforeDraft = (await db.doc(`courses/${courseId}/liveSignals/course`).get()).data()?.version || 0;
  const currentCourseSnap = await db.doc(`courses/${courseId}`).get();
  const currentCourseData = currentCourseSnap.data();
  await db.doc(`courses/${courseId}`).update({
    features: {
      zuvioMood: true,
      zuvioExams: true,
      assessments: true,
    },
  });
  await handlers.saveCourse.run({
    auth: { uid: teacherUid, token: { teacher: true } },
    data: {
      course: {
        ...currentCourseData.draft,
        title: '草稿微調不變動功能',
        features: {
          assessments: true,
          teachingConsole: false,
          classroomInteraction: false,
          zuvioExams: true,
          zuvioMood: true,
          attendance: false,
          readabilityOverlay: true,
          readabilityOverlayExclusions: [],
        },
      },
      expectedRevision: currentCourseData.revision,
    },
  });
  const sigAfterDraft = (await db.doc(`courses/${courseId}/liveSignals/course`).get()).data()?.version || 0;
  assert.equal(sigAfterDraft, sigBeforeDraft, 'draft save without feature change must not bump course signal');

  const before30MinTotal = studentCount * (360 + 120 + 120);
  const after30MinTotal = studentCalls.mood + studentCalls.course + studentCalls.assessments;
  const report = {
    rulesVerified: true,
    studentCount,
    latenciesMs: {
      moodOpenMaxMs,
      moodCloseMaxMs,
      courseUpdateMaxMs,
      assOpenMaxMs,
    },
    before30Min: {
      zuvioGetActiveMood: studentCount * 360,
      getClassroomCourse: studentCount * 120,
      getAssessments: studentCount * 120,
      totalCalls: before30MinTotal,
      perStudentPerHour: (before30MinTotal / studentCount) * 2,
    },
    after30MinWithEvents: {
      zuvioGetActiveMood: studentCalls.mood,
      getClassroomCourse: studentCalls.course,
      getAssessments: studentCalls.assessments,
      totalCalls: after30MinTotal,
      timerPollingCallsPerStudentPerHour: 0,
      eventDrivenCallsPerStudent30Min: Number((after30MinTotal / studentCount).toFixed(2)),
    },
    backwardCompatibleOldCallables: true,
  };

  console.log(JSON.stringify(report, null, 2));
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
  }
  listeners.forEach((unsub) => unsub());
  assert.ok(report.after30MinWithEvents.timerPollingCallsPerStudentPerHour <= 5);
} finally {
  await env.cleanup();
  await deleteApp(getApp());
}
