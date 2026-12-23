// 錯題處方籤（#85 第一段）學生端與教師端畫面。規格 docs/prescription/PRESCRIPTION_P1_SPEC_2026-12-20.md v3。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import FontSizePicker from './FontSizePicker';
import type { API } from './service';
import { splitScene } from '../shared/scene';
import { SceneBox } from './SceneBox';
import {
  RX_CAUSE_MAX, RX_CAUSE_MIN, RX_DEPTHS, RX_FORMS, RX_HANDOUT_MAX, RX_NOTE_MAX, RX_SINGLE_DISABLED_EXTRAS, RX_SINGLE_DISABLED_FORMS,
  RxBatchTooLarge, buildDrawPrompt, buildPrompt, contentSig, cpLength, cpSlice, fetchInBatches, parseHandout, rxHash, rxListHash, rxTeacherHash, validOptions,
  type RxDepth, type RxExtra, type RxForm, type RxOptions, type RxPlan, type RxType,
} from '../shared/prescription';

const errorText = (e: unknown) => (e as { message?: string })?.message || '連線失敗，請重試';
const courseHash = (courseId: string) => '#/course/' + encodeURIComponent(courseId);
const when = (ms: number) => (ms ? new Date(ms).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

type ViewItem = { questionId: string; unitId: string; pos: number; unitTitle: string; text: string; selected: string; answer: string; explanation: string; chain: string; memory: string };
export interface RxView {
  sittingId: string; title: string; label: string; openedAt: number; itemCount: number; wrongCount: number;
  status: 'opened' | 'copied' | 'submitted'; copiedAt: number; options: RxOptions | null; handout: string; cause: string; submissions: number[]; submitCount?: number;
  plan: { type: RxType; tooLong: boolean; units: { unitId: string; title: string; wrong: number }[];
    focus: { name: string; unitId: string; items: ViewItem[] }[]; list: { sameConcept: boolean; item: ViewItem }[];
    reference: { unitId: string; pos: number; text: string; answer: string; explanation: string }[] };
  studentId?: string; codeFlag?: boolean;
}
type ListRow = { sittingId: string; title: string; label: string; openedAt?: number; releasedAt?: number; wrongCount?: number; status?: RxView['status']; submittedAt?: number };
type Cursor = { at: number; id: string };
type ListResponse = { opened?: ListRow[]; candidates?: ListRow[]; next: { opened?: Cursor | null; candidates?: Cursor | null } };
type SubmitResponse = { duplicate: boolean; submissions: number[]; submitCount: number; handout: string; cause: string };

const EXTRA_LABEL: Record<RxExtra, string> = { selfCheck: '每題附自我檢核問答', verify: '最後附 1 題驗證題' };
const asPlan = (v: RxView) => v.plan as unknown as RxPlan;

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function storage() { try { return window.localStorage; } catch { return null; } }
function readDraft<T>(key: string): T | null { try { const s = storage()?.getItem(key); return s ? JSON.parse(s) as T : null; } catch { return null; } }
function writeDraft(key: string, value: unknown) { try { const store = storage(); if (!store) return false; store.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }
function dropDraft(key: string) { try { storage()?.removeItem(key); } catch { /* ignore */ } }
const requestId = () => (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64).padEnd(8, '0');

// ---------------- 列印 ----------------

function PrintRoot({ children }: { children: ReactNode }) {
  return createPortal(<div className="rx-print-root">{children}</div>, document.body);
}
function printNow() {
  document.body.classList.add('rx-printing');
  const done = () => { document.body.classList.remove('rx-printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => { window.print(); setTimeout(done, 1000); }, 50);
}

export function HandoutText({ text }: { text: string }) {
  return <div className="rx-handout">{parseHandout(text).map((b, i) => b.type === 'h'
    ? (b.level <= 1 ? <h3 key={i}>{b.text}</h3> : <h4 key={i}>{b.text}</h4>)
    : b.type === 'p' ? <p key={i}>{b.text}</p>
    : <div key={i} className="rx-table-wrap"><table><tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => j === 0 ? <th key={k}>{c}</th> : <td key={k}>{c}</td>)}</tr>)}</tbody></table></div>)}
  </div>;
}

/** 匯入卷的情境題：情境和題目分開顯示。 */
function RxQuestionText({ text }: { text: string }) {
  const { passage, stem } = splitScene(text);
  return <>{passage && <SceneBox label="情境" passage={passage} />}<p className="rx-q">{stem}</p></>;
}

function ListItems({ view }: { view: RxView }) {
  if (!view.plan.list.length) return null;
  return <section className="rx-list">
    <h3>其他錯題（{view.plan.list.length} 題）</h3>
    <ol>{view.plan.list.map(({ item, sameConcept }) => <li key={item.questionId}>
      {sameConcept && <span className="rx-tag">同觀念其他錯題</span>}
      <RxQuestionText text={item.text} />
      <p>你的答案：{item.selected || '未作答'}</p>
      <p>正確答案：{item.answer}</p>
      {item.explanation && <p>{item.explanation}</p>}
    </li>)}</ol>
  </section>;
}

export function RxSheet({ view, studentId }: { view: RxView; studentId?: string }) {
  return <article className="rx-sheet">
    <h2>錯題處方籤：{view.title}{view.label ? `（${view.label}）` : ''}</h2>
    <p>{studentId ? `學號 ${studentId}・` : ''}錯 {view.wrongCount}／{view.itemCount} 題{view.submissions.length ? `・繳交 ${view.submitCount ?? view.submissions.length} 次，最後 ${when(view.submissions.at(-1)!)}` : ''}</p>
    <p>聚焦：{view.plan.focus.map((g) => g.name + '（' + g.items.length + ' 題）').join('、')}</p>
    <h3>我搞懂的關鍵因果</h3>
    <p>{view.cause || '（未填）'}</p>
    <h3>講義</h3>
    {view.handout ? <HandoutText text={view.handout} /> : <p>（尚未繳交）</p>}
    <ListItems view={view} />
  </article>;
}

// ---------------- 小考結果頁與首頁入口 ----------------

/** 小考結果頁：已公布時的入口。 */
export function RxQuizSlot({ courseId, sittingId, correct, count }: { courseId: string; sittingId: string; correct: number; count: number }) {
  if (correct >= count) return <p className="rx-slot">全對，這場不用錯題處方籤。</p>;
  return <p className="rx-slot"><a className="button primary" href={rxHash(courseId, sittingId)}>開啟錯題處方籤（錯 {count - correct} 題）</a></p>;
}
export const RX_WAITING_TEXT = '老師結算後會公布對錯，這裡也會出現你的錯題處方籤。';

/** 首頁：最新一張未完成的處方（兩種來源各取第一頁比較時間）。 */
export function RxHomeCard({ api, courseId }: { api: API; courseId: string }) {
  const [data, setData] = useState<ListResponse>();
  useEffect(() => {
    let alive = true;
    api.call<ListResponse>('prescriptionList', { courseId, limit: 10 }).then((r) => { if (alive) setData(r); }).catch(() => { /* 首頁入口失敗不擋其他功能 */ });
    return () => { alive = false; };
  }, [api, courseId]);
  if (!data) return null;
  const opened = data.opened || [], candidates = data.candidates || [];
  const open = opened.find((o) => o.status !== 'submitted');
  // 場次可能在補考後重新結算，首頁要比較本人輪次的公布時間。
  const candidate = candidates.reduce<ListRow | undefined>((best, row) =>
    !best || (row.releasedAt ?? 0) > (best.releasedAt ?? 0) ? row : best, undefined);
  const next = !open || (candidate?.releasedAt ?? 0) > (open.openedAt ?? 0) ? candidate : open;
  // 候選按原始場次分頁，整頁都被篩掉時仍可能有下一頁。
  const hasMore = Boolean(data.next?.opened || data.next?.candidates);
  if (!next && !opened.length && !hasMore) return null;
  return <section className="pq-student rx-home" data-ui>
    <h2>錯題處方籤</h2>
    {next ? <p><a className="button primary" href={rxHash(courseId, next.sittingId)}>{next.title}（未完成）</a></p> : <p>{hasMore ? '請到清單查看較早的場次。' : '目前的處方籤都已完成。'}</p>}
    <p><a href={rxListHash(courseId)}>我的處方籤</a></p>
  </section>;
}

/** 我的處方籤：尚未開啟與已開立分兩段，各自依游標載入下一頁。 */
export function RxListPage({ api, courseId }: { api: API; courseId: string }) {
  const [rows, setRows] = useState<{ candidates: ListRow[]; opened: ListRow[] }>();
  const [next, setNext] = useState<ListResponse['next']>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.call<ListResponse>('prescriptionList', { courseId, limit: 20 }).then((r) => {
      setRows({ candidates: r.candidates || [], opened: r.opened || [] }); setNext(r.next);
    }).catch((e) => setError(errorText(e)));
  }, [api, courseId]);
  const more = (kind: 'opened' | 'candidates') => {
    const cursor = next[kind];
    if (!cursor || busy) return;
    setError('');
    setBusy(true);
    api.call<ListResponse>('prescriptionList', { courseId, kind, cursor, limit: 20 }).then((r) => {
      setRows((old) => {
        const seen = new Set((old?.[kind] || []).map((x) => x.sittingId));
        return { ...(old || { candidates: [], opened: [] }), [kind]: [...(old?.[kind] || []), ...(r[kind] || []).filter((x) => !seen.has(x.sittingId))] };
      });
      setNext((n) => ({ ...n, [kind]: r.next[kind] ?? null }));
    }).catch((e) => setError(errorText(e))).finally(() => setBusy(false));
  };
  const status = (r: ListRow) => r.status === 'submitted' ? `已完成 ${when(r.submittedAt || 0)}` : r.status ? '未完成' : '尚未開啟';
  const openedIds = new Set((rows?.opened || []).map((r) => r.sittingId));
  const section = (kind: 'candidates' | 'opened', title: string, list: ListRow[]) => <>
    <h2>{title}</h2>
    {list.length ? <ul className="rx-rows">{list.map((r) => <li key={r.sittingId}>
      <a href={rxHash(courseId, r.sittingId)}>{r.title}{r.label ? `（${r.label}）` : ''}</a>
      <span>{status(r)}{r.wrongCount ? `・錯 ${r.wrongCount} 題` : ''}</span>
    </li>)}</ul> : <p>{next[kind] ? '這一頁沒有符合的場次，可載入更多。' : '沒有。'}</p>}
    {next[kind] && <p><button type="button" disabled={busy} onClick={() => more(kind)}>{busy ? '讀取中…' : '載入更多'}</button></p>}
  </>;
  return <main className="rx-page"><section className="pq-student" data-ui>
    <FontSizePicker />
    <h1>我的錯題處方籤</h1>
    {error && <p className="pq-error" role="alert">{error}</p>}
    {!rows && !error && <p role="status">讀取中…</p>}
    {rows && !rows.candidates.length && !rows.opened.length && !next.candidates && !next.opened && <p>目前沒有錯題處方籤。小考結算後，有答錯的題就會出現在這裡。</p>}
    {rows && (rows.candidates.length > 0 || rows.opened.length > 0 || next.candidates || next.opened) && <>
      {section('candidates', '尚未開啟', rows.candidates.filter((r) => !openedIds.has(r.sittingId)))}
      {section('opened', '已開立', rows.opened)}
    </>}
    <p><a className="button" href={courseHash(courseId)}>回到課程</a></p>
  </section></main>;
}

// ---------------- 學生處方頁 ----------------

type Draft = { opts?: RxOptions; note?: string; handout?: string; cause?: string; pending?: { id: string; sig: string } };

export function RxStudentPage({ api, courseId, sittingId, uid }: { api: API; courseId: string; sittingId: string; uid: string }) {
  const draftKey = `rx-draft:${courseId}:${sittingId}:${uid}`;
  const [view, setView] = useState<RxView>();
  const [allCorrect, setAllCorrect] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [opts, setOpts] = useState<RxOptions>({ form: '流程圖', depth: '基本', extras: ['selfCheck', 'verify'] });
  const [note, setNote] = useState('');
  const [handout, setHandout] = useState('');
  const [cause, setCause] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(true);
  const [printing, setPrinting] = useState(false);
  const pendingId = useRef('');
  const loaded = useRef(false);

  useEffect(() => {
    let alive = true;
    api.call<{ prescription?: RxView; allCorrect?: boolean }>('prescriptionOpen', { courseId, sittingId }).then((r) => {
      if (!alive) return;
      if (r.allCorrect) { setAllCorrect(true); return; }
      const v = r.prescription!;
      const d = readDraft<Draft>(draftKey);
      const single = v.plan.type === 'single';
      const base: RxOptions = v.options || { form: '流程圖', depth: '基本', extras: single ? ['selfCheck'] : ['selfCheck', 'verify'] };
      setOpts(validOptions(d?.opts, v.plan.type) || base);
      setNote(d?.note ?? '');
      setHandout(d?.handout ?? v.handout);
      setCause(d?.cause ?? v.cause);
      setEditing(v.status !== 'submitted' || !!d);
      if (d?.pending && d.pending.sig === contentSig((d.handout ?? '').trim(), (d.cause ?? '').trim())) pendingId.current = d.pending.id;
      setView(v);
      loaded.current = true;
    }).catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [api, courseId, sittingId, draftKey]);

  useEffect(() => {
    if (!loaded.current || !view || !editing) return;
    const pending = pendingId.current ? { id: pendingId.current, sig: contentSig(handout.trim(), cause.trim()) } : undefined;
    if (!writeDraft(draftKey, { opts, note, handout, cause, pending })) setNotice('這個瀏覽器無法暫存草稿，請在繳交前不要離開本頁。');
  }, [draftKey, opts, note, handout, cause, view, editing]);

  if (allCorrect) return <RxFrame courseId={courseId}><h1>錯題處方籤</h1><p>全對，這場不用錯題處方籤。</p></RxFrame>;
  if (error) return <RxFrame courseId={courseId}><h1>錯題處方籤</h1><p className="pq-error" role="alert">{error}</p></RxFrame>;
  if (!view) return <RxFrame courseId={courseId}><h1>錯題處方籤</h1><p role="status">正在開立處方籤…</p></RxFrame>;

  const single = view.plan.type === 'single';
  const focusCount = view.plan.focus.reduce((n, g) => n + g.items.length, 0);
  const formsAllowed = RX_FORMS.filter((f) => !single || !RX_SINGLE_DISABLED_FORMS.includes(f));
  const extrasAllowed = (['selfCheck', 'verify'] as RxExtra[]).filter((e) => !single || !RX_SINGLE_DISABLED_EXTRAS.includes(e));
  const causeLen = cpLength(cause.trim());
  const canSubmit = handout.trim().length > 0 && cpLength(handout) <= RX_HANDOUT_MAX && causeLen >= RX_CAUSE_MIN && causeLen <= RX_CAUSE_MAX;

  const copyPrompt = async () => {
    setNotice('');
    const text = buildPrompt(view.title, asPlan(view), opts, note);
    if (!(await copyText(text))) { setNotice('無法自動複製，請改用電腦或更新瀏覽器後再試。'); return; }
    setNotice('已複製處方，請到 ChatGPT 或 Gemini 開新對話貼上，再把講義整段貼回下面。');
    api.call('prescriptionCopied', { courseId, sittingId, options: opts }).then(() => setView((v) => v && ({ ...v, status: v.status === 'opened' ? 'copied' : v.status }))).catch(() => { /* 紀錄失敗不影響複製 */ });
  };
  const copyDraw = async () => {
    setNotice((await copyText(buildDrawPrompt(opts.form, handout))) ? '已複製畫圖提示詞。' : '無法自動複製。');
  };
  const submit = () => {
    if (!canSubmit || busy) return;
    const sig = contentSig(handout.trim(), cause.trim());
    if (!pendingId.current) pendingId.current = requestId();
    // 先把待確認的請求代碼寫進草稿：斷線重整後同內容重試仍用同一代碼。
    writeDraft(draftKey, { opts, note, handout, cause, pending: { id: pendingId.current, sig } });
    setBusy(true); setNotice('');
    api.call<SubmitResponse>('prescriptionSubmit', { courseId, sittingId, handout, cause, requestId: pendingId.current }).then((r) => {
      pendingId.current = '';
      dropDraft(draftKey);
      setHandout(r.handout); setCause(r.cause);
      setView((v) => v && ({ ...v, status: 'submitted', handout: r.handout, cause: r.cause, submissions: r.submissions, submitCount: r.submitCount }));
      setEditing(false);
      setNotice(r.duplicate ? '這份內容先前已送達，畫面已更新為目前保存的版本。' : '繳交成功。');
    }).catch((e) => setNotice(errorText(e))).finally(() => setBusy(false));
  };
  const toggleExtra = (e: RxExtra) => setOpts((o) => ({ ...o, extras: o.extras.includes(e) ? o.extras.filter((x) => x !== e) : [...o.extras, e] }));

  return <RxFrame courseId={courseId}>
    <h1>錯題處方籤{single ? '・觀念單點卡' : ''}</h1>
    <p className="rx-sub">{view.title}{view.label ? `（${view.label}）` : ''}・錯 {view.wrongCount}／{view.itemCount} 題</p>
    {view.status === 'submitted' && !editing && <p className="rx-done">已完成，繳交 {view.submitCount ?? view.submissions.length} 次・最後 {when(view.submissions.at(-1) || 0)}</p>}

    <section className="rx-block">
      <h2>這份處方要複習的觀念</h2>
      <p>聚焦：{[...new Set(view.plan.focus.map((g) => g.items[0]?.unitTitle))].join('、')}（{focusCount} 題）</p>
      <ul>{view.plan.focus.map((g, i) => <li key={i}>{g.name}（{g.items.length} 題）</li>)}</ul>
      {view.plan.list.length > 0 && <p>其他 {view.plan.list.length} 題錯題在下方清單。</p>}
    </section>

    {editing && <>
      {view.plan.tooLong ? <p className="pq-error" role="alert">這份處方內容太長，請先用{view.plan.list.length ? '下方清單' : '小考結果頁'}複習，並告訴老師。</p> : <>
      <section className="rx-block">
        <h2>1. 選擇講義樣式</h2>
        <fieldset><legend>呈現方式</legend><div className="rx-choices">{formsAllowed.map((f: RxForm) =>
          <button key={f} type="button" aria-pressed={opts.form === f} onClick={() => setOpts((o) => ({ ...o, form: f }))}>{f}</button>)}</div></fieldset>
        <fieldset><legend>說明深度</legend><div className="rx-choices">{RX_DEPTHS.map((d: RxDepth) =>
          <button key={d} type="button" aria-pressed={opts.depth === d} onClick={() => setOpts((o) => ({ ...o, depth: d }))}>{d}</button>)}</div></fieldset>
        <fieldset><legend>講義附加</legend><div className="rx-choices">{extrasAllowed.map((e) =>
          <button key={e} type="button" aria-pressed={opts.extras.includes(e)} onClick={() => toggleExtra(e)}>{EXTRA_LABEL[e]}</button>)}</div></fieldset>
        <label className="rx-field">我想補充的需求（選填，最多 {RX_NOTE_MAX} 字；請不要寫個人資料）
          <textarea rows={2} value={note} onChange={(e) => setNote(cpSlice(e.target.value, RX_NOTE_MAX))} /></label>
      </section>
      <section className="rx-block">
        <h2>2. 複製處方到你的 AI</h2>
        <button className="primary" type="button" onClick={() => void copyPrompt()}>複製提示詞</button>
        <p>貼到 ChatGPT 或 Gemini，把它產生的講義整段貼回下面。</p>
      </section>
      </>}
      <section className="rx-block">
        <h2>3. 貼回講義</h2>
        <label className="rx-field">AI 產生的講義（最多 {RX_HANDOUT_MAX} 字）
          <textarea rows={10} disabled={busy} value={handout} onChange={(e) => { pendingId.current = ''; setHandout(cpSlice(e.target.value, RX_HANDOUT_MAX)); }} /></label>
        {handout.trim() && <>
          <details><summary>預覽講義</summary><HandoutText text={handout} /></details>
          <p><button type="button" onClick={() => void copyDraw()}>複製畫圖提示詞</button> 畫好的圖之後可在作業上傳繳交。</p>
        </>}
      </section>
      <section className="rx-block">
        <h2>4. 我搞懂的關鍵因果</h2>
        <label className="rx-field">用一句話寫下你這次搞懂的因果關係（{RX_CAUSE_MIN}～{RX_CAUSE_MAX} 字）
          <textarea rows={3} disabled={busy} value={cause} onChange={(e) => { pendingId.current = ''; setCause(cpSlice(e.target.value, RX_CAUSE_MAX)); }} /></label>
        <p className="rx-count">{causeLen} 字</p>
        <button className="primary" type="button" disabled={!canSubmit || busy} onClick={submit}>{busy ? '繳交中…' : view.status === 'submitted' ? '重新繳交' : '繳交'}</button>
      </section>
    </>}

    {notice && <p role="status" className="rx-notice">{notice}</p>}
    {view.status === 'submitted' && !editing && <section className="rx-block">
      <h2>我的講義</h2>
      <p><strong>我搞懂的關鍵因果：</strong>{view.cause}</p>
      <HandoutText text={view.handout} />
      <div className="pq-actions">
        <button type="button" onClick={() => setEditing(true)}>修改</button>
        <button type="button" onClick={() => { setPrinting(true); printNow(); }}>列印／存成 PDF</button>
      </div>
    </section>}
    <ListItems view={view} />
    {printing && <PrintRoot><RxSheet view={view} /></PrintRoot>}
  </RxFrame>;
}

function RxFrame({ courseId, children }: { courseId: string; children: ReactNode }) {
  return <main className="rx-page"><section className="pq-student" data-ui>
    <FontSizePicker />
    {children}
    <p className="rx-back"><a className="button" href={rxListHash(courseId)}>我的處方籤</a> <a className="button" href={courseHash(courseId)}>回到課程</a></p>
  </section></main>;
}

// ---------------- 教師 ----------------

type TeacherRow = { studentId: string; name: string; status: string; wrongCount: number | null; focusUnits: string[]; submittedAt: number; submitCount: number; tooLong: boolean; codeFlag: boolean };
type TeacherList = { title: string; label: string; classId: string; itemCount: number; rows: TeacherRow[]; stats: { roster: number; due: number; opened: number; submitted: number; rate: number | null }; orphanSessions?: string[] };
const STATUS_TEXT: Record<string, string> = {
  absent: '缺考', makeup: '補考中', unreleased: '成績未公布', allCorrect: '全對（免開）', notOpened: '尚未開啟', opened: '已開啟', copied: '已複製提示詞', submitted: '已繳交',
};

/** 試務中心成績總表表頭的「處方」連結。 */
export function RxTeacherLink({ courseId, sittingId }: { courseId: string; sittingId: string }) {
  return <a className="rx-th-link" href={rxTeacherHash(courseId, sittingId)}>處方</a>;
}

export function RxTeacherPage({ api, courseId, sittingId, onBack }: { api: API; courseId: string; sittingId: string; onBack: () => void }) {
  const [data, setData] = useState<TeacherList>();
  const [error, setError] = useState('');
  const [one, setOne] = useState<RxView>();
  const [printDocs, setPrintDocs] = useState<{ batch: boolean; docs: RxView[] }>();
  const [busy, setBusy] = useState('');
  const load = useCallback(() => {
    setError('');
    api.call<TeacherList>('prescriptionTeacherList', { courseId, sittingId }).then(setData).catch((e) => setError(errorText(e)));
  }, [api, courseId, sittingId]);
  useEffect(load, [load]);
  const view = (studentId: string) => {
    setBusy(studentId);
    api.call<{ prescription: RxView }>('prescriptionGet', { courseId, sittingId, studentId }).then((r) => setOne(r.prescription))
      .catch((e) => setError(errorText(e))).finally(() => setBusy(''));
  };
  const printAll = async () => {
    if (!data) return;
    const ids = data.rows.filter((r) => r.status === 'submitted').map((r) => r.studentId);
    if (!ids.length) { setError('還沒有人繳交。'); return; }
    setBusy('all'); setError('');
    try {
      const r = await fetchInBatches<RxView>(ids, (batch) => api.call('prescriptionTeacherBatchGet', { courseId, sittingId, studentIds: batch }));
      if (r.missing.length) { setError(`有 ${r.missing.length} 份讀不到（${r.missing.join('、')}），請重新整理後再試。`); return; }
      const got = new Set(r.prescriptions.map((d) => d.studentId));
      if (r.prescriptions.length !== ids.length || got.size !== ids.length || ids.some((id) => !got.has(id))) { setError('讀到的份數與已繳交人數不符，請重新整理後再試。'); return; }
      const docs = [...r.prescriptions].sort((a, b) => (a.studentId || '').localeCompare(b.studentId || ''));
      setPrintDocs({ batch: true, docs });
      printNow();
    } catch (e) {
      setError(e instanceof RxBatchTooLarge ? `${e.message}，請改用「檢視」逐份列印。` : errorText(e));
    } finally { setBusy(''); }
  };
  const s = data?.stats;
  return <main className="rx-page rx-teacher"><section className="panel">
    <FontSizePicker />
    <p><button type="button" onClick={onBack}>返回</button></p>
    <h1>錯題處方籤{data ? `：${data.title}${data.label ? `（${data.label}）` : ''}` : ''}</h1>
    {error && <p className="z-warn" role="alert">{error}</p>}
    {!data && !error && <p role="status">讀取中…</p>}
    {s && <p className="rx-stats">開場名冊 {s.roster} 人・應交 {s.due} 人・已開啟 {s.opened}・已繳交 {s.submitted}・繳交率 {s.rate === null ? '—' : Math.round(s.rate * 100) + '%'}</p>}
    {data?.orphanSessions?.length ? <p className="z-warn">開場名冊外有 {data.orphanSessions.length} 筆作答（{data.orphanSessions.join('、')}），未計入分母，請確認名冊。</p> : null}
    {data && <>
      <div className="pq-actions">
        <button type="button" onClick={load}>重新整理</button>
        <button type="button" disabled={busy === 'all'} onClick={() => void printAll()}>{busy === 'all' ? '讀取全班講義…' : '列印全班講義（已繳交者）'}</button>
      </div>
      <div className="ec-scroll" tabIndex={0} aria-label="處方籤名單，可左右捲動">
        <table className="z-table">
          <thead><tr><th scope="col">學號</th><th scope="col">姓名</th><th scope="col">錯題</th><th scope="col">聚焦次單元</th><th scope="col">狀態</th><th scope="col">繳交</th><th scope="col">標記</th><th scope="col">內容</th></tr></thead>
          <tbody>{data.rows.map((r) => <tr key={r.studentId}>
            <th scope="row">{r.studentId}</th><td>{r.name}</td><td>{r.wrongCount ?? '—'}</td><td>{r.focusUnits.join('、') || '—'}</td>
            <td>{STATUS_TEXT[r.status] || r.status}</td>
            <td>{r.submitCount ? `${when(r.submittedAt)}（${r.submitCount} 次）` : ''}</td>
            <td>{[r.tooLong && '超長', r.codeFlag && '解析含選項代碼'].filter(Boolean).join('、')}</td>
            <td>{['opened', 'copied', 'submitted'].includes(r.status) && <button type="button" disabled={busy === r.studentId} onClick={() => view(r.studentId)}>檢視</button>}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
    {one && <section className="rx-block" aria-label="單一學生處方">
      <RxSheet view={one} studentId={one.studentId} />
      <div className="pq-actions">
        <button type="button" onClick={() => { setPrintDocs({ batch: false, docs: [one] }); printNow(); }}>列印／存成 PDF</button>
        <button type="button" onClick={() => setOne(undefined)}>關閉</button>
      </div>
    </section>}
    {printDocs && <PrintRoot>
      {printDocs.batch && <section className="rx-cover"><h1>錯題處方籤：{data?.title}</h1><p>開場名冊 {s?.roster} 人・應交 {s?.due} 人・已繳交 {s?.submitted} 人</p></section>}
      {printDocs.docs.map((d) => <RxSheet key={d.studentId} view={d} studentId={d.studentId} />)}
    </PrintRoot>}
  </section></main>;
}

/** App 層路由：依身分顯示學生或教師頁。 */
export function RxRoutePage({ api, route, teacher, uid, enabled, onTeacherBack }: {
  api: API; route: { kind: 'list' | 'student' | 'teacher'; courseId: string; sittingId?: string };
  teacher: boolean; uid: string; enabled: boolean; onTeacherBack: () => void;
}) {
  const pageKey = JSON.stringify([uid, route.courseId, route.sittingId]);
  if (!enabled) return <main className="rx-page"><section className="pq-student" data-ui><h1>錯題處方籤</h1><p>此課程尚未開放錯題處方籤。</p>
    <p><a className="button" href={teacher ? '#' : courseHash(route.courseId)}>回到課程</a></p></section></main>;
  if (teacher) return route.sittingId ? <RxTeacherPage key={pageKey} api={api} courseId={route.courseId} sittingId={route.sittingId} onBack={onTeacherBack} />
    : <main className="rx-page"><section className="panel"><p>請從試務中心的成績總表點「處方」。</p><button type="button" onClick={onTeacherBack}>返回</button></section></main>;
  if (route.kind === 'list' || !route.sittingId) return <RxListPage key={pageKey} api={api} courseId={route.courseId} />;
  return <RxStudentPage key={pageKey} api={api} courseId={route.courseId} sittingId={route.sittingId} uid={uid} />;
}
