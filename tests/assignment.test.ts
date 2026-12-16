import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignmentRetainUntil, assignmentSheet, assignmentWindow, buildAssignmentSubmission, scaledSize,
  summarizeAssignments, validateAssignmentConfig, validateAssignmentFiles,
} from '../shared/assignment';
import { validateCourseDraft } from '../shared/courseValidation';
import { normalizeCourseFeatures } from '../shared/features';
const MB = 1024 * 1024, t = (s: string) => Date.parse(s + '+08:00');
const config = validateAssignmentConfig({ opensAt: '2026-12-01T08:00', dueAt: '2026-12-20T23:59', closesAt: '2026-12-22T23:59', maxFiles: 3 });
test('作業設定：截止必填、開放早於截止、最後收件不早於截止、檔數 1–5、留白採預設', () => {
  assert.deepEqual(validateAssignmentConfig({ dueAt: '2026-12-20T23:59' }), { opensAt: '', dueAt: '2026-12-20T23:59', closesAt: '', maxFiles: 5 });
  assert.throws(() => validateAssignmentConfig({}), /截止時間/);
  assert.throws(() => validateAssignmentConfig({ dueAt: 'not a date' }), /截止時間/);
  assert.throws(() => validateAssignmentConfig({ dueAt: '2026-12-20T23:59', opensAt: '2026-12-21T00:00' }), /開放時間/);
  assert.throws(() => validateAssignmentConfig({ dueAt: '2026-12-20T23:59', closesAt: '2026-12-19T00:00' }), /最後收件/);
  assert.throws(() => validateAssignmentConfig({ dueAt: '2026-12-20T23:59', maxFiles: 6 }), /1–5/);
});
test('時間判定（台北時間）：開放前、準時、遲交、關閉；沒有最後收件時截止即關', () => {
  assert.equal(assignmentWindow(config, '', t('2026-11-30T23:00')), 'notOpen');
  assert.equal(assignmentWindow(config, '', t('2026-12-20T23:58')), 'open');
  assert.equal(assignmentWindow(config, '', t('2026-12-20T23:59')), 'late');
  assert.equal(assignmentWindow(config, '', t('2026-12-22T23:59')), 'closed');
  assert.equal(assignmentWindow({ ...config, closesAt: '' }, '', t('2026-12-20T23:59')), 'closed');
  assert.equal(assignmentWindow({ ...config, opensAt: '' }, '2026-12-25T00:00', t('2026-12-10T00:00')), 'notOpen');
});
test('檔案驗證：類型、單檔上限、合計 20MB、數量、重複與檔案代碼', () => {
  const f = (fileId: string, contentType: any, size: number) => ({ fileId, contentType, size });
  assert.equal(validateAssignmentFiles([f('aaaaaaaaaa', 'image/png', 5 * MB), f('bbbbbbbbbb', 'application/pdf', 10 * MB)], 5).length, 2);
  assert.throws(() => validateAssignmentFiles([], 5), /至少/);
  assert.throws(() => validateAssignmentFiles([f('aaaaaaaaaa', 'image/heic', MB)], 5), /只收/);
  assert.throws(() => validateAssignmentFiles([f('aaaaaaaaaa', 'image/jpeg', 5 * MB + 1)], 5), /5MB/);
  assert.throws(() => validateAssignmentFiles(['a', 'b', 'c'].map((x) => f(x.repeat(10), 'application/pdf', 7 * MB)), 5), /20MB/);
  assert.throws(() => validateAssignmentFiles(['a', 'b'].map((x) => f(x.repeat(10), 'image/png', MB)), 1), /最多上傳 1/);
  assert.throws(() => validateAssignmentFiles([f('aaaaaaaaaa', 'image/png', MB), f('aaaaaaaaaa', 'image/png', MB)], 5), /重複/);
  assert.throws(() => validateAssignmentFiles([f('../x/abcdef', 'image/png', MB)], 5), /代碼/);
});
test('繳交紀錄：重交保留首次與每次時間、遲交旗標、保存期限＝截止加 6 個月、不含 undefined', () => {
  const files = [{ fileId: 'aaaaaaaaaa', contentType: 'image/jpeg' as const, size: MB }];
  const first = buildAssignmentSubmission({ uid: 'u', classId: 'A' }, files, null, config, 'open', 1);
  const second = buildAssignmentSubmission({ uid: 'u', classId: 'A', studentId: 'T1', name: '測試' }, files, first, config, 'late', 2);
  assert.deepEqual([second.firstSubmittedAt, second.submitHistory, second.late], [1, [1, 2], true]);
  assert.equal(first.studentId, '');
  assert(!JSON.stringify(Object.values(first)).includes('undefined'));
  assert.equal(new Date(assignmentRetainUntil(config)).toISOString(), '2027-06-20T15:59:00.000Z');
  assert.throws(() => buildAssignmentSubmission({ uid: 'u', classId: 'A' }, files, null, config, 'closed', 3), /最後收件/);
  assert.throws(() => buildAssignmentSubmission({ uid: 'u', classId: 'A' }, files, null, config, 'notOpen', 3), /尚未開放/);
});
test('收件總表：名冊每人一列、狀態計數、xlsx 欄位', () => {
  const files = [{ fileId: 'aaaaaaaaaa', contentType: 'image/jpeg' as const, size: MB }];
  const sub = (uid: string, studentId: string, late: boolean) => ({ ...buildAssignmentSubmission({ uid, classId: 'A', studentId, name: '' }, files, null, config, late ? 'late' : 'open', t('2026-12-21T08:00')) });
  const roster = [['T2', 'B'], ['T1', 'A'], ['T3', 'A']].map(([studentId, classId]) => ({ studentId, classId, name: '測試' + studentId, email: '', enabled: true }));
  const s = summarizeAssignments([sub('u1', 'T1', false), sub('u2', 'T2', true), sub('x', 'T9', false)], roster);
  assert.deepEqual(s.counts, { submitted: 1, late: 1, missing: 1, roster: 3 });
  assert.deepEqual(s.rows.map((r) => r.studentId), ['T1', 'T3', 'T2']);
  const sheet = assignmentSheet(s.rows);
  assert.deepEqual(sheet[0], ['學號', '姓名', '班級', '狀態', '繳交時間', '遲交', '檔數']);
  assert.deepEqual(sheet[3], ['T2', '測試T2', 'B', '遲交', '2026-12-21 08:00', '是', 1]);
  assert.deepEqual(sheet[2].slice(3), ['未交', '', '', 0]);
});
test('壓縮尺寸、功能開關預設關閉、課程草稿驗證作業活動', () => {
  assert.deepEqual(scaledSize(4032, 3024), { width: 2000, height: 1500 });
  assert.deepEqual(scaledSize(800, 600), { width: 800, height: 600 });
  assert.equal(normalizeCourseFeatures({}).assignments, false);
  const course: any = { id: 'c1', title: 'x', description: '', term: '115-1', classIds: ['A'], sheetsUrl: '', units: [], chapters: { 第一章: { title: '第一章', description: '', required: true, threshold: 80, opensAt: '', dueAt: '', activities: [{ id: 'hw', title: '作業', type: 'assignment', phase: 'after', url: '', description: '', tracking: 'reading', assignment: { dueAt: '2026-12-20T23:59' } }] } } };
  validateCourseDraft(course);
  assert.equal(course.chapters['第一章'].activities[0].assignment.maxFiles, 5);
  assert.equal(course.chapters['第一章'].activities[0].tracking, undefined);
  course.chapters['第一章'].activities[0].assignment = {};
  assert.throws(() => validateCourseDraft(course), /截止時間/);
});
