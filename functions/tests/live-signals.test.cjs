const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-course-platform' });

const { getFirestore } = require('firebase-admin/firestore');
const { memoryDb } = require('./helpers/reflection-memory.cjs');
const handlers = require('../lib/functions/src/index.js');
const { createZuvioHandlers } = require('../lib/functions/src/zuvioExams.js');
const { createAssessmentHandlers } = require('../lib/functions/src/assessments.js');

const teacherAuth = { uid: 'teacher-1', token: { teacher: true, email: 't@example.edu' } };

function seedCourse(db, courseId = 'C1', extra = {}) {
  db.data.set(`courses/${courseId}`, {
    teacherIds: ['teacher-1'],
    rosterVersion: 2,
    features: {
      zuvioExams: true,
      zuvioMood: true,
      assessments: true,
      teachingConsole: true,
      classroomInteraction: true,
    },
    draft: {
      id: courseId,
      title: '測試課程',
      description: '',
      term: '115-1',
      sheetsUrl: '',
      classIds: ['A'],
      units: [
        {
          id: 'u1',
          title: '單元一',
          group: '單元一',
          description: '',
          required: true,
          threshold: 80,
          opensAt: '',
          dueAt: '',
          bankVersion: 'v1',
          questionCount: 1,
          activities: [],
        },
      ],
      chapters: {
        單元一: { title: '單元一', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [] },
      },
      chapterOrder: ['單元一'],
    },
    ...extra,
  });
}

test('mood signal writes on zuvioOpenMood / zuvioCloseMood / zuvioArchiveExam / zuvioDeleteMood without student data', async () => {
  const db = memoryDb();
  const rawDb = getFirestore();
  const prevTx = rawDb.runTransaction.bind(rawDb);
  rawDb.runTransaction = async (fn) => {
    const deletes = [];
    const res = await prevTx((tx) => {
      tx.delete = (ref) => {
        deletes.push(ref.path);
        return tx;
      };
      return fn(tx);
    });
    for (const p of deletes) db.data.delete(p);
    return res;
  };
  try {
    const courseId = 'C_MOOD';
    seedCourse(db, courseId, {
      published: { id: courseId, title: '測試課程', classIds: ['A'], units: [] },
    });
    db.data.set(`enrollments/${courseId}__s1@example.edu`, {
      courseId,
      classId: 'A',
      studentId: 'S1',
      name: '合成學生',
      email: 's1@example.edu',
      enabled: true,
    });
    const access = async (req, cid, teacherOnly) => {
      const c = db.data.get(`courses/${cid}`);
      if (!c || !req.auth) throw Error('denied');
      if (teacherOnly && !c.teacherIds.includes(req.auth.uid)) throw Error('denied');
      return { p: { teacher: true, uid: req.auth.uid }, c };
    };
    const h = createZuvioHandlers(getFirestore(), access, {});
    const examId = '00000000-0000-4000-8000-000000000011';
    const sittingId = '00000000-0000-4000-8000-000000000022';
    db.data.set(`courses/${courseId}/zuvioExams/${examId}`, {
      title: '隨堂考',
      answerMode: 'zuvio',
      archived: false,
      sittings: [{ id: sittingId, label: '第1場', classIds: ['A'], date: '2026-12-06' }],
    });

    await h.zuvioOpenMood.run({ auth: teacherAuth, data: { courseId, examId, sittingId, durationMinutes: 10 } });
    const sig1 = db.data.get(`courses/${courseId}/liveSignals/mood`);
    assert.equal(sig1.active, true);
    assert.equal(sig1.sittingId, sittingId);
    assert.equal(sig1.examId, examId);
    assert.deepEqual(sig1.classIds, ['A']);
    assert.equal(sig1.version, 1);
    assert.equal('responses' in sig1, false);
    assert.equal('studentId' in sig1, false);

    await h.zuvioCloseMood.run({ auth: teacherAuth, data: { courseId, sittingId } });
    const sig2 = db.data.get(`courses/${courseId}/liveSignals/mood`);
    assert.equal(sig2.active, false);
    assert.equal(sig2.version, 2);

    await h.zuvioOpenMood.run({ auth: teacherAuth, data: { courseId, examId, sittingId, durationMinutes: 10 } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/mood`).version, 3);

    await h.zuvioArchiveExam.run({ auth: teacherAuth, data: { courseId, examId, archived: true } });
    const sig4 = db.data.get(`courses/${courseId}/liveSignals/mood`);
    assert.equal(sig4.active, false);
    assert.equal(sig4.version, 4);

    await h.zuvioArchiveExam.run({ auth: teacherAuth, data: { courseId, examId, archived: false } });
    await h.zuvioOpenMood.run({ auth: teacherAuth, data: { courseId, examId, sittingId, durationMinutes: 10 } });
    await h.zuvioDeleteMood.run({ auth: teacherAuth, data: { courseId, examId, sittingId } });
    const sig6 = db.data.get(`courses/${courseId}/liveSignals/mood`);
    assert.equal(sig6.active, false);
    assert.equal(sig6.version, 6);
  } finally {
    db.restore();
  }
});

test('assessments signal bumps on prepareAssessment and controlAssessment open/close/release', async () => {
  const db = memoryDb();
  try {
    const courseId = 'C_ASS';
    seedCourse(db, courseId);
    const questions = Array.from({ length: 7 }, (_, i) => ({
      id: `q${i}`,
      text: `題${i}`,
      options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }],
      answer: 'a',
      explanation: '解析',
    }));
    db.data.set(`courses/${courseId}/assessmentSources/pretest`, { questions });
    const access = async (req, cid) => ({ p: { teacher: true, uid: req.auth.uid }, c: db.data.get(`courses/${cid}`) });
    const h = createAssessmentHandlers(getFirestore(), access, {});

    const { id: examId } = await h.prepareAssessment.run({
      auth: teacherAuth,
      data: { courseId, kind: 'pretest', classIds: ['A'] },
    });
    assert.deepEqual(
      { lastExamId: db.data.get(`courses/${courseId}/liveSignals/assessments`).lastExamId, lastState: db.data.get(`courses/${courseId}/liveSignals/assessments`).lastState, version: db.data.get(`courses/${courseId}/liveSignals/assessments`).version },
      { lastExamId: examId, lastState: 'prepared', version: 1 },
    );

    await h.controlAssessment.run({ auth: teacherAuth, data: { courseId, examId, action: 'open' } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/assessments`).version, 2);
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/assessments`).lastState, 'open');

    await h.controlAssessment.run({ auth: teacherAuth, data: { courseId, examId, action: 'close' } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/assessments`).version, 3);
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/assessments`).lastState, 'closed');
  } finally {
    db.restore();
  }
});

test('course signal bumps on publish/visibility/notice/archive and skips draft-only saves without feature changes', async () => {
  const db = memoryDb();
  try {
    const courseId = 'C_COURSE';
    seedCourse(db, courseId);
    db.data.set(`banks/${courseId}_u1_v1`, { version: 'v1', count: 1, chunks: ['0'] });
    const draft = structuredClone(db.data.get(`courses/${courseId}`).draft);

    // Unpublished saveCourse must not write course signal
    await handlers.saveCourse.run({ auth: teacherAuth, data: { course: { ...draft, title: '新草稿' }, expectedRevision: 0 } });
    assert.equal(db.data.has(`courses/${courseId}/liveSignals/course`), false);

    // publishCourse writes version 1
    await handlers.publishCourse.run({ auth: teacherAuth, data: { courseId } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 1);

    // Published course draft edit with same features does not bump student signal
    const saved1 = await handlers.saveCourse.run({
      auth: teacherAuth,
      data: { course: { ...draft, title: '改草稿而已', features: db.data.get(`courses/${courseId}`).features }, expectedRevision: 1 },
    });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 1);

    // Published course saveCourse with feature change DOES bump student signal
    await handlers.saveCourse.run({
      auth: teacherAuth,
      data: {
        course: { ...draft, title: '改功能', features: { ...db.data.get(`courses/${courseId}`).features, zuvioMood: false } },
        expectedRevision: saved1.revision,
      },
    });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 2);

    await handlers.setUnitVisibility.run({ auth: teacherAuth, data: { courseId, unitIds: ['u1'], visibility: 'hidden' } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 3);

    await handlers.setStudentNotice.run({ auth: teacherAuth, data: { courseId, text: '今日小考' } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 4);

    await handlers.archiveCourse.run({ auth: teacherAuth, data: { courseId, archived: true } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 5);
  } finally {
    db.restore();
  }
});

test('saveCourse does not bump course signal when stored features omit defaults or have different key order', async () => {
  const db = memoryDb();
  try {
    const courseId = 'C_COURSE_NORM';
    seedCourse(db, courseId);
    db.data.set(`banks/${courseId}_u1_v1`, { version: 'v1', count: 1, chunks: ['0'] });
    const draft = structuredClone(db.data.get(`courses/${courseId}`).draft);
    await handlers.publishCourse.run({ auth: teacherAuth, data: { courseId } });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 1);

    // Simulate legacy Firestore map: different key insertion order & omitted default flags
    const stored = db.data.get(`courses/${courseId}`);
    stored.features = {
      zuvioMood: true,
      zuvioExams: true,
      assessments: false,
    };
    db.data.set(`courses/${courseId}`, stored);

    const saved = await handlers.saveCourse.run({
      auth: teacherAuth,
      data: {
        course: {
          ...draft,
          title: '只改草稿不改功能',
          features: {
            assessments: false,
            teachingConsole: false,
            classroomInteraction: false,
            zuvioExams: true,
            zuvioMood: true,
            attendance: false,
            readabilityOverlay: true,
            readabilityOverlayExclusions: [],
          },
        },
        expectedRevision: stored.revision ?? 0,
      },
    });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 1);

    await handlers.saveCourse.run({
      auth: teacherAuth,
      data: {
        course: { ...draft, title: '真的改功能', features: { ...draft.features, attendance: true } },
        expectedRevision: saved.revision,
      },
    });
    assert.equal(db.data.get(`courses/${courseId}/liveSignals/course`).version, 2);
  } finally {
    db.restore();
  }
});

test('publishCourse：整班不勾單元＝只考試的班級可發布；未開放單元與未開小考功能仍擋下', async () => {
  const db = memoryDb();
  try {
    const courseId = 'C_EXAM_ONLY';
    seedCourse(db, courseId);
    db.data.set(`banks/${courseId}_u1_v1`, { version: 'v1', count: 1, chunks: ['0'] });
    const root = `courses/${courseId}`;
    const publish = () => handlers.publishCourse.run({ auth: teacherAuth, data: { courseId } });
    const set = (features, draft) => {
      const c = db.data.get(root);
      db.data.set(root, { ...c, features: { ...c.features, ...features }, draft: { ...c.draft, ...draft } });
    };
    const { classIds, units } = db.data.get(root).draft;
    const classes = [...classIds, '純考試'];
    set({ zuvioExams: true }, { classIds: classes, classUnits: { 純考試: [] } });
    await publish();
    assert.deepEqual(db.data.get(root).published.classUnits.純考試, []);
    set({ zuvioExams: false }, {});
    await assert.rejects(publish(), /尚未勾選單元/);
    const hidden = { ...units[0], id: 'u-hidden', visibility: 'hidden' };
    set({ zuvioExams: true }, { units: [...units, hidden], classUnits: { 純考試: ['u-hidden'] } });
    await assert.rejects(publish(), /都還沒開放/);
  } finally { db.restore?.(); }
});
