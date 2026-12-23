import { useEffect, useMemo, useRef, useState } from 'react';
import type { Course } from '../shared/model';
import { chaptersOf } from '../shared/model';
import { assignmentSheet, assignmentWall, assignmentZipEntries, splitAssignmentZip, type AssignmentRow, type AssignmentZipEntry } from '../shared/assignment';
import { exportWorkbook } from './xlsxWorkbook';
import { AssignmentWall } from './AssignmentWall';
import { buildAssignmentZip, decodeBase64, type ZipResult } from './assignmentZip';
import type { API } from './service';

type Results = { rows: AssignmentRow[]; counts: { submitted: number; late: number; missing: number; roster: number }; unlisted: number };
const statusText = { submitted: '已交', late: '遲交', missing: '未交' } as const;
const statusMark = { submitted: '✓', late: '△', missing: '✕' } as const;
const time = (ms: number) => (ms ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(5, 16) : '');
const megabytes = (entries: AssignmentZipEntry[]) => Math.max(0.1, entries.reduce((n, e) => n + e.size, 0) / 1024 / 1024).toFixed(1) + ' MB';
/** 簽章網址有效 15 分鐘，提早 1 分鐘換新。 */
const URL_REUSE_MS = 14 * 60 * 1000;
const rowId = (r: AssignmentRow) => `assignment-row-${r.classId}-${r.studentId}`;

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
/** 教師收件：名單總覽與明細（含姓名）、作品牆（投影用，預設只有編號）。檔案以 15 分鐘簽章網址開啟。 */
export function AssignmentResults({ course, api }: { course: Course; api: API }) {
  const chapters = Object.entries(chaptersOf(course)).filter(([, c]) => c.activities.some((a) => a.type === 'assignment'));
  const [chapterId, setChapter] = useState(chapters[0]?.[0] || ''),
    [activityId, setActivity] = useState(''),
    [classId, setClass] = useState(course.classIds[0] || ''),
    [filter, setFilter] = useState<'' | AssignmentRow['status']>(''),
    [view, setView] = useState<'names' | 'wall'>('names'),
    [data, setData] = useState<Results | null>(null),
    [loadedAt, setLoadedAt] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [zipping, setZipping] = useState(''),
    [zipResult, setZipResult] = useState<ZipResult | null>(null);
  const ticket = useRef(0), zipTicket = useRef(0), urls = useRef(new Map<string, { url: string; at: number }>());
  const activities = chapters.find(([id]) => id === chapterId)?.[1].activities.filter((a) => a.type === 'assignment') || [];
  const selected = activities.find((a) => a.id === activityId) || activities[0];
  useEffect(() => {
    ticket.current++; setData(null); setError(''); setBusy(false);
    zipTicket.current++; setZipping(''); setZipResult(null);
    urls.current.clear();
    // 換作業或離開頁面時，停止尚未完成的打包。
    return () => { zipTicket.current++; };
  }, [course.id, chapterId, selected?.id, classId]);
  const ids = { courseId: course.id, chapterId, activityId: selected?.id };
  async function load() {
    const t = ++ticket.current;
    setBusy(true); setError(''); setZipResult(null);
    try {
      const r = await api.call<Results>('getAssignmentSubmissions', { ...ids, classId });
      if (ticket.current === t) { setData(r); setLoadedAt(Date.now()); }
    } catch (e) {
      if (ticket.current === t) setError((e as Error).message);
    } finally { if (ticket.current === t) setBusy(false); }
  }
  async function fileUrl(uid: string, fileId: string, refresh = false) {
    const cached = urls.current.get(fileId);
    if (cached && !refresh && Date.now() - cached.at < URL_REUSE_MS) return cached.url;
    const at = Date.now(), r = await api.call<{ url: string }>('assignmentFileUrl', { ...ids, uid, fileId });
    urls.current.set(fileId, { url: r.url, at });
    return r.url;
  }
  async function open(uid: string, fileId: string) {
    setError('');
    try { globalThis.open(await fileUrl(uid, fileId), '_blank', 'noopener'); }
    catch (e) { setError((e as Error).message); }
  }
  const fileName = (kind: string, ext: string) => `${kind}_${selected?.title || ''}_${classId || '全部班級'}`.replace(/[\\/:*?"<>|]/g, '_') + ext;
  function saveXlsx() {
    if (!data) return;
    saveBlob(new Blob([exportWorkbook('收件總表', assignmentSheet(data.rows))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fileName('作業收件', '.xlsx'));
  }
  const zipParts = useMemo(() => splitAssignmentZip(assignmentZipEntries(data?.rows || [])), [data]);
  const wall = useMemo(() => assignmentWall(data?.rows || []), [data]);
  async function saveZip(entries: AssignmentZipEntry[], suffix: string) {
    const t = ++zipTicket.current, stopped = () => zipTicket.current !== t;
    setZipResult(null); setZipping(`下載中 0／${entries.length}`);
    const result = await buildAssignmentZip(entries,
      async (e) => decodeBase64((await api.call<{ data: string }>('assignmentFileContent', { ...ids, uid: e.uid, fileId: e.fileId })).data),
      (done) => { if (!stopped()) setZipping(`下載中 ${done}／${entries.length}`); }, stopped);
    if (stopped()) return;
    if (result.blob) saveBlob(result.blob, fileName('作業檔案', `${suffix}.zip`));
    setZipping(''); setZipResult({ ...result, blob: null });
  }
  function locate(r: AssignmentRow) {
    const row = document.getElementById(rowId(r));
    row?.scrollIntoView({ block: 'center' });
    row?.querySelector('button')?.focus({ preventScroll: true });
  }
  const rows = (data?.rows || []).filter((r) => !filter || r.status === filter);
  const groups = [...new Set(rows.map((r) => r.classId))];
  return (
    <section className="panel assignment-results" aria-label="作業收件總表">
      <div className="sectionhead"><div><span className="eyebrow">ASSIGNMENTS</span><h2>作業收件總表</h2><p>依班級查看已交、未交、遲交；檔案連結 15 分鐘內有效。</p></div></div>
      {!chapters.length ? <p>目前沒有作業活動。請在單元活動編輯器新增「作業上傳」並更新到學生端。</p> : (
        <>
          <div className="reflection-filters">
            <label>單元<select aria-label="作業單元" value={chapterId} onChange={(e) => { setChapter(e.target.value); setActivity(''); }}>{chapters.map(([id, c]) => <option key={id} value={id}>{c.title}</option>)}</select></label>
            <label>作業<select aria-label="作業活動" value={selected?.id || ''} onChange={(e) => setActivity(e.target.value)}>{activities.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}</select></label>
            <label>班級<select aria-label="作業班級" value={classId} onChange={(e) => setClass(e.target.value)}><option value="">全部班級</option>{course.classIds.map((c) => <option key={c} value={c}>{course.classNames?.[c] || c}</option>)}</select></label>
            <button onClick={load} disabled={busy || !selected}>{busy ? '讀取中…' : '讀取收件狀況'}</button>
          </div>
          <div className="assignment-counts" role="group" aria-label="檢視方式">
            <button type="button" aria-pressed={view === 'names'} className={view === 'names' ? 'selected' : ''} onClick={() => setView('names')}>名單與明細</button>
            <button type="button" aria-pressed={view === 'wall'} className={view === 'wall' ? 'selected' : ''} onClick={() => setView('wall')}>作品牆（投影用，不顯示姓名）</button>
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          {/* 作品牆畫面完全不放名單、明細與含姓名的下載結果。 */}
          {data && view === 'wall' && <AssignmentWall key={loadedAt} items={wall} fileUrl={fileUrl} openFile={(uid, fileId) => void open(uid, fileId)} />}
          {data && view === 'names' && (
            <>
              <div className="assignment-counts" role="group" aria-label="依狀態篩選">
                {([['', classId ? '全班' : '全部', data.counts.roster], ['submitted', '已交', data.counts.submitted], ['late', '遲交', data.counts.late], ['missing', '未交', data.counts.missing]] as const).map(([k, label, n]) => (
                  <button key={k} type="button" aria-pressed={filter === k} className={filter === k ? 'selected' : ''} onClick={() => setFilter(k)}>{label} {n}</button>
                ))}
              </div>
              <div className="assignment-counts" role="group" aria-label="匯出與下載">
                <button type="button" onClick={saveXlsx}>匯出 xlsx</button>
                {zipParts.map((part, i) => (
                  <button key={i} type="button" disabled={!!zipping} onClick={() => void saveZip(part, zipParts.length > 1 ? `_第${i + 1}部分` : '')}>
                    下載全部檔案{zipParts.length > 1 ? ` 第 ${i + 1}／${zipParts.length} 部分` : ''}（{part.length} 個，{megabytes(part)}）
                  </button>
                ))}
              </div>
              <p className="muted">依 {time(loadedAt)} 讀取的收件狀況；之後才交或重交的檔案，請重新讀取再下載。{data.unlisted > 0 ? `另有 ${data.unlisted} 份繳交對不到目前名冊（停用或改學號），沒有列入名單與下載。` : ''}</p>
              {zipping && <p role="status">{zipping}，請不要離開這一頁。</p>}
              {zipResult && (zipResult.failures.length ? (
                <div className="error" role="alert">
                  <p>已打包 {zipResult.added} 個檔案，{zipResult.failures.length} 個沒有下載成功{zipResult.added ? '（ZIP 內附清單）' : '，沒有產生 ZIP'}：</p>
                  <ul>{zipResult.failures.map((f) => <li key={f.name}>{f.name}：{f.reason}</li>)}</ul>
                </div>
              ) : <p role="status">已打包 {zipResult.added} 個檔案，沒有漏檔。</p>)}
              <details className="assignment-roster" open>
                <summary>名單總覽（點已交或遲交的姓名，跳到該生檔案）</summary>
                {groups.map((g) => (
                  <div key={g}>
                    {groups.length > 1 && <h3>{course.classNames?.[g] || g}</h3>}
                    <ul>
                      {rows.filter((r) => r.classId === g).map((r) => {
                        const label = <><span aria-hidden="true">{statusMark[r.status]}</span> {r.name} <small>{statusText[r.status]}</small></>;
                        return <li key={r.studentId}>{r.status === 'missing' ? <span className={'assignment-name ' + r.status}>{label}</span> : <button type="button" className={'assignment-name ' + r.status} onClick={() => locate(r)}>{label}</button>}</li>;
                      })}
                    </ul>
                  </div>
                ))}
              </details>
              <div className="tablewrap">
                <table>
                  <thead><tr><th>學號</th><th>姓名</th><th>班級</th><th>狀態</th><th>繳交時間</th><th>檔案</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.classId + r.studentId} id={rowId(r)}>
                        <td>{r.studentId}</td><td>{r.name}</td><td>{r.classId}</td>
                        <td><span className={'assignment-tag ' + r.status}>{statusText[r.status]}</span></td>
                        <td>{time(r.submittedAt)}{r.submitCount > 1 ? `（${r.submitCount} 次）` : ''}</td>
                        <td>{r.files.map((f, i) => <button key={f.fileId} type="button" onClick={() => void open(r.uid, f.fileId)}>{f.contentType === 'application/pdf' ? 'PDF' : '照片'}{i + 1}</button>)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
