import { useCallback, useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import {
  IMPORT_LIMITS, SCENE_IMAGE_LIMITS, base64Bytes, decodeCsvBytes, examImportTemplate, parseExamRows, toBankQuestions, type ImportResult, type SceneUpload,
} from '../shared/examImport';
import { isTestClass } from '../shared/answerIntegrity';
import { readXlsxFirstSheetMatrix } from './pptImportFiles';
import { ExamPaperPreview } from './ExamPaperPreview';
import { readSceneImageFile } from './sceneImageFile';
import type { Scene, SceneImage } from '../shared/scene';
import type { ZuvioApi } from './zuvioApi';

const MAX_FILE = 5 * 1024 * 1024;
type PickedImage = Omit<SceneUpload, 'scene'>;

/**
 * 改好檔案重新上傳時，把圖片接回原本的情境，不必重加。
 * 只接對得準的：情境文字在新舊檔都只出現一次，或（例如好幾組都寫「請看下圖」時）連同組題目都一字不差。
 * 對不準就不接，由老師重加，避免圖片配到別組題目。
 */
export function carryImages(before: ImportResult['questions'], images: Map<number, PickedImage>, after: ImportResult['questions']) {
  const groups = (qs: ImportResult['questions']) => {
    const byScene = new Map<number, { passage: string; full: string }>();
    for (const q of qs) {
      if (q.scene === undefined) continue;
      byScene.set(q.scene, { passage: q.passage, full: (byScene.get(q.scene)?.full ?? q.passage) + '\n\n' + q.text });
    }
    return [...byScene].map(([scene, g]) => ({ scene, ...g }));
  };
  const old = groups(before), next = groups(after);
  const out = new Map<number, PickedImage>();
  for (const g of next) {
    const match = (['passage', 'full'] as const).map((k) => [old.filter((o) => o[k] === g[k]), next.filter((n) => n[k] === g[k])])
      .find(([a, b]) => a.length === 1 && b.length === 1)?.[0][0];
    const image = match && images.get(match.scene);
    if (image) out.set(g.scene, image);
  }
  return out;
}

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
  const [images, setImages] = useState(new Map<number, PickedImage>());
  // 檔案有錯時會清空題目，留著上一份能用的，改好重傳才能接回圖片。
  const kept = useRef<ImportResult['questions']>([]);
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
  const preview = useMemo(() => toBankQuestions('preview', questions, new Map([...images].map(([scene, m]) =>
    [scene, { id: `${scene}-${m.data.length}-${m.data.slice(-24)}`, width: m.width, height: m.height }]))), [result, images]);
  const loadImage = useCallback(async (image: SceneImage) =>
    'data:image/jpeg;base64,' + images.get(Number(image.id.split('-')[0]))!.data, [images]);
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
      if (!next.errors.length) {
        setImages(carryImages(kept.current, images, next.questions));
        kept.current = next.questions;
      }
      const suggested = file.name.replace(/\.[^.]+$/, '').slice(0, 60);
      // 老師沒改過名稱，換檔案時名稱跟著換。
      if (!title || title === autoTitle.current) setTitle(suggested);
      autoTitle.current = suggested;
      const n = next.questions.length;
      setScore(n && 100 % n === 0 ? 100 / n : 1);
    } catch (e) {
      setResult({ questions: [], errors: [(e as Error).message], warnings: [] });
    } finally { setBusy(false); }
  }
  async function pickImage(scene: number, file?: File) {
    if (!file) return;
    setBusy(true);
    try {
      const image = await readSceneImageFile(file);
      const next = new Map(images).set(scene, image);
      const total = [...next.values()].reduce((sum, m) => sum + base64Bytes(m.data), 0);
      if (next.size > SCENE_IMAGE_LIMITS.count) throw Error(`一份考卷最多 ${SCENE_IMAGE_LIMITS.count} 張圖片`);
      if (total > SCENE_IMAGE_LIMITS.totalBytes) throw Error('圖片總容量太大，請先移除一張，或改用較小的圖片');
      setImages(next);
    } catch (e) { notify((e as Error).message); } finally { setBusy(false); }
  }
  const sceneTools = ({ group }: Scene, passage: string) => {
    const has = images.has(group);
    return <div className="z-scene-tools">
      <label className="z-pick">{has ? '更換圖片' : '加入圖片'}
        <input type="file" accept="image/*" disabled={busy} onChange={(e) => { void pickImage(group, e.target.files?.[0]); e.target.value = ''; }} /></label>
      {has && <button type="button" disabled={busy} onClick={() => setImages((old) => { const next = new Map(old); next.delete(group); return next; })}>移除圖片</button>}
      {!has && /[上下附如本]圖|圖[中一二三四五六七八九十\dA-Za-z]/.test(passage) && <span className="z-warn">情境提到圖，但還沒有加入圖片。</span>}
    </div>;
  };
  async function create() {
    const name = title.trim();
    if (!name || name.length > 60 || /^[=+\-@]/.test(name)) return notify('考卷名稱需 1–60 字，且不能以 = + - @ 開頭');
    if (!classIds.length) return notify('至少選一個班級');
    if (mixed) return notify('測試班與正式班須分開');
    const input = { title: name, score, classIds, questions, ...(images.size ? { images: [...images].map(([scene, m]) => ({ scene, ...m })) } : {}), keepQuestionOrder: !shuffleQuestions, keepOptionOrder: !shuffleOptions };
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
        <p>幾題共用一段情境時，第一題的「情境」欄寫全文，後面幾題寫「同上」；留空代表這題沒有情境。</p>
        <p>情境要放圖片時，檔案裡先寫文字（只有圖就寫「請看下圖」），上傳後在預覽的情境框按「加入圖片」。</p>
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
          {shuffleQuestions && questions.some((q) => q.passage) && <p className="muted">情境題組固定在原卷的位置，只打亂沒有情境的題目。</p>}
          <div className="z-row"><span>使用班級：</span>{classes.map((c) => (
            <label key={c} className="z-check"><input type="checkbox" checked={classIds.includes(c)}
              onChange={(e) => setClassIds(e.target.checked ? [...classIds, c] : classIds.filter((x) => x !== c))} />{c}</label>
          ))}</div>
          {mixed && <p className="z-warn">測試班與正式班須分開。</p>}
          <button className="primary" type="button" disabled={busy || !classIds.length || mixed} onClick={() => void create()}>建立考卷</button>
          <span className="muted" style={{ marginLeft: 10 }}>{classIds.length ? '建立後還不會開放給學生。' : '請先選班級。'}</span>
        </section>
        <section className="z-card">
          <h3>4. 預覽</h3>
          <ExamPaperPreview title={title.trim() || '未命名考卷'} questions={preview} load={loadImage} shuffled={shuffleQuestions} sceneTools={sceneTools} />
        </section>
      </>}
    </>
  );
}
