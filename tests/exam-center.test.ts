import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySittingResults, removeSitting, absentAllDay, buildExportSheets, cellView, exportFileName, markPending, mergeInbox, openInboxItems, textCell,
  INBOX_KEEP_MS, type ExportPayload,
} from '../shared/examCenter';
import { readWindowClaim, windowIsStale, newWindowId } from '../shared/singleWindow';
import { parseTeacherQuizHash, teacherQuizHash } from '../shared/platformQuiz';
import { featureNames, normalizeCourseFeatures } from '../shared/features';
import { exportSheetsWorkbook, zipFiles } from '../src/xlsxWorkbook';

const meta = { examId: 'e', title: '呼吸', label: '第1次', date: '2026-12-01', startsAt: 1, max: 10, mode: 'platform' as const };

test('成績摘要：結算覆蓋該場、補考中與已補考、全卷空白', () => {
  let s = applySittingResults(undefined, '甲', 'S1', meta, [{ studentId: 'A', score: 10 }, { studentId: 'B', score: 0, blankStart: true }], 5);
  assert.equal(cellView(s, 'A', 'S1').kind, 'done');
  assert.deepEqual(cellView(s, 'B', 'S1'), { kind: 'done', score: 0, blank: true });
  assert.equal(cellView(s, 'C', 'S1').kind, 'absent');
  s = markPending(s, '甲', 'S1', ['C'], 1, 6);
  assert.deepEqual(cellView(s, 'C', 'S1'), { kind: 'pending', round: 1 });
  s = applySittingResults(s, '甲', 'S1', meta, [
    { studentId: 'A', score: 10 }, { studentId: 'B', score: 0, blankStart: true },
    { studentId: 'C', score: 5, makeup: 1, startedAt: 100, submittedAt: 200 },
  ], 7);
  assert.deepEqual(cellView(s, 'C', 'S1'), { kind: 'makeup', score: 5, round: 1, submittedAt: 200, startedAt: 100, blank: false });
  assert.equal(s.pending.C, undefined, '有成績就清掉補考中');
});

test('收件匣：保留 30 天、只顯示開放時段內', () => {
  const now = 10 * INBOX_KEEP_MS;
  const item = { examId: 'e', title: 't', label: 'l', round: 1, deadline: now + 1000, baseSeconds: 300, at: now };
  const old = { items: { OLD: { ...item, at: now - INBOX_KEEP_MS - 1 }, PAST: { ...item, deadline: now - 1 } } };
  const inbox = mergeInbox(old, 'NEW', item, now);
  assert.deepEqual(Object.keys(inbox.items).sort(), ['NEW', 'PAST']);
  assert.deepEqual(openInboxItems(inbox, now).map((x) => x.sittingId), ['NEW']);
});

test('匯出：公式注入、學號文字、缺考與補考欄、檔名含個資', () => {
  assert.equal(textCell('=1+1'), "'=1+1");
  assert.equal(textCell('0012'), '0012');
  const payload: ExportPayload = {
    courseId: 'C', classId: '甲', className: '甲班',
    students: [{ studentId: '0012', name: '王' }, { studentId: '0013', name: '李' }],
    sittings: [{ id: 'S1', examId: 'e', title: '呼吸', label: '1', date: '2026-12-01', mode: 'platform', max: 10, items: [{ questionId: 'q1', answer: 'a', unit: '呼吸' }] }],
    results: [{ sittingId: 'S1', studentId: '0012', score: 10, correct: 1, answers: { q1: 'a' }, makeup: 1, startedAt: 1, submittedAt: 2 }],
  };
  const [summary, detail, answers] = buildExportSheets(payload, ['summary', 'detail', 'answers'], Date.UTC(2026, 11, 18));
  assert.equal(summary.rows[1][3], '0012');
  assert.equal(summary.rows[2][5], '缺考');
  assert.equal(detail.rows[1][13], '是');
  assert.equal(answers.rows[1][10], '對');
  assert.equal(summary.rows[0][0], '格式版本');
  assert.match(exportFileName('C', '甲班', true, Date.UTC(2026, 11, 18)), /^C_甲班_試務匯出_20261218_含個資\.xlsx$/);
});

test('多工作表 Excel 與 zip 為有效的 ZIP 結構', () => {
  const book = exportSheetsWorkbook([{ name: '成績總表', rows: [['a', 1]] }, { name: '成績明細', rows: [['b']] }]);
  assert.equal(new DataView(book.buffer).getUint32(0, true), 0x04034b50);
  const text = new TextDecoder().decode(book);
  assert.ok(text.includes('xl/worksheets/sheet2.xml'));
  assert.ok(text.includes('name="成績明細"'));
  const z = zipFiles({ '甲班.xlsx': book });
  const dv = new DataView(z.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint16(6, true) & 0x0800, 0x0800, 'UTF-8 檔名必須設 Bit 11 旗標');
});

test('帳號單一視窗：格式驗證與新舊判斷', () => {
  assert.equal(readWindowClaim({ id: 'short', since: 1 }), undefined);
  assert.deepEqual(readWindowClaim({ id: 'abcdefgh', since: 5 }), { id: 'abcdefgh', since: 5 });
  const a = { id: 'aaaaaaaa', since: 1 }, b = { id: 'bbbbbbbb', since: 2 };
  assert.equal(windowIsStale(b, a), true);
  assert.equal(windowIsStale(a, b), false);
  assert.equal(windowIsStale(b, undefined), false, '沒帶視窗（功能關閉）一律放行');
  assert.match(newWindowId(), /^[A-Za-z0-9]{20}$/);
  assert.ok(featureNames.includes('singleWindow'));
  assert.equal(normalizeCourseFeatures({}).singleWindow, false);
});

test('試務中心分頁路由', () => {
  assert.equal(parseTeacherQuizHash(teacherQuizHash({ subTab: 'summary' }))?.subTab, 'summary');
  assert.equal(parseTeacherQuizHash(teacherQuizHash({ subTab: 'export' }))?.subTab, 'export');
});

test('摘要：刪除成績時整場移除（含補考中）', () => {
  let s = applySittingResults(undefined, '甲', 'S1', meta, [{ studentId: 'A', score: 10 }], 1);
  s = markPending(s, '甲', 'S1', ['B'], 1, 2);
  s = removeSitting(s, '甲', 'S1', 3);
  assert.deepEqual(s.sittings, {});
  assert.equal(cellView(s, 'A', 'S1').kind, 'absent');
  assert.deepEqual(s.pending, {});
});

test('當天缺席：每一節點名都缺席才算', () => {
  const p1 = [{ studentId: 'A', status: 'absent' }, { studentId: 'B', status: 'absent' }, { studentId: 'C', status: 'present' }];
  const p2 = [{ studentId: 'A', status: 'absent' }, { studentId: 'B', status: 'present' }, { studentId: 'C', status: 'present' }];
  assert.deepEqual(absentAllDay([p1, p2]), ['A']);
  assert.deepEqual(absentAllDay([]), []);
});
