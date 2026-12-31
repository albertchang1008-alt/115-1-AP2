import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESENCE_AUTO_ABSENT_NOTE,
  PRESENCE_COMPUTING_TIMEOUT_MS,
  PRESENCE_NO_ATTENDANCE_WAIT_MS,
  PRESENCE_WINDOW_MS,
  actualExamDate,
  applyPresenceMark,
  attendanceInterval,
  buildPresenceWindow,
  computePresenceMatch,
  datesBetweenTaipei,
  intervalsOverlap,
  presenceStudentBlock,
  type QuizPresenceDetail,
} from '../shared/quizPresence';
import { resultVisible } from '../shared/platformQuiz';
import {
  applySittingPresence,
  applySittingResults,
  buildExportSheets,
  cellView,
  absentCount,
  type ExportPayload,
} from '../shared/examCenter';
import { researchCsv } from '../shared/zuvioExt';
import type { AttendanceRecord, AttendanceSession } from '../shared/attendance';

const T0 = Date.parse('2026-12-31T15:03:00+08:00');
const MIN = 60_000;

function sess(overrides: Partial<AttendanceSession> = {}): AttendanceSession {
  const startedAt = T0 - 2 * MIN;
  return {
    id: 'att-1',
    kind: 'roll',
    date: '2026-12-31',
    period: 1,
    classIds: ['N527'],
    status: 'closed',
    startedAt,
    endsAt: startedAt + MIN,
    closedAt: startedAt + MIN,
    durationSec: 60,
    codeSec: 60,
    qrSec: 15,
    ...overrides,
  };
}

function rec(studentId: string, overrides: Partial<AttendanceRecord> = {}): AttendanceRecord {
  return {
    email: `${studentId.toLowerCase()}@example.test`,
    studentId,
    name: `學生${studentId}`,
    classId: 'N527',
    status: 'absent',
    via: 'auto',
    ...overrides,
  };
}

test('簽到比對：已簽到、考完才簽到、待確認、教師手動改出席、忽略試簽與已刪除', () => {
  const win = buildPresenceWindow(T0, T0 + 10 * MIN);
  const responders = [
    { studentId: 'S1', name: '甲', startedAt: T0 + 1000, submittedAt: T0 + 8 * MIN },
    { studentId: 'S2', name: '乙', startedAt: T0 + 2000, submittedAt: T0 + 8 * MIN },
    { studentId: 'S3', name: '丙', startedAt: T0 + 3000, submittedAt: T0 + 8 * MIN },
    { studentId: 'S4', name: '丁', startedAt: T0 + 4000, submittedAt: T0 + 8 * MIN },
  ];
  const s1 = sess({ id: 'att-1', reopenedAt: T0 + 11 * MIN, endsAt: T0 + 12 * MIN, closedAt: T0 + 12 * MIN });
  const sTrial = sess({ id: 'trial-1', kind: 'trial' });
  const sDeleted = sess({ id: 'del-1', deletedAt: T0 + 13 * MIN });
  const { detail, control, summary } = computePresenceMatch({
    sittingId: 'sit-1',
    examId: 'ex-1',
    classId: 'N527',
    window: win,
    legacy: false,
    responders,
    attendance: [
      {
        session: s1,
        records: [
          rec('S1', { status: 'present', signedAt: T0 - MIN, via: 'qr' }),
          rec('S2', { status: 'present', signedAt: T0 + 11.5 * MIN, via: 'qr', reopened: true }),
          rec('S3', { status: 'present', signedAt: T0 + 15 * MIN, via: 'teacher', edited: true }),
          rec('S4', { status: 'absent', via: 'auto' }),
        ],
      },
      { session: sTrial, records: [rec('S4', { status: 'present', signedAt: T0 })] },
      { session: sDeleted, records: [rec('S4', { status: 'present', signedAt: T0 })] },
    ],
    now: T0 + 15 * MIN,
  });

  assert.equal(detail.status, 'matched');
  assert.deepEqual(detail.attendanceSessionIds, ['att-1']);
  assert.equal(detail.rows.S1.result, 'signed');
  assert.equal(detail.rows.S2.result, 'late_signed');
  assert.equal(detail.rows.S3.result, 'signed');
  assert.equal(detail.rows.S4.result, 'pending');
  assert.deepEqual(control.pendingIds, ['S4']);
  assert.equal(summary.pendingCount, 1);
  assert.equal(summary.actualDate, '2026-12-31');
});

test('簽到時間範圍：開考前 29.5 分、收卷後 44 分採計；61 分不採計', () => {
  const closedAt = T0 + 10 * MIN;
  const win = buildPresenceWindow(T0, closedAt);
  assert.equal(win.windowStart, T0 - PRESENCE_WINDOW_MS);
  assert.equal(win.windowEnd, closedAt + PRESENCE_WINDOW_MS);

  const before295 = attendanceInterval(sess({ startedAt: T0 - 29.5 * MIN, endsAt: T0 - 28.5 * MIN, closedAt: T0 - 28.5 * MIN }));
  const after44 = attendanceInterval(sess({ startedAt: closedAt + 44 * MIN, endsAt: closedAt + 45 * MIN, closedAt: closedAt + 45 * MIN }));
  const after61 = attendanceInterval(sess({ startedAt: closedAt + 61 * MIN, endsAt: closedAt + 62 * MIN, closedAt: closedAt + 62 * MIN }));
  const before61 = attendanceInterval(sess({ startedAt: T0 - 62 * MIN, endsAt: T0 - 61 * MIN, closedAt: T0 - 61 * MIN }));

  assert.equal(intervalsOverlap(before295.start, before295.end, win.windowStart, win.windowEnd), true);
  assert.equal(intervalsOverlap(after44.start, after44.end, win.windowStart, win.windowEnd), true);
  assert.equal(intervalsOverlap(after61.start, after61.end, win.windowStart, win.windowEnd), false);
  assert.equal(intervalsOverlap(before61.start, before61.end, win.windowStart, win.windowEnd), false);

  assert.deepEqual(
    datesBetweenTaipei(Date.parse('2026-12-31T23:30:00+08:00'), Date.parse('2027-01-01T00:30:00+08:00')),
    ['2026-12-31', '2027-01-01'],
  );
  assert.equal(actualExamDate(T0, '2026-12-20'), '2026-12-31');
  assert.equal(actualExamDate(0, '2026-12-20'), '2026-12-20');
});

test('重算保留教師標記與備註；不在場者後來補簽加註 lateSignedAfterMark', () => {
  const win = buildPresenceWindow(T0, T0 + 10 * MIN);
  const existing: Partial<QuizPresenceDetail> = {
    rows: {
      S1: {
        studentId: 'S1', name: '甲', startedAt: T0, result: 'pending',
        mark: 'absent', note: '生病未到', noteAuto: false, markedAt: T0 + 11 * MIN, markedBy: 't1',
      },
    },
  };
  const { detail, control } = computePresenceMatch({
    sittingId: 'sit-1',
    examId: 'ex-1',
    classId: 'N527',
    window: win,
    legacy: false,
    responders: [{ studentId: 'S1', name: '甲', startedAt: T0 }],
    attendance: [{
      session: sess({ reopenedAt: T0 + 11 * MIN, endsAt: T0 + 12 * MIN, closedAt: T0 + 12 * MIN }),
      records: [rec('S1', { status: 'present', signedAt: T0 + 11.5 * MIN, via: 'qr', reopened: true })],
    }],
    existing,
    now: T0 + 15 * MIN,
  });
  assert.equal(detail.rows.S1.mark, 'absent');
  assert.equal(detail.rows.S1.note, '生病未到');
  assert.equal(detail.rows.S1.lateSignedAfterMark, true);
  assert.deepEqual(control.absentIds, ['S1']);
  assert.deepEqual(control.pendingIds, []);
});

test('applyPresenceMark：自動備註填入與清除、自寫備註保留', () => {
  const base = { studentId: 'S1', name: '甲', startedAt: T0, result: 'pending' as const };
  const m1 = applyPresenceMark(base, { mark: 'absent' }, 't1', T0 + 100);
  assert.equal(m1.changed, true);
  assert.equal(m1.next.note, PRESENCE_AUTO_ABSENT_NOTE);
  assert.equal(m1.next.noteAuto, true);

  // 取消不採計：自動備註清除
  const c1 = applyPresenceMark(m1.next, { mark: 'present' }, 't1', T0 + 200);
  assert.equal(c1.changed, true);
  assert.equal(c1.next.mark, 'present');
  assert.equal(c1.next.note, undefined);

  // 自寫備註：再標不在場不覆蓋、取消時保留
  const custom = applyPresenceMark(base, { note: '教師手動備註' }, 't1', T0 + 300);
  assert.equal(custom.next.noteAuto, false);
  const m2 = applyPresenceMark(custom.next, { mark: 'absent' }, 't1', T0 + 400);
  assert.equal(m2.next.note, '教師手動備註');
  assert.equal(m2.next.noteAuto, false);
  const c2 = applyPresenceMark(m2.next, { mark: 'present' }, 't1', T0 + 500);
  assert.equal(c2.next.note, '教師手動備註');

  // 自動備註原文重存後，noteAuto 維持 true，取消時仍會清除
  const resaved = applyPresenceMark(m1.next, { note: PRESENCE_AUTO_ABSENT_NOTE }, 't1', T0 + 600);
  assert.equal(resaved.changed, false);
  assert.equal(resaved.next.noteAuto, true);
  const c3 = applyPresenceMark(resaved.next, { mark: 'present' }, 't1', T0 + 700);
  assert.equal(c3.next.note, undefined);
  assert.equal(c3.next.noteAuto, undefined);
});

test('學生端遮分數與逾時安全網（含 legacy 舊場次與補考）', () => {
  const closedAt = T0 + 10 * MIN;
  assert.equal(
    presenceStudentBlock({ status: 'computing', closedAt, absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 5000 }),
    'computing',
  );
  assert.equal(
    presenceStudentBlock({ status: 'computing', closedAt, absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + PRESENCE_COMPUTING_TIMEOUT_MS }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'no_attendance', closedAt, absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    'waiting_signin',
  );
  assert.equal(
    presenceStudentBlock({ status: 'no_attendance', closedAt, absentIds: [], dismissed: true }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'no_attendance', closedAt, absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + PRESENCE_NO_ATTENDANCE_WAIT_MS }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'matched', closedAt, pendingIds: ['S1'], absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    'pending',
  );
  // 舊場次：待確認不遮，不在場才遮
  assert.equal(
    presenceStudentBlock({ status: 'matched', legacy: true, closedAt, pendingIds: ['S1'], absentIds: [] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'matched', legacy: true, closedAt, pendingIds: [], absentIds: ['S1'] }, 0, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    'absent',
  );
  // 補考不受影響；關閉點名功能時 pending 照常顯示，但已標不在場仍不顯示
  assert.equal(
    presenceStudentBlock({ status: 'matched', closedAt, pendingIds: ['S1'], absentIds: ['S1'] }, 1, 'S1', { attendanceEnabled: true, now: closedAt + 60_000 }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'matched', closedAt, pendingIds: ['S1'], absentIds: [] }, 0, 'S1', { attendanceEnabled: false, now: closedAt + 60_000 }),
    null,
  );
  assert.equal(
    presenceStudentBlock({ status: 'matched', closedAt, pendingIds: ['S1'], absentIds: ['S1'] }, 0, 'S1', { attendanceEnabled: false, now: closedAt + 60_000 }),
    'absent',
  );

  // resultVisible 整合
  const rv = resultVisible(
    { releasedRound: 0, releasedAt: closedAt, presence: { status: 'matched', closedAt, pendingIds: ['S1'], absentIds: [] } },
    { round: 0, state: 'submitted', studentId: 'S1' },
    { moodEnabled: false, moodRecorded: false, attendanceEnabled: true, now: closedAt + 1000 },
  );
  assert.equal(rv.visible, false);
  assert.equal(rv.presenceBlock, 'pending');
});

test('成績總表與匯出：未到場與缺考分開、採計分數留空、保留原始分數與三欄', () => {
  const meta = { examId: 'e', title: '小考', label: '1', date: '2026-12-31', startsAt: T0, max: 100, mode: 'platform' as const };
  let s = applySittingResults(undefined, 'N527', 'S1', meta, [
    { studentId: 'A', score: 80 },
    { studentId: 'B', score: 60 },
  ], T0, { absentIds: ['B'], pendingIds: ['A'] });
  assert.deepEqual(cellView(s, 'A', 'S1'), { kind: 'done', score: 80, blank: false, pendingSignin: true });
  assert.deepEqual(cellView(s, 'B', 'S1'), { kind: 'presence_absent', rawScore: 60, blank: false });
  assert.equal(absentCount(s, 'B'), 0);
  assert.equal(absentCount(s, 'C'), 1);

  s = applySittingPresence(s, 'N527', 'S1', { absentIds: [], pendingIds: [] }, T0 + 1000)!;
  assert.deepEqual(cellView(s, 'B', 'S1'), { kind: 'done', score: 60, blank: false });

  const payload: ExportPayload = {
    courseId: 'C',
    classId: 'N527',
    className: '護527',
    students: [{ studentId: 'A', name: '甲' }, { studentId: 'B', name: '乙' }, { studentId: 'C', name: '丙' }],
    sittings: [{ id: 'S1', examId: 'e', title: '小考', label: '1', date: '2026-12-31', mode: 'platform', max: 100, items: [] }],
    results: [
      { sittingId: 'S1', studentId: 'A', score: 80, rawScore: 80, correct: 8, answers: {}, signinStatus: '已簽到' },
      { sittingId: 'S1', studentId: 'B', score: 60, rawScore: 60, correct: 6, answers: {}, presenceAbsent: true, signinStatus: '待確認', presenceMark: '不在場', presenceNote: '教師現場點名未到' },
    ],
  };
  const [summary, detail] = buildExportSheets(payload, ['summary', 'detail'], T0);
  // B: 分數留空、補考欄註明未到場、平均為 ''、缺考次數 0、未到場次數 1、原始分數 60
  const rowB = summary.rows[2];
  assert.equal(rowB[5], '');
  assert.equal(rowB[6], '未到場');
  assert.equal(rowB[7], '');
  assert.equal(rowB[8], 0);
  assert.equal(rowB[10], 1);
  assert.equal(rowB[11], 60);
  assert.equal(rowB[12], '待確認');
  assert.equal(rowB[13], '不在場');
  assert.equal(rowB[14], '教師現場點名未到');

  const dB = detail.rows[2];
  assert.equal(dB[10], '');
  assert.equal(dB[22], 60);
  assert.equal(dB[23], '未到場');
  assert.equal(dB[24], '待確認');
  assert.equal(dB[25], '不在場');
  assert.equal(dB[26], '教師現場點名未到');

  const csv = researchCsv(
    { title: 't', score: 10, items: [] },
    [{ classId: 'N527', sittingLabel: '1', startsAt: T0, mood: null, preExamStatus: 'none', score: null, correct: null, answers: {}, presenceAbsent: true }],
    true,
  );
  assert.match(csv.split(/\r?\n/)[0], /未到場"$/);
  assert.match(csv.split(/\r?\n/)[1], /是"$/);
});

test('postExamSignin：收卷前點名結束為 false；收卷後才開始或再開放為 true', () => {
  const closedAt = T0 + 10 * MIN;
  const win = buildPresenceWindow(T0, closedAt);
  const responders = [{ studentId: 'S1', name: '甲', startedAt: T0 + 1000, submittedAt: closedAt }];

  // 1) 收卷前點名結束 → false
  const before = computePresenceMatch({
    sittingId: 'sit-1', examId: 'ex-1', classId: 'N527', window: win, legacy: false, responders,
    attendance: [{ session: sess({ id: 'a1', startedAt: T0 - 2 * MIN, endsAt: T0 - MIN, closedAt: T0 - MIN }), records: [] }],
    now: closedAt + MIN,
  });
  assert.equal(before.detail.postExamSignin, undefined);
  assert.equal(before.summary.postExamSignin, undefined);

  // 2) 收卷後再開放（reopenedAt >= closedAt）→ true
  const reopened = computePresenceMatch({
    sittingId: 'sit-1', examId: 'ex-1', classId: 'N527', window: win, legacy: false, responders,
    attendance: [{ session: sess({ id: 'a1', startedAt: T0 - 2 * MIN, reopenedAt: closedAt, endsAt: closedAt + MIN, closedAt: closedAt + MIN }), records: [] }],
    now: closedAt + 2 * MIN,
  });
  assert.equal(reopened.detail.postExamSignin, true);
  assert.equal(reopened.summary.postExamSignin, true);

  // 3) 收卷後才新開點名（startedAt >= closedAt）→ true
  const startedAfter = computePresenceMatch({
    sittingId: 'sit-1', examId: 'ex-1', classId: 'N527', window: win, legacy: false, responders,
    attendance: [{ session: sess({ id: 'a2', startedAt: closedAt + 30_000, endsAt: closedAt + 90_000, closedAt: closedAt + 90_000 }), records: [] }],
    now: closedAt + 2 * MIN,
  });
  assert.equal(startedAfter.detail.postExamSignin, true);
  assert.equal(startedAfter.summary.postExamSignin, true);
});
