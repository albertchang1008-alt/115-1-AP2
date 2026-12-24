import assert from 'node:assert/strict';
import { test } from 'node:test';
import Papa from 'papaparse';
import {
  TEMPLATE_HEADERS, decodeCsvBytes, examImportTemplate, importUnitId, importUnitTitle, isImportUnit, parseExamRows, toBankQuestions,
  SCENE_IMAGE_LIMITS, validateImportQuestions, validateSceneImages,
} from '../shared/examImport';
import { joinScene, sceneGroups, sceneLabel, splitScene } from '../shared/scene';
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

test('單選、兩個選項、是非題與「同上」情境', () => {
  const r = parseExamRows(rows(
    ['1', '一段情境', '合成題一', '對', '錯', '', '', 'B', ''],
    ['2', '同上', '合成題二', '', '', '', '', '○', '解析二'],
    ['3', '', '合成題三', '甲', '乙', '丙', '丁', 'Ｄ', ''],
    ['4', '', '合成題四', '+30 mV', '-70 mV', '', '', '2', ''],
    ['', '', '', '', '', '', '', '', ''],
  ));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.questions.map((q) => q.answer), [1, 0, 3, 1]);
  assert.deepEqual(r.questions.map((q) => q.passage), ['一段情境', '一段情境', '', '']);
  assert.deepEqual(r.questions.map((q) => q.scene), [0, 0, undefined, undefined]);
  assert.deepEqual(r.questions[1].options, ['對', '錯']);
  const bank = toBankQuestions(EXAM_ID, r.questions);
  assert.equal(bank[1].text, '【情境】一段情境\n\n合成題二');
  assert.deepEqual(bank[1].scene, { group: 0 });
  assert.equal(bank[2].text, '合成題三');
  assert.ok(!('scene' in bank[2]));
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
    [['1', '同上', '題', '甲', '乙', '', '', 'A', ''], /上一題沒有情境/],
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

test('舊檔的「前文」欄位照樣能讀；沒填「同上」的是非題會提醒', () => {
  const old = [TEMPLATE_HEADERS.map((h) => (h === '情境' ? '前文' : h)), ['1', '舊情境', '題一', '', '', '', '', '對', '']];
  assert.equal(parseExamRows(old).questions[0].passage, '舊情境');
  const tf = (no: string, scene: string) => [no, scene, '題' + no, '', '', '', '', '對', ''];
  const single = ['9', '', '單選', '甲', '乙', '', '', 'A', ''];
  const warn = (...body: string[][]) => parseExamRows(rows(...body)).warnings;
  assert.deepEqual(warn(tf('1', '情境'), tf('2', ''), tf('3', ''), tf('4', ''), single), ['第 2–4 題沒有情境；若要和前一題共用，請在情境欄填「同上」']);
  assert.match(warn(tf('1', '情境'), tf('2', '同上'), tf('3', ''))[0], /^第 3 題沒有情境/);
  assert.deepEqual(warn(tf('1', '情境'), tf('2', '同上'), single, tf('4', '')), [], '單選題隔開後的是非題不提醒');
  assert.deepEqual(warn(tf('1', ''), tf('2', '')), []);
});

test('情境分組：重寫文字就是新的一組，「同上」才共用；標題列出共用題號', () => {
  const tf = (no: string, scene: string) => [no, scene, '題' + no, '', '', '', '', '對', ''];
  const r = parseExamRows(rows(tf('1', '請看下圖'), tf('2', '同上'), tf('3', '請看下圖'), ['4', '', '單選', '甲', '乙', '', '', 'A', '']));
  assert.deepEqual(r.questions.map((q) => q.scene), [0, 0, 1, undefined]);
  const bank = toBankQuestions(EXAM_ID, r.questions, new Map([[1, { id: 'x', width: 2, height: 1 }]]));
  assert.deepEqual(sceneGroups(bank).map((g) => [g.from, g.items.length, g.passage, g.scene?.image?.id]), [[1, 2, '請看下圖', undefined], [3, 1, '請看下圖', 'x'], [4, 1, '', undefined]]);
  assert.equal(sceneLabel(bank, 0), '情境（第 1–2 題共用）');
  assert.equal(sceneLabel(bank, 2), '情境');
  const mixed = [bank[0], bank[2], bank[1]];
  assert.equal(sceneLabel(mixed, 2), '情境（第 1、3 題共用）', '題目打亂後不寫成連續範圍');
  // 1.19.1 匯入的考卷沒有 scene 欄位，靠文字判斷
  const legacy = ['甲', '甲', '乙'].map((p, i) => ({ text: `【前文】${p}\n\n題${i}` }));
  assert.deepEqual(sceneGroups(legacy).map((g) => g.items.length), [2, 1]);
  assert.equal(sceneLabel(legacy, 1), '情境（第 1–2 題共用）');
  assert.deepEqual(splitScene('沒有情境\n\n第二段'), { passage: '', stem: '沒有情境\n\n第二段' });
  assert.deepEqual(splitScene(joinScene('第一段\n\n第二段', '題目\n\n續')), { passage: '第一段\n第二段', stem: '題目\n\n續' });
});

test('情境圖片：只收 JPEG、要對得上情境、有大小與張數上限', () => {
  const qs = validateImportQuestions([0, 1].map((scene) => ({ passage: '景' + scene, scene, text: '題', options: ['對', '錯'], answer: 0, explanation: '' })));
  const ok = { scene: 0, data: '/9j/' + 'AAAA', width: 10, height: 10 };
  assert.deepEqual(validateSceneImages(undefined, qs), []);
  assert.deepEqual(validateSceneImages([ok, { ...ok, scene: 1 }], qs), [ok, { ...ok, scene: 1 }]);
  const big = '/9j/' + 'A'.repeat(Math.ceil(SCENE_IMAGE_LIMITS.bytes / 3) * 4);
  for (const bad of ['x', [null], [{ ...ok, scene: 2 }], [ok, ok], [{ ...ok, data: 'iVBORw0KGgo=' }], [{ ...ok, data: '/9j/<svg>' }], [{ ...ok, data: big }],
    [{ ...ok, width: 0 }], [{ ...ok, width: 5000 }], [{ ...ok, url: 'https://x' }], Array(21).fill(ok)]) assert.throws(() => validateSceneImages(bad, qs));
  const base = { passage: '景', scene: 0, text: '題', options: ['對', '錯'], answer: 0, explanation: '' };
  for (const bad of [[{ ...base, scene: 5 }], [{ ...base, scene: -1 }], [{ ...base, passage: '' }], [base, { ...base, passage: '別的' }]]) assert.throws(() => validateImportQuestions(bad));
});
