import { useEffect, useRef, useState } from 'react';
import type { Activity, AssignmentSubmission, Course, Progress } from '../shared/model';
import { ASSIGNMENT_LIMITS, assignmentPath, validateAssignmentConfig, type AssignmentWindow } from '../shared/assignment';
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
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [retry, setRetry] = useState(0);
  const urls = useRef<string[]>([]);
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
  const editing = canSubmit && (!saved || replacing);
  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError('');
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
        setBusy(`上傳中 ${i + 1}／${staged.length}…`);
        await uploader.put(assignmentPath(course.id, key, uid, f.key), f.blob, f.contentType);
      }
      setBusy('送出中…');
      const r = await api.call<{ response: AssignmentSubmission; progress: Progress }>('submitAssignment', { ...ids, fileIds: staged.map((f) => f.key) });
      setSaved(r.response);
      setStaged([]);
      setReplacing(false);
      onProgress(r.progress);
    } catch (e) {
      setError('送出失敗：' + (e as Error).message + '。檔案仍保留在畫面上，可再按一次送出。');
    } finally { setBusy(''); }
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
          {canSubmit && <button type="button" onClick={() => setReplacing(true)}>重新繳交（取代全部檔案）</button>}
        </section>
      )}
      {editing && (
        <section aria-label="準備送出的檔案">
          <p className="assignment-hint">可拍照或選擇 JPG、PNG 照片或 PDF，最多 {config.maxFiles} 個；照片每張 5MB、PDF 每個 10MB、合計 20MB 以內。照片會自動縮小。</p>
          {staged.length > 0 && (
            <ul className="assignment-files">
              {staged.map((f, i) => (
                <li key={f.key}>
                  {f.contentType === 'application/pdf' ? <span className="assignment-pdf">PDF</span> : <img src={f.url} alt={`照片 ${i + 1} 預覽`} />}
                  <span>{f.name} · {sizeText(f.blob.size)}</span>
                  <button type="button" disabled={!!busy} onClick={() => setStaged((s) => s.filter((x) => x.key !== f.key))}>刪除</button>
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
          <div className="assignment-actions">
            <button className="primary" type="button" disabled={!!busy || !staged.length} onClick={() => void submit()}>{busy || (saved ? '送出新版本' : '送出作業')}</button>
            {saved && <button type="button" disabled={!!busy} onClick={() => { setStaged([]); setReplacing(false); }}>取消，保留已送出版本</button>}
          </div>
        </section>
      )}
    </main>
  );
}
