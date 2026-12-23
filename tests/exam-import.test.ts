import assert from 'node:assert/strict';
import { test } from 'node:test';
import Papa from 'papaparse';
import {
  TEMPLATE_HEADERS, decodeCsvBytes, examImportTemplate, importUnitId, importUnitTitle, isImportUnit, parseExamRows, toBankQuestions,
  validateImportQuestions,
} from '../shared/examImport';
import { optionOrderFor } from '../shared/zuvio';

const EXAM_ID = '22222222-2222-4222-8222-222222222222';
const rows = (...body: string[][]) => [TEMPLATE_HEADERS, ...body];
const parseCsv = (text: string) => parseExamRows(Papa.parse<string[]>(text.replace(/^\uFEFF/, '')).data);

test('範本：帶 BOM、範例列不會匯入，填在範例下面的題目會匯入', () => {
  const csv = examImportTemplate();
  assert.equal(csv[0], '\uFEFF');
  assert.deepEqual(parseCsv(csv), { questions: [], errors: ['檔案裡沒有題目'], warnings: [] });
  const r = parseCsv(csv + '1,,合成題,甲,乙,,,b,\r\n');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.questions, [{ passage: '', text: '合成題', options: ['甲', '乙'], answer: 1, explanation: '' }]);
});

test('單選、兩個選項、是非題與「同上」前文', () => {
  const r = parseExamRows(rows(
    ['1', '一段前文', '合成題一', '對', '錯', '', '', 'B', ''],
    ['2', '同上', '合成題二', '', '', '', '', '○', '解析二'],
    ['3', '', '合成題三', '甲', '乙', '丙', '丁', 'Ｄ', ''],
    ['4', '', '合成題四', '+30 mV', '-70 mV', '', '', '2', ''],
    ['', '', '', '', '', '', '', '', ''],
  ));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.questions.map((q) => q.answer), [1, 0, 3, 1]);
  assert.deepEqual(r.questions.map((q) => q.passage), ['一段前文', '一段前文', '', '']);
  assert.deepEqual(r.questions[1].options, ['對', '錯']);
  const bank = toBankQuestions(EXAM_ID, r.questions);
  assert.equal(bank[1].text, '【前文】一段前文\n\n合成題二');
  assert.equal(bank[2].text, '合成題三');
  assert.equal(bank[2].answer, 'd');
  assert.equal(new Set(bank.map((q) => q.id)).size, 4);
});

test('錯誤指出是第幾列、哪裡不對', () => {
  const cases: [string[], RegExp][] = [
    [['1', '', '', '甲', '乙', '', '', 'A', ''], /第 2 列：沒有題目/],
    [['1', '', '題', '甲', '乙', '', '', '', ''], /第 2 列：沒有正確答案/],
    [['1', '', '題', '甲', '乙', '', '', 'C', ''], /只有 2 個選項/],
    [['1', '', '題', '甲', '乙', '', '', 'AB', ''], /正確答案要填一個選項代號/],
    [['1', '', '題', '甲', '', '丙', '', 'A', ''], /選項B 是空的/],
    [['1', '', '題', '甲', '', '', '', 'A', ''], /至少要有兩個選項/],
    [['1', '', '題', '甲', '甲', '', '', 'A', ''], /兩個選項內容相同/],
    [['1', '', '題', '', '', '', '', 'A', ''], /視為是非題/],
    [['1', '同上', '題', '甲', '乙', '', '', 'A', ''], /上一題沒有前文/],
    [['1', '', '題\uFFFD', '甲', '乙', '', '', 'A', ''], /亂碼/],
  ];
  for (const [row, message] of cases) assert.match(parseExamRows(rows(row)).errors.join('\n'), message);
  assert.match(parseExamRows([['題目', '選項A'], ['題', '甲']]).errors[0], /找不到欄位：選項B、正確答案/);
  assert.match(parseExamRows(rows(...Array.from({ length: 101 }, (_, i) => [String(i), '', '題' + i, '甲', '乙', '', '', 'A', '']))).errors[0], /最多 100 題/);
});

test('Big5 檔案能讀，並提醒可能變成問號的特殊符號', () => {
  // 「題目」的 Big5 位元組；同一串不是合法 UTF-8。
  const big5 = decodeCsvBytes(Uint8Array.from([0xc3, 0x44, 0xa5, 0xd8]));
  assert.deepEqual(big5, { text: '題目', big5: true });
  assert.equal(decodeCsvBytes(new TextEncoder().encode('維生素B₁₂')).big5, false);
  const row = ['1', '', '維生素B??', '甲', '乙', '', '', 'A', ''];
  assert.equal(parseExamRows(rows(row), { big5: true }).warnings.length, 1);
  assert.equal(parseExamRows(rows(row)).warnings.length, 0);
});

test('後端驗證不信任前端內容', () => {
  const ok = { passage: '', text: '題', options: ['甲', '乙'], answer: 0, explanation: '' };
  assert.equal(validateImportQuestions([ok]).length, 1);
  for (const bad of [[], 'x', [{ ...ok, image: 'x' }], [{ ...ok, answer: 2 }], [{ ...ok, answer: 0.5 }], [{ ...ok, options: ['甲'] }], [{ ...ok, text: 1 }],
    [{ ...ok, text: ' ' }], Array(101).fill(ok), Array(100).fill({ ...ok, passage: '長'.repeat(2000), explanation: '長'.repeat(2000) })])
    assert.throws(() => validateImportQuestions(bad));
});

test('匯入題代碼與是非題順序', () => {
  assert.ok(isImportUnit(importUnitId(EXAM_ID)));
  assert.ok(!isImportUnit('csv-考試'));
  assert.equal(importUnitTitle(importUnitId(EXAM_ID)), '匯入題目');
  assert.equal(importUnitTitle('resp'), 'resp');
  const tf = { id: 'x', text: '題', options: [{ id: 'a', text: '對' }, { id: 'b', text: '錯' }], answer: 'a' };
  for (let i = 0; i < 20; i++) assert.deepEqual(optionOrderFor(tf, true, Math.random), ['a', 'b']);
});
