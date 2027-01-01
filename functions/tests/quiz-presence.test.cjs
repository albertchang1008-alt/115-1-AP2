const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createZuvioHandlers } = require('../lib/functions/src/zuvioExams.js');
const { createAttendanceHandlers } = require('../lib/functions/src/attendance.js');
const { createPrescriptionHandlers } = require('../lib/functions/src/prescription.js');
const { recomputePresenceForAttendanceSession, recomputeSittingPresence } = require('../lib/functions/src/quizPresence.js');
const { cellView } = require('../lib/shared/examCenter.js');
const { memoryDb, uuid } = require('./helpers/zuvio-memory.cjs');

const MIN = 60_000;
const BASE_TIME = Date.now() - 2 * MIN;

function enhanceMemoryDb(db) {
  const origCollection = db.collection.bind(db);
  function wrapQuery(q) {
    return {
      ...q,
      where: (f, op, v) => wrapQuery(q.where(f, op, v)),
      orderBy: (f, dir) => wrapQuery(q.orderBy(f, dir)),
      limit: (n) => wrapQuery(q.limit(n)),
      startAfter: (...vals) => wrapQuery(q.startAfter(...vals)),
      select: () => wrapQuery(q),
      count: () => ({
        async get() {
          const snap = await q.get();
          return { data: () => ({ count: snap.size }) };
        },
      }),
    };
  }
  db.collection = (p) => wrapQuery(origCollection(p));
  const origDoc = db.doc.bind(db);
  db.doc = (p) => {
    const r = origDoc(p);
    return { ...r, collection: (n) => wrapQuery(origCollection(p + '/' + n)) };
  };
  return db;
}

function setupFull(studentCount = 10, opts = {}) {
  let clock = opts.startTime ?? BASE_TIME;
  const now = () => clock;
  const setClock = (t) => { clock = t; };
  const advance = (ms) => { clock += ms; };
  const db = enhanceMemoryDb(memoryDb());

  const classId = 'N527';
  const unitId = 'resp';
  const questions = [
    { id: 'q1', text: '合成題一', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'a', explanation: '合成解析一' },
    { id: 'q2', text: '合成題二', options: [{ id: 'a', text: '甲' }, { id: 'b', text: '乙' }], answer: 'b', explanation: '合成解析二' },
  ];
  db.data.set(`banks/C_${unitId}_v1`, { courseId: 'C', unitId, version: 'v1', chunks: ['0'], count: questions.length });
  db.data.set(`banks/C_${unitId}_v1/chunks/0`, { questions });
  db.data.set(`banks/C_${unitId}_v1/grading/answers`, { answers: { q1: 'a', q2: 'b' } });

  db.data.set('courses/C', {
    teacherIds: ['t1'],
    rosterVersion: 2,
    features: {
      zuvioExams: true,
      zuvioMood: opts.zuvioMood === true,
      attendance: opts.attendance !== false,
      prescription: opts.prescription !== false,
    },
    published: {
      id: 'C',
      title: '合成課程',
      classIds: [classId, 'other'],
      classNames: { [classId]: '護527', other: '他班' },
      classUnits: { [classId]: [unitId], other: [unitId] },
      units: [{ id: unitId, title: '呼吸', group: '呼吸系統', bankVersion: 'v1', activities: [] }],
      chapters: {},
    },
  });

  const students = [];
  for (let i = 1; i <= studentCount; i++) {
    const studentId = 'SIM' + String(i).padStart(3, '0');
    const email = `sim${i}@example.test`;
    const uid = `u${i}`;
    const row = { courseId: 'C', studentId, name: `合成生${i}`, classId, enabled: true, email, uid };
    db.data.set(`courses/C/studentIds/${studentId}`, { email });
    db.data.set(`enrollments/C__${email}`, row);
    students.push({ ...row, teacher: false });
  }
  const teacher = { uid: 't1', teacher: true, email: 'teacher@example.test', name: '合成教師' };
  const otherTeacher = { uid: 't2', teacher: true, email: 'other@example.test', name: '他師' };

  const access = async (req, id, teacherOnly) => {
    if (!req.auth) throw Error('請先登入');
    const c = db.data.get('courses/' + id);
    if (!c) throw Error('課程不存在');
    if (req.auth.teacher) {
      if (!c.teacherIds.includes(req.auth.uid)) throw Error('未獲授權');
      return { p: req.auth, c: { ...structuredClone(c), classIds: [...c.published.classIds] } };
    }
    if (teacherOnly) throw Error('需要教師權限');
    return { p: req.auth, c: structuredClone(c) };
  };

  let failPresence = false;
  const handlers = {
    ...createZuvioHandlers(db, access, {}, {
      now,
      presenceTimeoutMs: opts.presenceTimeoutMs,
      recomputePresence: opts.recomputePresence,
    }),
    ...createPrescriptionHandlers(db, access, {}),
    ...createAttendanceHandlers(db, access, {}, {
      now,
      onPresenceChange: async (courseId, session) => {
        if (failPresence) throw Error('injected failure');
        await recomputePresenceForAttendanceSession(db, courseId, session, now());
      },
    }),
  };

  const call = (name, auth, data = {}) => handlers[name].run({ auth, data: { courseId: 'C', ...data } });
  const setFailPresence = (v) => { failPresence = v; };
  const createQuiz = async (n = 1, date = '2026-12-31') => {
    const examId = uuid(n);
    const items = questions.map((q) => ({ questionId: q.id, unitId, version: 'v1', optionOrder: ['a', 'b'] }));
    await call('zuvioCreateExam', teacher, { examId, title: '呼吸小考', score: 50, classIds: [classId], items, answerMode: 'platform' });
    const sitting = await call('zuvioCreateSitting', teacher, { examId, label: '第1次', date, classIds: [classId], durationSeconds: 600 });
    return { examId, sittingId: sitting.id };
  };
  const openQuiz = async (sittingId) => {
    let t = await call('quizTeacherGet', teacher, { sittingId });
    await call('quizControl', teacher, { sittingId, action: 'announce', ctl: t.quiz.ctl, round: t.quiz.round });
    t = await call('quizTeacherGet', teacher, { sittingId });
    await call('quizControl', teacher, { sittingId, action: 'open', ctl: t.quiz.ctl, round: t.quiz.round });
  };
  const endQuiz = async (sittingId) => {
    const t = await call('quizTeacherGet', teacher, { sittingId });
    await call('quizControl', teacher, { sittingId, action: 'end', ctl: t.quiz.ctl, round: t.quiz.round });
  };
  const answer = async (who, sittingId, pickAllCorrect = true, round = 0) => {
    const view = await call('quizStart', who, { sittingId, round });
    const answers = Object.fromEntries(view.questions.map((q) => [q.id, pickAllCorrect ? (q.id === 'q1' ? 'a' : 'b') : 'a']));
    return call('quizSave', who, { sittingId, round, seq: 1, answers, submit: true });
  };

  return {
    db, handlers, call, teacher, otherTeacher, students, classId,
    now, setClock, advance, setFailPresence, createQuiz, openQuiz, endQuiz, answer,
  };
}

test('情境 1：護527 12/31 合成重現（7 人未簽 → 重開 1 分鐘 6 人補簽 → 1 人待確認遮分數、6 人標考完才簽到可見）', async () => {
  const f = setupFull(10);
  // 15:01 正式點名，1–3 號簽到（相對於實際開考時間）
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  for (let i = 0; i < 3; i++) {
    await f.call('attendanceCheckIn', f.students[i], { code: att.live.code });
  }
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  // 開考，10 人全作答，收卷
  f.setClock(Date.now());
  const { sittingId } = await f.createQuiz(1, '2026-12-31');
  await f.openQuiz(sittingId);
  for (const st of f.students) await f.answer(st, sittingId, true);
  await f.endQuiz(sittingId);
  const quizCtrl = f.db.data.get(`courses/C/platformQuizzes/${sittingId}`);

  const p1 = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p1.summary.pendingCount, 7);

  // 待確認學生呼叫 quizGet、prescriptionOpen、prescriptionList 皆拿不到分數與詳解
  const pendingView = await f.call('quizGet', f.students[3], { sittingId });
  assert.equal(pendingView.result, undefined);
  assert.equal(pendingView.presenceBlock, 'pending');
  assert.equal(pendingView.postExamSigninHint, true);
  await assert.rejects(f.call('prescriptionOpen', f.students[3], { sittingId }), /尚未簽到/);
  const listBefore = await f.call('prescriptionList', f.students[3], { kind: 'candidates' });
  assert.equal(listBefore.candidates.length, 0);

  // 已簽到學生正常看到分數
  const signedView = await f.call('quizGet', f.students[0], { sittingId });
  assert.equal(signedView.result.score, 100);

  // 收卷後重開點名 1 分鐘（設定時鐘 > closedAt），4–9 號（6 人）補簽，10 號（index 9）仍未簽
  // 若恰逢跨午夜執行，對齊點名日期以符合 attendanceReopen「限當日」規則
  const { taipeiDate } = require('../lib/shared/attendance.js');
  const reopenAt = quizCtrl.closedAt + 60_000;
  const attDoc = f.db.data.get(`courses/C/attendance/${att.session.id}`);
  f.db.data.set(`courses/C/attendance/${att.session.id}`, { ...attDoc, date: taipeiDate(reopenAt) });
  f.setClock(reopenAt);
  await f.call('attendanceReopen', f.teacher, { sessionId: att.session.id, minutes: 1 });
  const live = await f.call('attendanceLive', f.teacher, {});
  for (let i = 3; i < 9; i++) {
    await f.call('attendanceCheckIn', f.students[i], { code: live.code });
  }
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  const p2 = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p2.summary.pendingCount, 1);
  assert.equal(p2.presence.rows.SIM010.result, 'pending');
  for (let i = 3; i < 9; i++) {
    assert.equal(p2.presence.rows[f.students[i].studentId].result, 'late_signed');
    assert.equal((await f.call('quizGet', f.students[i], { sittingId })).result.score, 100);
  }
  assert.equal((await f.call('quizGet', f.students[9], { sittingId })).result, undefined);
});

test('情境 2：考前沒點名 → 稍後處理即顯示；後續開點名再轉為待確認', async () => {
  const f = setupFull(3);
  const { sittingId } = await f.createQuiz(2, '2026-12-31');
  await f.openQuiz(sittingId);
  for (const st of f.students) await f.answer(st, sittingId, true);
  await f.endQuiz(sittingId);

  const p1 = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p1.presence.status, 'no_attendance');
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).presenceBlock, 'waiting_signin');
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result, undefined);

  await f.call('quizPresenceDismiss', f.teacher, { sittingId });
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result.score, 100);

  // 學生先開了處方籤，之後老師才開點名且該生未簽 → 處方籤也要擋
  await f.answer(f.students[1], uuid(99), true).catch(() => {});
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  await f.call('attendanceCheckIn', f.students[0], { code: att.live.code });
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  const p2 = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p2.presence.status, 'matched');
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result.score, 100);
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).result, undefined);
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).presenceBlock, 'pending');
});

test('情境 3：不在場不採計、試題分析保留、取消不採計恢復、auditLog 與各入口一致', async () => {
  const f = setupFull(4);
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  await f.call('attendanceCheckIn', f.students[0], { code: att.live.code });
  await f.call('attendanceCheckIn', f.students[1], { code: att.live.code });
  await f.call('attendanceCheckIn', f.students[2], { code: att.live.code });
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  const { examId, sittingId } = await f.createQuiz(3, '2026-12-31');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, true);  // 100
  await f.answer(f.students[1], sittingId, true);  // 100
  await f.answer(f.students[2], sittingId, false); // 50
  await f.answer(f.students[3], sittingId, false); // 50 (未簽到)
  await f.endQuiz(sittingId);

  // 學生 4 標記不在場（不傳 note → 自動填「教師現場點名未到」）
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM004'], mark: 'absent' });
  const viewAbsent = await f.call('quizGet', f.students[3], { sittingId });
  assert.equal(viewAbsent.result, undefined);
  assert.equal(viewAbsent.presenceBlock, 'absent');
  assert.equal(JSON.stringify(viewAbsent).includes('教師現場點名未到'), false, '學生端不可含教師備註');

  // 非教師不能標記或讀取
  await assert.rejects(f.call('quizPresenceGet', f.students[0], { sittingId }), /權限/);
  await assert.rejects(f.call('quizPresenceMark', f.students[0], { sittingId, studentIds: ['SIM004'], mark: 'present' }), /權限/);

  // 總表：SIM004 為 presence_absent（保留原始 50 分，不算缺考）
  const sum1 = (await f.call('examCenterSummary', f.teacher, { classId: f.classId })).summary;
  assert.deepEqual(cellView(sum1, 'SIM004', sittingId), { kind: 'presence_absent', rawScore: 50, blank: false });

  // 報表：平均排除 SIM004（(100+100+50)/3 = 83.33），但試題分析仍含 4 人
  const rep1 = await f.call('zuvioReport', f.teacher, { examId, sittingIds: [sittingId], classId: f.classId });
  assert.equal(rep1.report.students, 3);
  assert.equal(rep1.platformStats.count, 3);
  assert.equal(rep1.analysis.summary.students, 4);
  assert.equal(rep1.excludedByPresenceCount, 1);

  // 班級匯出：保留原始分數與三欄，採計分數留空
  const exp1 = await f.call('examCenterExport', f.teacher, { classId: f.classId, sittings: [{ examId, sittingId }] });
  const r4 = exp1.results.find((r) => r.studentId === 'SIM004');
  assert.equal(r4.presenceAbsent, true);
  assert.equal(r4.rawScore, 50);
  assert.equal(r4.signinStatus, '待確認');
  assert.equal(r4.presenceMark, '不在場');
  assert.equal(r4.presenceNote, '教師現場點名未到');

  // 未到場學生不可補考
  const t = await f.call('quizTeacherGet', f.teacher, { sittingId });
  await assert.rejects(
    f.call('quizControl', f.teacher, { sittingId, action: 'makeup', ctl: t.quiz.ctl, round: t.quiz.round, studentIds: ['SIM004'] }),
    /未到場|未開始/,
  );

  // examCenterRebuild 不會讓不在場分數復活
  const rebuilt = (await f.call('examCenterRebuild', f.teacher, { classId: f.classId })).summary;
  assert.equal(cellView(rebuilt, 'SIM004', sittingId).kind, 'presence_absent');

  // 取消不採計：自動備註清除、成績恢復且學生不必補簽到、報表與總表恢復 4 人
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM004'], mark: 'present' });
  const pAfter = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(pAfter.presence.rows.SIM004.note, undefined);
  assert.equal((await f.call('quizGet', f.students[3], { sittingId })).result.score, 50);
  const rep2 = await f.call('zuvioReport', f.teacher, { examId, sittingIds: [sittingId], classId: f.classId });
  assert.equal(rep2.report.students, 4);
  assert.equal(rep2.platformStats.count, 4);

  // auditLog 留有兩次標記紀錄
  const audits = [...f.db.data.entries()].filter(([k]) => k.startsWith('courses/C/auditLog/')).map(([, v]) => v);
  assert.equal(audits.filter((a) => a.type === 'quizPresenceMark').length, 2);
});

test('情境 4：已開立的處方籤在教師標〔不在場〕後立刻阻擋（不洩漏答案、詳解與錯題數）', async () => {
  const f = setupFull(2);
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  await f.call('attendanceCheckIn', f.students[0], { code: att.live.code });
  await f.call('attendanceCheckIn', f.students[1], { code: att.live.code });
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  const { sittingId } = await f.createQuiz(4, '2026-12-31');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, false); // 答錯 1 題
  await f.endQuiz(sittingId);

  const opened = await f.call('prescriptionOpen', f.students[0], { sittingId });
  assert.equal(opened.prescription.wrongCount, 1);
  assert.equal((await f.call('prescriptionList', f.students[0], { kind: 'opened' })).opened.length, 1);

  // 標記不在場（即使原本已簽到）
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], mark: 'absent', note: '確認中途離場' });
  await assert.rejects(f.call('prescriptionOpen', f.students[0], { sittingId }), /未到場考試/);
  await assert.rejects(f.call('prescriptionGet', f.students[0], { sittingId }), /未到場考試/);
  assert.equal((await f.call('prescriptionList', f.students[0], { kind: 'opened' })).opened.length, 0);

  // 取消不採計後恢復且保留自寫備註
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], mark: 'present' });
  assert.equal((await f.call('prescriptionGet', f.students[0], { sittingId })).prescription.wrongCount, 1);
  const p = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p.presence.rows.SIM001.note, '確認中途離場');
});

test('情境 4b：學生已簽到但點名尚未結束時，回傳 signed_waiting_close（「已簽到，點名結束後顯示成績」）', async () => {
  const f = setupFull(2);
  const { sittingId } = await f.createQuiz(11, '2026-12-31');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, true);
  await f.endQuiz(sittingId);
  // 還沒開點名時是 waiting_signin
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).presenceBlock, 'waiting_signin');
  // 老師開點名，學生簽到但點名還沒結束
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  await f.call('attendanceCheckIn', f.students[0], { code: att.live.code });
  const waiting = await f.call('quizGet', f.students[0], { sittingId });
  assert.equal(waiting.result, undefined);
  assert.equal(waiting.presenceBlock, 'signed_waiting_close');
  assert.equal(waiting.presenceMessage, '已簽到，點名結束後顯示成績');
  // 點名結束後立即看到成績
  f.advance(60_000);
  await f.call('attendanceControl', f.teacher, { action: 'end' });
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result.score, 100);
});

test('情境 5：上線前舊場次（無 presence、已補考覆寫 openedAt）→ 補比對只提醒、不遮分數', async () => {
  const f = setupFull(3, { attendance: true });
  const { examId, sittingId } = await f.createQuiz(5, '2026-12-20');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, true);
  await f.answer(f.students[1], sittingId, true);
  await f.endQuiz(sittingId);

  // 模擬「上線前舊場次」：刪掉 presence 與 control.presence，並開過補考（round 1）讓 control.openedAt 變晚
  f.db.data.delete(`courses/C/platformQuizzes/${sittingId}/presence/current`);
  const ctrl = f.db.data.get(`courses/C/platformQuizzes/${sittingId}`);
  const r0Time = Date.parse('2026-12-31T15:03:00+08:00');
  const s0 = f.db.data.get(`courses/C/platformQuizzes/${sittingId}/sessions/SIM001`);
  const s1 = f.db.data.get(`courses/C/platformQuizzes/${sittingId}/sessions/SIM002`);
  f.db.data.set(`courses/C/platformQuizzes/${sittingId}/sessions/SIM001`, { ...s0, startedAt: r0Time, submittedAt: r0Time + 10 * MIN });
  f.db.data.set(`courses/C/platformQuizzes/${sittingId}/sessions/SIM002`, { ...s1, startedAt: r0Time + 1000, submittedAt: r0Time + 10 * MIN });
  delete ctrl.presence;
  // 假設兩天後開過補考，openedAt 被覆寫
  f.db.data.set(`courses/C/platformQuizzes/${sittingId}`, { ...ctrl, round: 1, openedAt: r0Time + 48 * 3600_000, closedAt: r0Time + 50 * 3600_000 });
  // 模擬 15:01 點名（只有 SIM001 簽到）
  f.db.data.set(`courses/C/attendance/old-att`, {
    id: 'old-att', kind: 'roll', date: '2026-12-31', period: 1, classIds: [f.classId],
    status: 'closed', startedAt: r0Time - 2 * MIN, endsAt: r0Time - MIN, closedAt: r0Time - MIN,
    durationSec: 60, codeSec: 60, qrSec: 15,
  });
  f.db.data.set(`courses/C/attendance/old-att/records/sim1@example.test`, {
    email: 'sim1@example.test', studentId: 'SIM001', name: '合成生1', classId: f.classId,
    status: 'present', signedAt: r0Time - 90_000, via: 'qr',
  });
  f.db.data.set(`courses/C/attendance/old-att/records/sim2@example.test`, {
    email: 'sim2@example.test', studentId: 'SIM002', name: '合成生2', classId: f.classId,
    status: 'absent', via: 'auto',
  });

  // 補比對（teacher 打開單場頁）
  const p = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(p.presence.legacy, true);
  assert.equal(p.presence.rows.SIM002.result, 'pending');
  // 舊場次待確認學生仍看得到成績！
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).result.score, 100);
  // 教師明確標〔不在場〕才遮蔽
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM002'], mark: 'absent' });
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).result, undefined);
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).presenceBlock, 'absent');
  // 點名紀錄不變
  assert.equal(f.db.data.get(`courses/C/attendance/old-att/records/sim2@example.test`).status, 'absent');
});

test('情境 6：建立日與開考日不同 → 成績總表與「當天缺席」使用實際開考日', async () => {
  const f = setupFull(2);
  // 建立日 2026-12-20，實際開考日為今天（Date.now()）
  const { taipeiDate } = require('../lib/shared/attendance.js');
  const { sittingId } = await f.createQuiz(6, '2026-12-20');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, true);
  await f.endQuiz(sittingId);
  const actualDay = taipeiDate(f.db.data.get(`courses/C/platformQuizzes/${sittingId}`).openedAt);

  f.db.data.set('courses/C/attendance/day-att', {
    id: 'day-att', kind: 'roll', date: actualDay, period: 1, classIds: [f.classId],
    status: 'closed', startedAt: f.now(), endsAt: f.now() + MIN, closedAt: f.now() + MIN,
    durationSec: 60, codeSec: 60, qrSec: 15,
  });
  f.db.data.set('courses/C/attendance/day-att/records/sim2@example.test', {
    email: 'sim2@example.test', studentId: 'SIM002', name: '合成生2', classId: f.classId, status: 'absent', via: 'auto',
  });
  const sum = (await f.call('examCenterRebuild', f.teacher, { classId: f.classId })).summary;
  assert.equal(sum.sittings[sittingId].date, actualDay);
  assert.deepEqual(sum.dayAbsent[actualDay], ['SIM002']);
});

test('情境 7：點名結束觸發比對失敗時不影響點名結束；55 人場次讀寫量測', async () => {
  const f = setupFull(55);
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  for (let i = 0; i < 48; i++) await f.call('attendanceCheckIn', f.students[i], { code: att.live.code });
  f.advance(60_000);
  f.setFailPresence(true);
  const ended = await f.call('attendanceControl', f.teacher, { action: 'end' });
  assert.equal(ended.session.status, 'closed');
  f.setFailPresence(false);

  const { sittingId } = await f.createQuiz(7, '2026-12-31');
  await f.openQuiz(sittingId);
  for (const st of f.students) await f.answer(st, sittingId, true);
  await f.endQuiz(sittingId);

  f.db.resetOps();
  await recomputeSittingPresence(f.db, 'C', sittingId, { trigger: 'teacher', now: f.now() });
  const ops = f.db.ops();
  console.log(JSON.stringify({ presenceMatch55: ops }));
  assert.ok(ops.reads < 200, `reads expected < 200, got ${ops.reads}`);
  assert.ok(ops.writes <= 10, `writes expected <= 10, got ${ops.writes}`);
});

test('情境 8：收卷時比對直接失敗／逾時都不拖住回應，寫 failed 且學生看得到成績', async () => {
  // 8a: 直接失敗
  const fFail = setupFull(2, {
    recomputePresence: async () => { throw new Error('finish match boom'); },
  });
  const q1 = await fFail.createQuiz(8, '2026-12-31');
  await fFail.openQuiz(q1.sittingId);
  await fFail.answer(fFail.students[0], q1.sittingId, true);
  await fFail.endQuiz(q1.sittingId);
  const ctrl1 = fFail.db.data.get(`courses/C/platformQuizzes/${q1.sittingId}`);
  assert.equal(ctrl1.state, 'released');
  assert.equal(ctrl1.presence.status, 'failed');
  assert.equal((await fFail.call('quizGet', fFail.students[0], { sittingId: q1.sittingId })).result.score, 100);

  // 8b: 逾時（設定 50ms 上限，比對掛住 2000ms → 立刻回傳 failed 不轉圈）
  const tStart = Date.now();
  const fSlow = setupFull(2, {
    presenceTimeoutMs: 50,
    recomputePresence: async () => new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
  });
  const q2 = await fSlow.createQuiz(9, '2026-12-31');
  await fSlow.openQuiz(q2.sittingId);
  await fSlow.answer(fSlow.students[0], q2.sittingId, true);
  const beforeEnd = Date.now();
  await fSlow.endQuiz(q2.sittingId);
  const elapsed = Date.now() - beforeEnd;
  assert.ok(elapsed < 1000, `endQuiz should not wait for hung matcher, got ${elapsed}ms`);
  assert.ok(Date.now() - tStart < 1500);
  const ctrl2 = fSlow.db.data.get(`courses/C/platformQuizzes/${q2.sittingId}`);
  assert.equal(ctrl2.state, 'released');
  assert.equal(ctrl2.presence.status, 'failed');
  assert.equal((await fSlow.call('quizGet', fSlow.students[0], { sittingId: q2.sittingId })).result.score, 100);

  // 8c: 晚到的比對結果不可覆蓋較新的比對
  const newer = await recomputeSittingPresence(fFail.db, 'C', q1.sittingId, { trigger: 'teacher', matchStartedAt: 5000, now: fFail.now() });
  assert.ok(newer);
  const stale = await recomputeSittingPresence(fFail.db, 'C', q1.sittingId, { trigger: 'teacher', matchStartedAt: 1000, now: fFail.now() });
  assert.equal(stale, null);
});

test('情境 9：關閉點名功能後，不在場學生仍看不到分數與處方籤，教師仍可讀取並取消不採計', async () => {
  const f = setupFull(2, { attendance: true });
  const { sittingId } = await f.createQuiz(10, '2026-12-31');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, false); // 答錯 1 題
  await f.answer(f.students[1], sittingId, true);
  await f.endQuiz(sittingId);

  // 學生 0 標〔不在場〕（含自動備註重存仍保持 noteAuto）
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], mark: 'absent' });
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], note: '教師現場點名未到' });

  // 先開處方籤會被拒；假設原本開過也要被拒
  f.db.data.set(`courses/C/prescriptions/${sittingId}_SIM001`, {
    sittingId, examId: uuid(10), round: 0, studentId: 'SIM001', uid: 'u1', classId: f.classId,
    title: '呼吸小考', label: '第1次', openedAt: f.now(), itemCount: 2, wrongCount: 1,
    plan: { type: 'single', tooLong: false, units: [], focus: [], list: [], reference: [] },
    codeFlag: false, status: 'opened',
  });

  // 關閉課程點名功能
  const course = f.db.data.get('courses/C');
  course.features.attendance = false;

  // 不在場學生仍看不到分數與處方籤
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result, undefined);
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).presenceBlock, 'absent');
  await assert.rejects(f.call('prescriptionOpen', f.students[0], { sittingId }), /未到場考試/);
  await assert.rejects(f.call('prescriptionGet', f.students[0], { sittingId }), /未到場考試/);
  assert.equal((await f.call('prescriptionList', f.students[0], { kind: 'opened' })).opened.length, 0);

  // 另一位學生（非不在場）照常顯示
  assert.equal((await f.call('quizGet', f.students[1], { sittingId })).result.score, 100);

  // 教師仍可讀取並取消不採計，自動備註一併清除
  const got = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(got.enabled, false);
  assert.equal(got.hasData, true);
  await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], mark: 'present' });
  assert.equal((await f.call('quizGet', f.students[0], { sittingId })).result.score, 50);
  const after = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(after.presence.rows.SIM001.note, undefined);
});

test('情境 10：考完重開簽到後 summary.postExamSignin 為 true（dismissed 仍 false），且 zuvioListExams 支援 includeServerAt', async () => {
  const f = setupFull(2, { attendance: true });
  const att = await f.call('attendanceStart', f.teacher, { classIds: [f.classId], durationSec: 60 });
  const attId = att.session.id;
  await f.call('attendanceControl', f.teacher, { action: 'end' });
  f.advance(2 * MIN);

  const { sittingId } = await f.createQuiz(11, '2026-12-31');
  await f.openQuiz(sittingId);
  await f.answer(f.students[0], sittingId, true);
  await f.answer(f.students[1], sittingId, true);
  await f.endQuiz(sittingId);

  const before = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(before.summary.postExamSignin, undefined);
  assert.equal(before.summary.dismissed, undefined);

  // 收卷後再開放 1 分鐘並結束（不呼叫 dismiss）
  f.advance(MIN);
  await f.call('attendanceReopen', f.teacher, { sessionId: attId, minutes: 1 });
  f.advance(MIN);
  await f.call('attendanceControl', f.teacher, { action: 'end' });

  const after = await f.call('quizPresenceGet', f.teacher, { sittingId });
  assert.equal(after.summary.postExamSignin, true);
  assert.equal(after.summary.dismissed, undefined);

  // 標記後仍保留 postExamSignin，不增加額外讀取
  const marked = await f.call('quizPresenceMark', f.teacher, { sittingId, studentIds: ['SIM001'], mark: 'present' });
  assert.equal(marked.summary.postExamSignin, true);

  // zuvioListExams 預設回陣列；includeServerAt 回 { exams, serverAt }
  const plainList = await f.call('zuvioListExams', f.teacher, { classId: f.classId });
  assert.ok(Array.isArray(plainList));
  const clocked = await f.call('zuvioListExams', f.teacher, { classId: f.classId, includeServerAt: true });
  assert.ok(Array.isArray(clocked.exams));
  assert.equal(typeof clocked.serverAt, 'number');
  assert.ok(clocked.serverAt > 0);
});
