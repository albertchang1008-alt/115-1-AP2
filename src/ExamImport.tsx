import { useRef, useState } from 'react';
import Papa from 'papaparse';
import {
  IMPORT_LIMITS, decodeCsvBytes, examImportTemplate, importedText, parseExamRows, type ImportResult,
} from '../shared/examImport';
import { isTestClass } from '../shared/answerIntegrity';
import { readXlsxFirstSheetMatrix } from './pptImportFiles';
import type { ZuvioApi } from './zuvioApi';

const MAX_FILE = 5 * 1024 * 1024;
const LETTERS = 'ABCDEFGH';

/** 讀 CSV（UTF-8 或 Big5）或 Excel 檔，轉成逐題內容與檢查結果。 */
export async function readExamFile(file: File): Promise<ImportResult> {
  if (file.size > MAX_FILE) throw Error('檔案超過 5 MB，請確認選對檔案');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return parseExamRows(await readXlsxFirstSheetMatrix(bytes));
  if (/\.xlsx?$/i.test(file.name)) throw Error('無法讀取這個 Excel 檔，請另存成 CSV 再上傳');
  const { text, big5 } = decodeCsvBytes(bytes);
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: false });
  if (parsed.errors.some((e) => e.type === 'Quotes')) throw Error('CSV 的引號沒有成對，請用 Excel 開啟後重新存檔');
  return parseExamRows(parsed.data, { big5 });
}

export function ExamImport({ api, classes, notify, done, download, examId }: {
  api: ZuvioApi; classes: string[]; notify: (m: string) => void; done: (id: string) => void;
  download: (name: string, text: string) => void; examId: () => string;
}) {
  const [name, setName] = useState('');
  const [result, setResult] = useState<ImportResult>();
  const [title, setTitle] = useState('');
  const [score, setScore] = useState(1);
  const [classIds, setClassIds] = useState<string[]>([]);
  const [shuffleQuestions, setShuffleQuestions] = useState(true);
  const [shuffleOptions, setShuffleOptions] = useState(true);
  const [busy, setBusy] = useState(false);
  // 同一次建立重按（例如網路中斷）沿用同一個識別碼，後端才不會建出兩份；內容改了就換新的。
  const attempt = useRef<{ id: string; key: string }>();
  const autoTitle = useRef('');
  const questions = result?.questions || [];
  const ready = !!result && !result.errors.length && questions.length > 0;
  const mixed = classIds.some(isTestClass) && classIds.some((c) => !isTestClass(c));

  async function pick(file?: File) {
    if (!file) return;
    setBusy(true);
    setName(file.name);
    setResult(undefined);
    try {
      const next = await readExamFile(file);
      setResult(next);
      const suggested = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
      // 老師沒改過名稱，換檔案時名稱跟著換。
      if (!title || title === autoTitle.current) setTitle(suggested);
      autoTitle.current = suggested;
      const n = next.questions.length;
      setScore(n && 100 % n === 0 ? 100 / n : 1);
      setShuffleQuestions(!next.questions.some((q) => q.passage));
    } catch (e) {
      setResult({ questions: [], errors: [(e as Error).message], warnings: [] });
    } finally { setBusy(false); }
  }
  async function create() {
    const name = title.trim();
    if (!name || name.length > 60 || /^[=+\-@]/.test(name)) return notify('考卷名稱需 1–60 字，且不能以 = + - @ 開頭');
    if (!classIds.length) return notify('至少選一個班級');
    if (mixed) return notify('測試班與正式班須分開');
    const input = { title: name, score, classIds, questions, keepQuestionOrder: !shuffleQuestions, keepOptionOrder: !shuffleOptions };
    const key = JSON.stringify(input);
    if (attempt.current?.key !== key) attempt.current = { id: examId(), key };
    setBusy(true);
    try {
      const r = await api.createImportedExam({ examId: attempt.current.id, ...input });
      notify('已匯入考卷，接著建立場次就能開考');
      done(r.examId);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <>
      <section className="z-card">
        <h3>1. 下載範本，填好題目</h3>
        <p>每列一題。單選題填選項和正確答案代號；是非題把選項留空，正確答案填「對」或「錯」。</p>
        <p>幾題共用一段文章時，第一題的「前文」欄寫全文，後面幾題寫「同上」。目前不支援圖片題。</p>
        <button type="button" onClick={() => download('考卷匯入範本.csv', examImportTemplate())}>下載 CSV 範本</button>
      </section>
      <section className="z-card">
        <h3>2. 上傳檔案</h3>
        <label className="z-file">選擇 CSV 或 Excel（.xlsx）檔，最多 {IMPORT_LIMITS.questions} 題
          <input type="file" accept=".csv,.xlsx,text/csv" disabled={busy}
            onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {name && <p className="muted">檔案：{name}</p>}
        {result && result.errors.length > 0 && (
          <div className="z-err" role="alert">
            <b>有 {result.errors.length} 個地方要修正，改好後再上傳一次</b>
            <ul>{result.errors.slice(0, 30).map((m) => <li key={m}>{m}</li>)}</ul>
            {result.errors.length > 30 && <p>其餘 {result.errors.length - 30} 個請先修正前面的再檢查。</p>}
          </div>
        )}
        {ready && <p className="z-ok" role="status">讀到 {questions.length} 題，格式都正確。</p>}
        {ready && result!.warnings.length > 0 && (
          <div className="z-warn"><b>可以匯入，但請先確認</b><ul>{result!.warnings.map((m) => <li key={m}>{m}</li>)}</ul></div>
        )}
      </section>
      {ready && <>
        <section className="z-card">
          <h3>3. 考卷設定</h3>
          <div className="z-row">
            <label>考卷名稱<input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
            <label>每題配分（整數）<input type="number" min={1} max={100} step={1} value={score}
              onChange={(e) => setScore(Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))))} /></label>
            <span className="z-total">總分：{questions.length} 題 × {score} 分 ＝ <b>{questions.length * score}</b> 分</span>
          </div>
          <div className="z-row">
            <label className="z-check"><input type="checkbox" checked={shuffleQuestions} onChange={(e) => setShuffleQuestions(e.target.checked)} />每位學生題目順序不同</label>
            <label className="z-check"><input type="checkbox" checked={shuffleOptions} onChange={(e) => setShuffleOptions(e.target.checked)} />每位學生選項順序不同</label>
          </div>
          {shuffleQuestions && questions.some((q) => q.passage) && <p className="muted">有前文的題目打亂後，文章段落的先後也會跟著變。</p>}
          <div className="z-row"><span>使用班級：</span>{classes.map((c) => (
            <label key={c} className="z-check"><input type="checkbox" checked={classIds.includes(c)}
              onChange={(e) => setClassIds(e.target.checked ? [...classIds, c] : classIds.filter((x) => x !== c))} />{c}</label>
          ))}</div>
          {mixed && <p className="z-warn">測試班與正式班須分開。</p>}
          <button className="primary" type="button" disabled={busy || !classIds.length || mixed} onClick={() => void create()}>建立考卷</button>
          <span className="muted" style={{ marginLeft: 10 }}>{classIds.length ? '建立後還不會開放給學生。' : '請先選班級。'}</span>
        </section>
        <section className="z-card">
          <h3>4. 預覽（綠字是正確答案）</h3>
          <ol className="z-qs">{questions.map((q, i) => (
            <li key={i}>
              <p className="z-text">{importedText(q)}</p>
              <ol className="z-opts" type="A">{q.options.map((o, k) => <li key={k} className={k === q.answer ? 'z-ans' : ''}>{o}{k === q.answer && <span className="z-sr">（正確答案 {LETTERS[k]}）</span>}</li>)}</ol>
              {q.explanation && <p className="muted">解析：{q.explanation}</p>}
            </li>
          ))}</ol>
        </section>
      </>}
    </>
  );
}
