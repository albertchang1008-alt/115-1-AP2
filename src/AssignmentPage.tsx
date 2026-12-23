import { useEffect, useRef, useState } from 'react';
import type { Activity, AssignmentSubmission, Course, Progress } from '../shared/model';
import { ASSIGNMENT_LIMITS, assignmentPath, sameSubmission, validateAssignmentConfig, type AssignmentWindow } from '../shared/assignment';
import { chapterActivityKey, parseCourseTime } from '../shared/model';
import type { API } from './service';
import { newFileId, prepareFile, type AssignmentUploader, type PreparedFile } from './assignmentUpload';

type Staged = PreparedFile & { key: string; url: string };
const when = (ms: number) => new Date(ms).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const courseTime = (v: string) => (v ? when(parseCourseTime(v)) : '');
const sizeText = (n: number) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

export function AssignmentPage({ course, chapterId, activity, api, uid, uploader, onProgress, onBack }: {
  course: Course; chapterId: string; activity: Activity; api: API; uid: string; uploader: AssignmentUploader;
  onProgress: (p: Progress) => void; onBack: () => void;
}) {
  const config = validateAssignmentConfig(activity.assignment);
  const [saved, setSaved] = useState<AssignmentSubmission | null>(null),
    [win, setWin] = useState<AssignmentWindow | null>(api.preview ? 'open' : null),
    [staged, setStaged] = useState<Staged[]>([]),
    [replacing, setReplacing] = useState(false),
    [confirming, setConfirming] = useState(false),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  const urls = useRef<string[]>([]), uploaded = useRef(new Set<string>());
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);
  const ids = { courseId: course.id, chapterId, activityId: activity.id };
  useEffect(() => {
    if (api.preview) return;
    let live = true;
    setError('');
    api.call<{ response: AssignmentSubmission | null; window: AssignmentWindow }>('getMyAssignment', ids)
      .then((r) => { if (live) { setSaved(r.response); setWin(r.window); } })
      .catch((e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [course.id, chapterId, activity.id, retry]);
  const canSubmit = win === 'open' || win === 'late';
  const once = !config.allowResubmit;
  const editing = canSubmit && (!saved || (replacing && !once));
  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError('');
    setConfirming(false);
    const room = config.maxFiles - staged.length;
    if (files.length > room) { setError(`最多 ${config.maxFiles} 個檔案，請先刪除再加入`); return; }
    setBusy('處理照片中…');
    const next: Staged[] = [];
    try {
      for (const file of Array.from(files)) {
        const p = await prepareFile(file), url = URL.createObjectURL(p.blob);
        urls.current.push(url);
        next.push({ ...p, key: newFileId(), url });
      }
      setStaged((s) => [...s, ...next]);
    } catch (e) {
      next.forEach((x) => URL.revokeObjectURL(x.url));
      setError((e as Error).message);
    } finally { setBusy(''); }
  }
  async function submit() {
    setError('');
    if (!staged.length) { setError('請先拍照或選擇檔案'); return; }
    if (staged.reduce((n, f) => n + f.blob.size, 0) > ASSIGNMENT_LIMITS.total) { setError('檔案合計超過 20MB，請刪除部分檔案'); return; }
    if (api.preview) { setError('教師預覽：不會上傳或送出作業'); return; }
    try {
      const key = chapterActivityKey(chapterId, activity.id);
      for (const [i, f] of staged.entries()) {
        // 送出失敗後重試：已上傳的檔案不能覆寫（storage.rules 拒絕），直接沿用。
        if (uploaded.current.has(f.key)) continue;
        setBusy(`上傳中 ${i + 1}／${staged.length}…`);
        await uploader.put(assignmentPath(course.id, key, uid, f.key), f.blob, f.contentType);
        uploaded.current.add(f.key);
      }
      setBusy('送出中…');
      const r = await api.call<{ response: AssignmentSubmission; progress: Progress }>('submitAssignment', { ...ids, fileIds: staged.map((f) => f.key) });
      setSaved(r.response);
      setStaged([]);
      setReplacing(false);
      onProgress(r.progress);
    } catch (e) {
      if (once) {
        // 可能其實已送出（回應遺失），或另一台裝置先交了：以伺服器紀錄為準。
        const now = await api.call<{ response: AssignmentSubmission | null; window: AssignmentWindow }>('getMyAssignment', ids).catch(() => null);
        if (now?.response) {
          setSaved(now.response); setWin(now.window); setStaged([]);
          // 須是同一批檔案（含數量）才算這次送出成功；只送其中幾個也要提示。
          if (!sameSubmission(now.response, staged.map((f) => f.key))) setError('這份作業先前已經送出，不能再改；這次的更動沒有送出，老師收到的是下面列出的檔案。');
          return;
        }
      }
      // 暫存檔已被另一次送出清掉：換新代碼，下次送出時重新上傳。
      if (/尚未上傳完成/.test((e as Error).message)) setStaged((s) => s.map((f) => ({ ...f, key: newFileId() })));
      setError('送出失敗：' + (e as Error).message + '。檔案仍保留在畫面上，可再按一次送出。');
    } finally { setBusy(''); setConfirming(false); }
  }
  async function view(fileId: string) {
    setError('');
    try {
      const r = await api.call<{ url: string }>('assignmentFileUrl', { ...ids, fileId });
      globalThis.open(r.url, '_blank', 'noopener');
    } catch (e) { setError((e as Error).message); }
  }
  const status = !saved ? (win === 'closed' ? '未交（已關閉）' : '未交') : saved.late ? '遲交' : '已交';
  return (
    <main className="assignment-page">
      <header className="sectionhead">
        <div><span className="eyebrow">作業上傳</span><h1>{activity.title}</h1></div>
        <button onClick={onBack}>返回單元</button>
      </header>
      <p className={'assignment-status ' + (!saved ? 'missing' : saved.late ? 'late' : 'done')} role="status">
        <strong>{status}</strong>
        {saved && <span>最後送出 {when(saved.submittedAt)} · {saved.files.length} 個檔案{saved.submitHistory.length > 1 ? ` · 共送出 ${saved.submitHistory.length} 次` : ''}</span>}
      </p>
      {activity.description && <p className="assignment-desc">{activity.description}</p>}
      <p className="assignment-times"><strong>截止</strong> {courseTime(config.dueAt)}</p>
      {config.closesAt && <p className="assignment-times"><strong>最後收件</strong> {courseTime(config.closesAt)}（截止後送出算遲交）</p>}
      {win === 'notOpen' && <p role="status">作業尚未開放{config.opensAt ? `，${courseTime(config.opensAt)} 開始收件` : ''}。</p>}
      {win === 'closed' && <p role="status">已過收件時間，只能查看。</p>}
      {win === 'late' && editing && <p className="assignment-warn" role="status">已過截止時間，現在送出會標示「遲交」。</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!win && error && <button onClick={() => setRetry((n) => n + 1)}>重新讀取</button>}
      {saved && !editing && (
        <section aria-label="已送出的檔案">
          <ul className="assignment-files">
            {saved.files.map((f, i) => (
              <li key={f.fileId}>
                <span>{f.contentType === 'application/pdf' ? 'PDF' : '照片'} {i + 1} · {sizeText(f.size)}</span>
                <button type="button" onClick={() => void view(f.fileId)}>查看</button>
              </li>
            ))}
          </ul>
          {once ? <p className="assignment-hint">這份作業交一次就不能改，已送出的檔案不能更換。</p>
            : canSubmit && <button type="button" onClick={() => setReplacing(true)}>重新繳交（取代全部檔案）</button>}
        </section>
      )}
      {editing && (
        <section aria-label="準備送出的檔案">
          {once && <p className="assignment-warn" role="note">注意：這份作業只能交一次，送出後不能更換檔案。</p>}
          <p className="assignment-hint">可拍照或選擇 JPG、PNG 照片或 PDF，最多 {config.maxFiles} 個；照片每張 5MB、PDF 每個 10MB、合計 20MB 以內。照片會自動縮小。</p>
          {staged.length > 0 && (
            <ul className="assignment-files">
              {staged.map((f, i) => (
                <li key={f.key}>
                  {f.contentType === 'application/pdf' ? <span className="assignment-pdf">PDF</span> : <img src={f.url} alt={`照片 ${i + 1} 預覽`} />}
                  <span>{f.name} · {sizeText(f.blob.size)}</span>
                  <button type="button" disabled={!!busy} onClick={() => { setConfirming(false); setStaged((s) => s.filter((x) => x.key !== f.key)); }}>刪除</button>
                </li>
              ))}
            </ul>
          )}
          <div className="assignment-actions">
            <label className={'assignment-pick' + (busy || staged.length >= config.maxFiles ? ' disabled' : '')}>
              拍照
              <input type="file" accept="image/*" capture="environment" disabled={!!busy || staged.length >= config.maxFiles} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
            </label>
            <label className={'assignment-pick' + (busy || staged.length >= config.maxFiles ? ' disabled' : '')}>
              選擇照片或 PDF
              <input type="file" multiple accept="image/jpeg,image/png,application/pdf" disabled={!!busy || staged.length >= config.maxFiles} onChange={(e) => { void add(e.target.files); e.target.value = ''; }} />
            </label>
          </div>
          {confirming && <p className="assignment-warn" role="alert">確定要送出這 {staged.length} 個檔案嗎？送出後就不能再改。請先確認照片清楚、沒有漏頁。</p>}
          <div className="assignment-actions">
            <button className="primary" type="button" disabled={!!busy || !staged.length} onClick={() => { if (once && !confirming) setConfirming(true); else void submit(); }}>{busy || (confirming ? '確定送出，不再更改' : saved ? '送出新版本' : '送出作業')}</button>
            {confirming && <button type="button" disabled={!!busy} onClick={() => setConfirming(false)}>先不送出，再檢查</button>}
            {saved && <button type="button" disabled={!!busy} onClick={() => { setStaged([]); setReplacing(false); }}>取消，保留已送出版本</button>}
          </div>
        </section>
      )}
    </main>
  );
}
