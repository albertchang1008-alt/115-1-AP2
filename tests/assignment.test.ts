import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assignmentRetainUntil, assignmentSheet, assignmentWall, assignmentWindow, assignmentZipEntries, splitAssignmentZip, type AssignmentRow, buildAssignmentSubmission, scaledSize,
  summarizeAssignments, validateAssignmentConfig, validateAssignmentFiles,
} from '../shared/assignment';
import { validateCourseDraft } from '../shared/courseValidation';
import { normalizeCourseFeatures } from '../shared/features';
import { buildAssignmentZip, ZIP_FAILURE_LIST } from '../src/assignmentZip';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const MB = 1024 * 1024, t = (s: string) => Date.parse(s + '+08:00');
const config = validateAssignmentConfig({ opensAt: '2026-12-01T08:00', dueAt: '2026-12-20T23:59', closesAt: '2026-12-22T23:59', maxFiles: 3 });
test('作業設定：截止必填、開放早於截止、最後收件不早於截止、檔數 1–5、留白採預設', () => {
  assert.deepEqual(validateAssignmentConfig({ dueAt: '2026-12-20T23:59' }), { opensAt: '', dueAt: '2026-12-20T23:59', closesAt: '', maxFiles: 5, allowResubmit: true });
  assert.equal(validateAssignmentConfig({ dueAt: '2026-12-20T23:59', allowResubmit: false }).allowResubmit, false);
  assert.throws(() => validateAssignmentConfig({ dueAt: '2026-12-20T23:59', allowResubmit: 'no' }), /交件規則/);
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
test('同一學號有兩筆不同 uid 的繳交：總表、作品牆、ZIP 與檢視檔案一律取最新送出的一筆', () => {
  const sub = (uid: string, fileId: string, at: number, late = false) => buildAssignmentSubmission(
    { uid, classId: 'A', studentId: 'T1', name: '測試甲' }, [{ fileId, contentType: 'image/jpeg', size: MB }], null, config, late ? 'late' : 'open', at);
  const older = sub('uid-old', 'old-file-001', t('2026-12-18T08:00')), newer = sub('uid-new', 'new-file-001', t('2026-12-21T08:00'), true);
  const person = { studentId: 'T1', classId: 'A', name: '測試甲', email: '', enabled: true };
  // 不受資料庫回傳順序、名冊仍記著舊 uid 影響。
  for (const rows of [[older, newer], [newer, older]]) for (const roster of [[person], [{ ...person, uid: 'uid-old' }]]) {
    const s = summarizeAssignments(rows, roster), [r] = s.rows;
    assert.deepEqual([s.rows.length, r.uid, r.status, r.submittedAt, r.files.map((f) => f.fileId)], [1, 'uid-new', 'late', newer.submittedAt, ['new-file-001']]);
    assert.deepEqual(assignmentWall(s.rows).map((x) => [x.uid, x.file.fileId]), [['uid-new', 'new-file-001']]);
    assert.deepEqual(assignmentZipEntries(s.rows).map((x) => [x.uid, x.fileId]), [['uid-new', 'new-file-001']]);
  }
  const same = sub('uid-now', 'now-file-001', older.submittedAt);
  for (const rows of [[older, same], [same, older]]) assert.equal(summarizeAssignments(rows, [{ ...person, uid: 'uid-now' }]).rows[0].uid, 'uid-now');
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
const row = (studentId: string, name: string, ids: string[], contentType: any = 'image/jpeg', size = 4): AssignmentRow => ({
  uid: 'u-' + ids[0], studentId, name, classId: 'A', status: 'submitted', submittedAt: t('2026-12-20T08:30'), fileCount: ids.length, submitCount: 1,
  files: ids.map((fileId) => ({ fileId, contentType, size })),
});
test('ZIP 檔名：學號_姓名_序號，清除不合法字元，同名不覆蓋；過大時分部分且不漏檔', () => {
  const names = assignmentZipEntries([
    row('T1', '測試甲', ['a1', 'a2']), row('T/2', '測:試*乙?\u202e\n', ['b1'], 'application/pdf'), row('', '', ['c1'], 'image/png'), row('', '', ['d1'], 'image/png'), row('..', '. 丁 .', ['e1']),
  ]).map((e) => e.name);
  assert.deepEqual(names, ['T1_測試甲_1.jpg', 'T1_測試甲_2.jpg', 'T_2_測_試_乙____1.pdf', '無學號_無姓名_1.png', '無學號_無姓名_1(2).png', '無學號_丁_1.jpg']);
  const entries = assignmentZipEntries([row('T1', '甲', ['a', 'b', 'c'], 'image/jpeg', 40), row('T2', '乙', ['d'], 'image/jpeg', 150)]);
  const parts = splitAssignmentZip(entries, 100);
  assert.deepEqual(parts.map((p) => p.length), [2, 1, 1]);
  assert.deepEqual(parts.flat(), entries);
  assert.deepEqual(splitAssignmentZip([]), []);
});
test('ZIP 打包：失敗重試一次，仍失敗或大小不符要列出並寫進清單；全部失敗不產生檔案；標準解壓可讀中文檔名', async () => {
  const entries = assignmentZipEntries([row('T1', '測試甲', ['good', 'flaky']), row('T2', '測試乙', ['gone', 'short'])]);
  const tries: Record<string, number> = {}, progress: number[] = [];
  const r = await buildAssignmentZip(entries, async (e) => {
    tries[e.fileId] = (tries[e.fileId] || 0) + 1;
    if (e.fileId === 'gone' || (e.fileId === 'flaky' && tries.flaky === 1)) throw Error('找不到這個已繳交的檔案');
    return new Uint8Array(e.fileId === 'short' ? [1] : [1, 2, 3, 255]);
  }, (n) => progress.push(n));
  assert.deepEqual([r.added, r.failures.map((f) => f.name), tries.flaky, tries.gone, progress.at(-1)], [2, ['T2_測試乙_1.jpg', 'T2_測試乙_2.jpg'], 2, 2, 4]);
  assert.match(r.failures[1].reason, /大小不符/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assignment-zip-'));
  try {
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, Buffer.from(await r.blob!.arrayBuffer()));
    const script = 'import json,sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps({i.filename:[list(z.read(i)) if i.filename.endswith("jpg") else z.read(i).decode("utf-8-sig"),list(i.date_time)] for i in z.infolist()}))';
    const out = JSON.parse(execFileSync('python3', ['-c', script, file], { encoding: 'utf8' }));
    assert.deepEqual(Object.keys(out).sort(), ['T1_測試甲_1.jpg', 'T1_測試甲_2.jpg', ZIP_FAILURE_LIST].sort());
    assert.deepEqual(out['T1_測試甲_1.jpg'], [[1, 2, 3, 255], [2026, 12, 20, 8, 30, 0]]);
    assert.match(out[ZIP_FAILURE_LIST][0], /T2_測試乙_1\.jpg：找不到[\s\S]*T2_測試乙_2\.jpg/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const none = await buildAssignmentZip(entries, async () => { throw Error('斷線'); });
  assert.deepEqual([none.blob, none.added, none.failures.length], [null, 0, 4]);
});
test('作品牆編號不照學號順序，標籤不含姓名與學號', () => {
  const wall = assignmentWall([row('T1', '測試甲', ['zz']), row('T2', '測試乙', ['mm', 'nn']), row('T3', '測試丙', ['aa']), row('T4', '測試丁', [])]);
  assert.deepEqual(wall.map((x) => [x.label, x.name]), [['作品 1', '測試丙'], ['作品 2-1', '測試乙'], ['作品 2-2', '測試乙'], ['作品 3', '測試甲']]);
});
