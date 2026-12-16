import { useEffect, useRef, useState } from 'react';
import type { Course } from '../shared/model';
import { chaptersOf } from '../shared/model';
import { assignmentSheet, type AssignmentRow } from '../shared/assignment';
import { exportWorkbook } from './xlsxWorkbook';
import type { API } from './service';

type Results = { rows: AssignmentRow[]; counts: { submitted: number; late: number; missing: number; roster: number } };
const statusText = { submitted: '已交', late: '遲交', missing: '未交' } as const;
const time = (ms: number) => (ms ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(5, 16) : '');

/** 教師收件總表：依班級列名冊每人一列；檔案以 15 分鐘簽章網址開啟。 */
export function AssignmentResults({ course, api }: { course: Course; api: API }) {
  const chapters = Object.entries(chaptersOf(course)).filter(([, c]) => c.activities.some((a) => a.type === 'assignment'));
  const [chapterId, setChapter] = useState(chapters[0]?.[0] || ''),
    [activityId, setActivity] = useState(''),
    [classId, setClass] = useState(course.classIds[0] || ''),
    [filter, setFilter] = useState<'' | AssignmentRow['status']>(''),
    [data, setData] = useState<Results | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const ticket = useRef(0);
  const activities = chapters.find(([id]) => id === chapterId)?.[1].activities.filter((a) => a.type === 'assignment') || [];
  const selected = activities.find((a) => a.id === activityId) || activities[0];
  useEffect(() => { ticket.current++; setData(null); setError(''); setBusy(false); }, [course.id, chapterId, selected?.id, classId]);
  const ids = { courseId: course.id, chapterId, activityId: selected?.id };
  async function load() {
    const t = ++ticket.current;
    setBusy(true); setError('');
    try {
      const r = await api.call<Results>('getAssignmentSubmissions', { ...ids, classId });
      if (ticket.current === t) setData(r);
    } catch (e) {
      if (ticket.current === t) setError((e as Error).message);
    } finally { if (ticket.current === t) setBusy(false); }
  }
  async function view(uid: string, fileId: string) {
    setError('');
    try {
      const r = await api.call<{ url: string }>('assignmentFileUrl', { ...ids, uid, fileId });
      globalThis.open(r.url, '_blank', 'noopener');
    } catch (e) { setError((e as Error).message); }
  }
  function saveXlsx() {
    if (!data) return;
    const blob = new Blob([exportWorkbook('收件總表', assignmentSheet(data.rows))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = `作業收件_${selected?.title || ''}_${classId || '全部班級'}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const rows = (data?.rows || []).filter((r) => !filter || r.status === filter);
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
          {error && <p className="error" role="alert">{error}</p>}
          {data && (
            <>
              <div className="assignment-counts" role="group" aria-label="依狀態篩選">
                {([['', '全部', data.counts.roster], ['submitted', '已交', data.counts.submitted], ['late', '遲交', data.counts.late], ['missing', '未交', data.counts.missing]] as const).map(([k, label, n]) => (
                  <button key={k} type="button" aria-pressed={filter === k} className={filter === k ? 'selected' : ''} onClick={() => setFilter(k)}>{label} {n}</button>
                ))}
                <button type="button" onClick={saveXlsx}>匯出 xlsx</button>
              </div>
              <div className="tablewrap">
                <table>
                  <thead><tr><th>學號</th><th>姓名</th><th>班級</th><th>狀態</th><th>繳交時間</th><th>檔案</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.classId + r.studentId}>
                        <td>{r.studentId}</td><td>{r.name}</td><td>{r.classId}</td>
                        <td><span className={'assignment-tag ' + r.status}>{statusText[r.status]}</span></td>
                        <td>{time(r.submittedAt)}{r.submitCount > 1 ? `（${r.submitCount} 次）` : ''}</td>
                        <td>{r.files.map((f, i) => <button key={f.fileId} type="button" onClick={() => void view(r.uid, f.fileId)}>{f.contentType === 'application/pdf' ? 'PDF' : '照片'}{i + 1}</button>)}</td>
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
