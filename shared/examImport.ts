import { joinScene, type Scene, type SceneImage } from './scene';

/**
 * 匯入題目直接成卷：範本欄位、逐列檢查、轉成考卷題目。
 * 純函式：前端（上傳預覽）、後端（建立考卷再驗一次）、測試共用；不碰 Firestore、不碰 DOM。
 */
export interface ImportQuestion {
  /** 共用情境；沒有則為空字串。 */
  passage: string;
  /** 情境組別，從 0 起算；同組共用一張圖。沒有情境的題目沒有這個欄位。 */
  scene?: number;
  text: string;
  options: string[];
  /** 正解在 options 的位置，從 0 起算。 */
  answer: number;
  explanation: string;
}
export interface ImportResult { questions: ImportQuestion[]; errors: string[]; warnings: string[] }
export interface ImportedBankQuestion {
  id: string; text: string; options: { id: string; text: string }[]; answer: string;
  explanation: string; questionType: 'single'; order: number; scene?: Scene;
}
/** 情境圖片：瀏覽器壓成 JPEG 後，以 base64 隨考卷一起送出。 */
export interface SceneUpload { scene: number; data: string; width: number; height: number }

export const IMPORT_LIMITS = { questions: 100, options: 8, passage: 2000, text: 2000, option: 500, explanation: 2000, bytes: 600_000 };
/** 單張上限讓 base64 後仍低於 Firestore 單一文件 1 MB；總量加上題目低於 4 MB，整份考卷才能在同一筆交易寫入（模擬器單次上限）。 */
export const SCENE_IMAGE_LIMITS = { count: 20, side: 1600, bytes: 300_000, totalBytes: 2_400_000 };
export const IMPORT_UNIT_TITLE = '匯入題目';
const UNIT_PREFIX = 'csv-';
/** 匯入題存在只屬於這份考卷的題庫；代碼不在課程單元內，因此不會進入課前練習或抽題。 */
export const importUnitId = (examId: string) => UNIT_PREFIX + examId;
export const isImportUnit = (unitId: string) => /^csv-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(unitId);
export const importUnitTitle = (unitId: string) => (isImportUnit(unitId) ? IMPORT_UNIT_TITLE : unitId);

const LETTERS = 'ABCDEFGH';
const SAME = /^同上$/;
const EXAMPLE = /^[（(]?範例/;
const TRUE_WORDS = /^(對|是|正確|○|O|T|TRUE)$/i;
const FALSE_WORDS = /^(錯|否|錯誤|×|✕|X|F|FALSE)$/i;

export const TEMPLATE_HEADERS = ['題號', '情境', '題目', '選項A', '選項B', '選項C', '選項D', '正確答案', '解析'];
const TEMPLATE_ROWS = [
  ['範例1', '', '（單選題）選項最多可到 H，正確答案填選項代號。題號寫「範例」的列不會匯入', '第一個選項', '第二個選項', '第三個選項', '第四個選項', 'B', '交卷公布後學生會看到解析，可留空'],
  ['範例2', '', '（是非題）選項欄全部留空，正確答案填「對」或「錯」', '', '', '', '', '對', ''],
  ['範例3', '共用的一段情境寫在這一欄，會顯示在題目上方。圖片等上傳檔案後，在預覽裡加入', '（情境題組）第一題寫出整段情境', '', '', '', '', '錯', ''],
  ['範例4', '同上', '（情境題組）後面幾題的情境欄都填「同上」，就會共用上一題的情境和圖片。留空代表這題沒有情境', '', '', '', '', '對', ''],
];
const csvCell = (v: string) => (/[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v);
/** 開頭帶 BOM，Excel 直接開啟才不會變亂碼。 */
export const examImportTemplate = () =>
  '\uFEFF' + [TEMPLATE_HEADERS, ...TEMPLATE_ROWS].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** 台灣版 Excel 另存 CSV 常是 Big5；先試 UTF-8，不合法才改用 Big5。 */
export function decodeCsvBytes(bytes: Uint8Array): { text: string; big5: boolean } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes), big5: false };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), big5: false };
  } catch {
    return { text: new TextDecoder('big5').decode(bytes), big5: true };
  }
}

const clean = (v: unknown) => String(v ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').trim();
const key = (v: unknown) => clean(v).normalize('NFKC').replace(/\s/g, '').toUpperCase();

export function parseExamRows(rows: unknown[][], opts: { big5?: boolean } = {}): ImportResult {
  const errors: string[] = [], warnings: string[] = [], questions: ImportQuestion[] = [];
  const headers = (rows[0] || []).map(key);
  const at = (...names: string[]) => headers.findIndex((h) => names.includes(h));
  const col = {
    no: at('題號'), passage: at('情境', '前文', '文章'), text: at('題目', '題幹'),
    answer: at('正確答案', '答案', '正解'), explanation: at('解析', '詳解'),
    options: [...LETTERS].map((l) => at('選項' + l)),
  };
  const missing = [col.text < 0 && '題目', col.options[0] < 0 && '選項A', col.options[1] < 0 && '選項B', col.answer < 0 && '正確答案'].filter(Boolean);
  if (missing.length) return { questions, errors: [`第 1 列找不到欄位：${missing.join('、')}。請使用下載的範本，不要更改欄位名稱`], warnings };
  const seen = new Map<string, number>();
  let last = '', group = -1;
  let blank: number[] = [], wasScene = false;
  const flushBlank = () => {
    if (blank.length) warnings.push(`第 ${blank.length > 1 ? `${blank[0]}–${blank[blank.length - 1]}` : blank[0]} 題沒有情境；若要和前一題共用，請在情境欄填「同上」`);
    blank = [];
  };
  rows.slice(1).forEach((row, i) => {
    const line = i + 2;
    const get = (c: number) => (c < 0 ? '' : clean(row[c]));
    if (EXAMPLE.test(get(col.no))) return;
    const text = get(col.text), rawAnswer = key(get(col.answer));
    const cells = col.options.map(get);
    if (!text && !rawAnswer && !cells.some(Boolean) && !get(col.passage) && !get(col.explanation)) return;
    const bad = (m: string) => errors.push(`第 ${line} 列：${m}`);
    let passage = get(col.passage);
    if (SAME.test(passage)) {
      if (last) passage = last;
      else { bad('情境填了「同上」，但上一題沒有情境'); passage = ''; }
    } else if (passage) group++;
    last = passage;
    if (!text) return void bad('沒有題目');
    let options = cells.slice();
    while (options.length && !options[options.length - 1]) options.pop();
    let answer = -1;
    if (!options.length) {
      options = ['對', '錯'];
      answer = TRUE_WORDS.test(rawAnswer) ? 0 : FALSE_WORDS.test(rawAnswer) ? 1 : -1;
      if (answer < 0) return void bad(rawAnswer ? `選項留空時視為是非題，正確答案要填「對」或「錯」，現在是「${get(col.answer)}」` : '沒有正確答案');
    } else {
      const gap = options.findIndex((o) => !o);
      if (gap >= 0) return void bad(`選項${LETTERS[gap]} 是空的，但後面還有選項`);
      if (options.length < 2) return void bad('至少要有兩個選項');
      const letter = rawAnswer.replace(/^[(]([A-H1-8])[)]$/, '$1');
      answer = /^[A-H]$/.test(letter) ? LETTERS.indexOf(letter) : /^[1-8]$/.test(letter) ? Number(letter) - 1 : -1;
      if (!rawAnswer) return void bad('沒有正確答案');
      if (answer < 0) return void bad(`正確答案要填一個選項代號（A 到 ${LETTERS[options.length - 1]}），現在是「${get(col.answer)}」`);
      if (answer >= options.length) return void bad(`正確答案是 ${LETTERS[answer]}，但這題只有 ${options.length} 個選項`);
    }
    const q: ImportQuestion = { passage, ...(passage ? { scene: group } : {}), text, options, answer, explanation: get(col.explanation) };
    const problem = questionProblem(q);
    if (problem) return void bad(problem);
    const same = JSON.stringify([passage, text, [...options].sort()]);
    if (seen.has(same)) warnings.push(`第 ${line} 列和第 ${seen.get(same)} 列的題目完全相同`);
    else seen.set(same, line);
    if (options.some((o) => /^\d{1,2}月\d{1,2}日$/.test(o))) warnings.push(`第 ${line} 列有選項是日期，可能是 Excel 把「1-2」這類文字自動改掉了`);
    const all = [passage, text, ...options, q.explanation];
    if (all.some((t) => t.includes('\uFFFD'))) bad('有無法辨識的亂碼字元');
    else if (opts.big5 && all.some((t) => /\?/.test(t))) warnings.push(`第 ${line} 列有半形問號，請確認不是下標或特殊符號（例如 B₁₂、HCO₃⁻）存檔時變成的`);
    questions.push(q);
    // 是非題緊接在情境題後面卻留空，多半是忘了填「同上」。
    if (!passage && options.length === 2 && options[0] === '對' && options[1] === '錯' && (wasScene || blank.length)) blank.push(questions.length);
    else flushBlank();
    wasScene = !!passage;
  });
  flushBlank();
  if (!questions.length && !errors.length) errors.push('檔案裡沒有題目');
  if (questions.length > IMPORT_LIMITS.questions) errors.push(`一份考卷最多 ${IMPORT_LIMITS.questions} 題，現在有 ${questions.length} 題`);
  if (byteLength(questions) > IMPORT_LIMITS.bytes) errors.push('檔案內容太長，請減少題數或縮短情境');
  return { questions, errors, warnings };
}

/** 情境會跟著每一題重複存放，所以用合併後的文字計算大小。 */
const byteLength = (qs: ImportQuestion[]) => new TextEncoder().encode(JSON.stringify(qs)).length;

function questionProblem(q: ImportQuestion) {
  if (!q.text.trim()) return '沒有題目';
  if (q.text.length > IMPORT_LIMITS.text) return `題目超過 ${IMPORT_LIMITS.text} 字`;
  if (q.passage.length > IMPORT_LIMITS.passage) return `情境超過 ${IMPORT_LIMITS.passage} 字`;
  if (q.explanation.length > IMPORT_LIMITS.explanation) return `解析超過 ${IMPORT_LIMITS.explanation} 字`;
  if (q.options.length < 2 || q.options.length > IMPORT_LIMITS.options) return `選項需為 2 到 ${IMPORT_LIMITS.options} 個`;
  if (q.options.some((o) => !o.trim())) return '有空白的選項';
  if (q.options.some((o) => o.length > IMPORT_LIMITS.option)) return `選項超過 ${IMPORT_LIMITS.option} 字`;
  if (new Set(q.options.map((o) => o.trim())).size !== q.options.length) return '有兩個選項內容相同';
  if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length) return '正確答案不在選項內';
  return '';
}

/** 後端用：不信任前端，重新驗證整包內容；有錯丟出可直接給教師看的訊息。 */
export function validateImportQuestions(raw: unknown): ImportQuestion[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > IMPORT_LIMITS.questions) throw Error(`題數需為 1–${IMPORT_LIMITS.questions}`);
  const passages = new Map<number, string>();
  const out = raw.map((r: any, i) => {
    const okShape = r && typeof r === 'object' && !Array.isArray(r)
      && Object.keys(r).every((k) => ['passage', 'scene', 'text', 'options', 'answer', 'explanation'].includes(k))
      && [r.passage, r.text, r.explanation].every((v) => typeof v === 'string')
      && Array.isArray(r.options) && r.options.every((o: unknown) => typeof o === 'string') && typeof r.answer === 'number'
      && (r.scene === undefined || (Number.isInteger(r.scene) && r.scene >= 0 && r.scene < raw.length && r.passage));
    if (!okShape) throw Error(`第 ${i + 1} 題格式錯誤`);
    if (r.scene !== undefined) {
      if ((passages.get(r.scene) ?? r.passage) !== r.passage) throw Error(`第 ${i + 1} 題：同一組情境的文字不一致`);
      passages.set(r.scene, r.passage);
    }
    const q: ImportQuestion = { passage: r.passage, ...(r.scene === undefined ? {} : { scene: r.scene }), text: r.text, options: [...r.options], answer: r.answer, explanation: r.explanation };
    const problem = questionProblem(q);
    if (problem) throw Error(`第 ${i + 1} 題：${problem}`);
    return q;
  });
  if (byteLength(out) > IMPORT_LIMITS.bytes) throw Error('考卷內容太長，請減少題數或縮短情境');
  return out;
}

/** base64 還原後的位元組數。 */
export const base64Bytes = (data: string) => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);

/** 後端用：只收 JPEG，且必須對應到這份考卷的某一組情境。 */
export function validateSceneImages(raw: unknown, questions: ImportQuestion[]): SceneUpload[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw Error('情境圖片格式錯誤');
  if (raw.length > SCENE_IMAGE_LIMITS.count) throw Error(`一份考卷最多 ${SCENE_IMAGE_LIMITS.count} 張圖片`);
  const scenes = new Set(questions.map((q) => q.scene).filter((n) => n !== undefined));
  const side = (v: unknown) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= SCENE_IMAGE_LIMITS.side;
  let total = 0;
  const out = raw.map((r: any) => {
    const okShape = r && typeof r === 'object' && !Array.isArray(r)
      && Object.keys(r).every((k) => ['scene', 'data', 'width', 'height'].includes(k))
      && typeof r.data === 'string' && side(r.width) && side(r.height);
    // 「/9j/」是 JPEG 檔頭 FF D8 FF 的 base64。
    if (!okShape || !r.data.startsWith('/9j/') || r.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(r.data)) throw Error('情境圖片格式錯誤');
    if (!scenes.delete(r.scene)) throw Error('情境圖片沒有對應的情境，或同一組情境有兩張圖片');
    const size = base64Bytes(r.data);
    if (size > SCENE_IMAGE_LIMITS.bytes) throw Error('情境圖片太大，請換一張較小的圖片');
    total += size;
    return { scene: r.scene, data: r.data, width: r.width, height: r.height } as SceneUpload;
  });
  if (total > SCENE_IMAGE_LIMITS.totalBytes) throw Error('情境圖片總容量太大，請減少圖片');
  return out;
}

export function toBankQuestions(examId: string, questions: ImportQuestion[], images = new Map<number, SceneImage>()): ImportedBankQuestion[] {
  return questions.map((q, i) => {
    const image = q.scene === undefined ? undefined : images.get(q.scene);
    return {
      id: `${UNIT_PREFIX}${examId}-${String(i + 1).padStart(3, '0')}`,
      text: joinScene(q.passage, q.text),
      options: q.options.map((text, k) => ({ id: LETTERS[k].toLowerCase(), text })),
      answer: LETTERS[q.answer].toLowerCase(),
      explanation: q.explanation,
      questionType: 'single' as const,
      order: i + 1,
      ...(q.scene === undefined ? {} : { scene: { group: q.scene, ...(image ? { image } : {}) } }),
    };
  });
}
