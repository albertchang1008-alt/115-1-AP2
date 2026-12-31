import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { API } from './service';
import type { ClassDirectoryEntry } from './teacherClassDirectories';
import { quizLive, type QuizLive } from './platformQuizApi';
import {
  EXPORT_SHEETS, MAKEUP_WINDOW_DEFAULT, absentCount, buildExportSheets, cellView, exportFileName, formatTime, orderedSittings,
  type ClassSummary, type ExportPayload, type ExportSheetKey,
} from '../shared/examCenter';
import { summarizeQuizLeaves, type QuizMonitor } from '../shared/platformQuiz';
import type { LiveLeaveEvent } from './platformQuizApi';
import { exportSheetsWorkbook, zipFiles } from './xlsxWorkbook';
import { RxTeacherLink } from './Prescription';
import {
  captureServerClock, clockWarningText, readServerClock, shouldResyncAfterHidden, type ServerClockSnapshot,
} from './serverClock';

type SummaryResponse = { summary: ClassSummary; className: string; serverAt?: number };
const hhmm = (ms?: number) => (ms ? formatTime(ms).slice(5, 16).replace('-', '/') : '');
const errorText = (e: unknown) => (e as { message?: string })?.message || '操作失敗，請重試';

function useClasses(api: API, courseId: string) {
  const [classes, setClasses] = useState<ClassDirectoryEntry[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    api.call<ClassDirectoryEntry[]>('zuvioClassDirectory', { courseId })
      .then((rows) => { if (alive) setClasses(rows); })
      .catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [api, courseId]);
  return { classes, error };
}

function ClassPicker({ classes, value, onChange }: { classes?: ClassDirectoryEntry[]; value: string; onChange: (id: string) => void }) {
  if (!classes) return <p role="status">讀取班級…</p>;
  return <label className="ec-field">班級
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">請選擇班級</option>
      {classes.map((c) => <option key={c.classId} value={c.classId}>{c.name}{c.test ? '（測試班）' : ''}</option>)}
    </select>
  </label>;
}

/** 試務中心「成績總表與補考」：學生 × 場次；勾缺考格後一起開補考，下方即時監看。 */
export function ExamCenterSummary({ api, courseId, notify, live = quizLive, prescriptionEnabled = false }: { api: API; courseId: string; notify: (m: string) => void; live?: QuizLive; prescriptionEnabled?: boolean }) {
  const { classes, error: classError } = useClasses(api, courseId);
  const [classId, setClassId] = useState('');
  const [data, setData] = useState<SummaryResponse>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [onlyAbsent, setOnlyAbsent] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [windowMinutes, setWindowMinutes] = useState(MAKEUP_WINDOW_DEFAULT / 60);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  const [clockSnap, setClockSnap] = useState<ServerClockSnapshot | null>(null);
  const hiddenAtRef = useRef<{ mono: number; local: number } | null>(null);

  const load = useCallback(async (rebuild = false, keepPicked = false) => {
    if (!classId) return;
    setLoading(true);
    setError('');
    try {
      const first = await api.call<SummaryResponse>(rebuild ? 'examCenterRebuild' : 'examCenterSummary', { courseId, classId });
      if (!rebuild || first.serverAt !== undefined) {
        setClockSnap(captureServerClock(first.serverAt));
      }
      let res = first;
      if (!rebuild && (!first.summary.updatedAt || !first.summary.students)) {
        res = await api.call<SummaryResponse>('examCenterRebuild', { courseId, classId });
        if (res.serverAt !== undefined) setClockSnap(captureServerClock(res.serverAt));
      }
      setData(res);
      if (!keepPicked) setPicked(new Set());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [api, courseId, classId]);
  useEffect(() => { setData(undefined); setClockSnap(null); void load(); }, [load]);

  const summary = data?.summary;
  const sittings = useMemo(() => (summary ? orderedSittings(summary) : []), [summary]);
  const students = useMemo(() => {
    if (!summary) return [];
    const ids = new Set([...Object.keys(summary.students || {}), ...Object.keys(summary.cells), ...Object.keys(summary.pending)]);
    return [...ids].sort().map((id) => ({ id, name: summary.students?.[id] || '' }))
      .filter((s) => !onlyAbsent || absentCount(summary, s.id) > 0);
  }, [summary, onlyAbsent]);
  const toggle = (key: string) => setPicked((old) => {
    const next = new Set(old);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const openMakeup = async () => {
    const groups = new Map<string, string[]>();
    for (const key of picked) {
      const [studentId, sittingId] = key.split('\u0000');
      groups.set(sittingId, [...(groups.get(sittingId) || []), studentId]);
    }
    setBusy(true);
    setReport([]);
    try {
      const res = await api.call<{ results: { sittingId: string; ok: boolean; error?: string }[] }>('examCenterMakeup', {
        courseId, windowSeconds: Math.round(windowMinutes * 60),
        groups: [...groups].map(([sittingId, studentIds]) => ({ sittingId, studentIds })),
      });
      const label = (id: string) => { const s = summary?.sittings[id]; return s ? `${s.date} ${s.title}（${s.label}）` : id; };
      const failed = res.results.filter((r) => !r.ok);
      setReport(res.results.map((r) => `${label(r.sittingId)}：${r.ok ? '已開場' : '未開成，' + (r.error || '請重試')}`));
      notify(failed.length ? `有 ${failed.length} 場沒開成，請看下方說明` : `已開場 ${res.results.length} 場補考`);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const pendingSittings = useMemo(() => {
    const ids = new Set<string>();
    for (const map of Object.values(summary?.pending || {})) for (const id of Object.keys(map)) ids.add(id);
    return [...ids];
  }, [summary]);
  useEffect(() => {
    if (!pendingSittings.length || !classId) return;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAtRef.current = { mono: performance.now(), local: Date.now() };
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (shouldResyncAfterHidden(hiddenAt)) void load(false, true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [pendingSittings.length, classId, load]);

  return <section className="z-card ec" aria-labelledby="ec-summary-title">
    <h3 id="ec-summary-title">成績總表與補考</h3>
    {classError && <p className="z-warn" role="alert">{classError}</p>}
    <div className="z-row ec-toolbar">
      <ClassPicker classes={classes} value={classId} onChange={setClassId} />
      {classId && <>
        <label className="check"><input type="checkbox" checked={onlyAbsent} onChange={(e) => setOnlyAbsent(e.target.checked)} />只看有缺考的學生</label>
        <button type="button" disabled={loading} onClick={() => void load(true)}>重新整理（從各場成績重算）</button>
      </>}
    </div>
    {error && <p className="z-warn" role="alert">{error}</p>}
    {loading && <p role="status">讀取成績…</p>}
    {summary && !sittings.length && !loading && <p>這個班還沒有已結算的考試。</p>}
    {summary && sittings.length > 0 && summary.dayAbsent && sittings.some((s) => s.date && !(s.date in summary.dayAbsent!)) &&
      <p className="ec-note">有新的考試日期還沒對照點名，按〔重新整理〕即可顯示「當天缺席」。</p>}
    {summary && sittings.length > 0 && <>
      <div className="ec-scroll" tabIndex={0} aria-label="成績總表，可左右捲動">
        <table className="z-table ec-table">
          <thead><tr><th scope="col">學號</th><th scope="col">姓名</th>
            {sittings.map((s) => <th key={s.id} scope="col"><span>{s.date}</span><span>{s.title}</span><span>{s.label}</span>{s.mode === 'zuvio' && <span className="ec-tag">Zuvio</span>}{prescriptionEnabled && s.mode === 'platform' && <RxTeacherLink courseId={courseId} sittingId={s.id} />}</th>)}
          </tr></thead>
          <tbody>
            {students.map((st) => <tr key={st.id}>
              <th scope="row">{st.id}</th><td>{st.name}</td>
              {sittings.map((s) => {
                const v = cellView(summary, st.id, s.id);
                const key = st.id + '\u0000' + s.id;
                const dayOff = summary.dayAbsent?.[s.date]?.includes(st.id);
                if (v.kind === 'absent') return <td key={s.id} className="ec-absent">
                  {s.mode === 'platform'
                    ? <label className="check"><input type="checkbox" checked={picked.has(key)} onChange={() => toggle(key)} aria-label={`${st.id} ${s.title} 缺考，勾選補考`} />缺考</label>
                    : '缺考'}
                  {dayOff && <small className="ec-dayoff">當天缺席</small>}
                </td>;
                if (v.kind === 'pending') return <td key={s.id} className="ec-pending">補考中</td>;
                if (v.kind === 'presence_absent') return <td key={s.id} className="ec-absent">未到場</td>;
                if (v.kind === 'makeup') return <td key={s.id} className="ec-makeup">{v.score}<small>補 {hhmm(v.submittedAt)}</small>{v.blank && <small>全卷空白</small>}{v.pendingSignin && <small className="ec-dayoff">待確認</small>}</td>;
                return <td key={s.id}>{v.score}{v.blank && <small>全卷空白</small>}{v.pendingSignin && <small className="ec-dayoff">待確認</small>}</td>;
              })}
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="z-row ec-actions">
        <label className="ec-field">補考開放時段（分鐘）
          <input type="number" min={10} max={360} step={10} value={windowMinutes} onChange={(e) => setWindowMinutes(Math.min(360, Math.max(10, Number(e.target.value) || 120)))} />
        </label>
        <button type="button" className="primary" disabled={!picked.size || busy} onClick={() => void openMakeup()}>
          {busy ? '開場中…' : `一起開場（已勾 ${picked.size} 格）`}
        </button>
      </div>
      <p className="ec-note">補考用原卷，成績與原場次同樣計算並記錄補考時間。學生一進「我的補考」就能開始，作答時間沿用原場次；一次只能作答一份。</p>
      {report.length > 0 && <ul className="ec-report" role="status">{report.map((r) => <li key={r}>{r}</li>)}</ul>}
    </>}
    {pendingSittings.length > 0 && summary && <section className="ec-monitor" aria-labelledby="ec-monitor-title">
      <h4 id="ec-monitor-title">補考監看</h4>
      {clockWarningText(clockSnap) && <p className="z-warn pq-clock-warn" role="status">{clockWarningText(clockSnap)}</p>}
      {pendingSittings.map((id) => <MakeupMonitor key={id} api={api} courseId={courseId} sittingId={id} summary={summary} live={live}
        clock={clockSnap} onDone={() => void load()} notify={notify} />)}
    </section>}
  </section>;
}

function MakeupMonitor({ api, courseId, sittingId, summary, live, clock, onDone, notify }: {
  api: API; courseId: string; sittingId: string; summary: ClassSummary; live: QuizLive; clock: ServerClockSnapshot | null; onDone: () => void; notify: (m: string) => void;
}) {
  const [monitor, setMonitor] = useState<QuizMonitor>();
  const [events, setEvents] = useState<LiveLeaveEvent[]>([]);
  const clockRef = useRef<ServerClockSnapshot | null>(clock);
  clockRef.current = clock;
  const [now, setNow] = useState(() => readServerClock(clock));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setNow(readServerClock(clock)); }, [clock]);
  useEffect(() => {
    let stop = () => {};
    let stopEvents = () => {};
    try { stop = live.monitor(courseId, sittingId)(setMonitor, () => {}); } catch {}
    // 切出畫面次數沿用既有的切出事件（教師限定讀取）。
    try { stopEvents = live.events(courseId, sittingId)(setEvents, () => {}); } catch {}
    return () => { stop(); stopEvents(); };
  }, [live, courseId, sittingId]);
  useEffect(() => { const id = window.setInterval(() => setNow(readServerClock(clockRef.current)), 1000); return () => window.clearInterval(id); }, []);
  useEffect(() => { if (monitor?.state === 'released') onDone(); }, [monitor?.state, onDone]);
  const meta = summary.sittings[sittingId];
  if (!monitor) return <p role="status">讀取補考狀態…</p>;
  const control = async (action: 'end' | 'extendStudent', extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      await api.call('quizControl', { courseId, sittingId, action, ctl: monitor.ctl, round: monitor.round, ...extra });
    } catch (e) {
      notify(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const base = (monitor.baseSeconds || 0) * 1000;
  const leaves = summarizeQuizLeaves(events, monitor.round);
  return <div className="ec-monitor-sitting">
    <div className="z-row">
      <strong>{meta ? `${meta.date} ${meta.title}（${meta.label}）` : sittingId}・補考第 {monitor.round} 輪</strong>
      <span>開放到 {hhmm(monitor.deadline)}</span>
      {monitor.state === 'open' && <button type="button" disabled={busy} onClick={() => void control('end')}>結束這一輪並結算</button>}
      {monitor.state !== 'open' && <span>{monitor.state === 'closing' ? '結算中…' : '已結算'}</span>}
    </div>
    <table className="z-table">
      <thead><tr><th scope="col">學號</th><th scope="col">姓名</th><th scope="col">狀態</th><th scope="col">已答／總題</th><th scope="col">剩餘時間</th>
        <th scope="col">切出畫面</th><th scope="col">多視窗</th><th scope="col">操作</th></tr></thead>
      <tbody>{monitor.makeupIds.map((id) => {
        const s = monitor.students[id] || { name: '' };
        const submitted = s.submittedRound === monitor.round;
        const started = s.startedRound === monitor.round;
        const end = s.startedAt ? Math.min(s.startedAt, monitor.deadline) + base + (s.extendedSeconds || 0) * 1000 : 0;
        const left = started && !submitted && end ? Math.max(0, Math.round((end - now) / 1000)) : null;
        return <tr key={id}>
          <th scope="row">{id}</th><td>{s.name}</td>
          <td>{submitted ? '已交卷' : started ? '作答中' : '未開始'}</td>
          <td>{started ? `${s.answered ?? 0}／${monitor.itemCount ?? '—'}` : '—'}</td>
          <td>{left === null ? '—' : `${Math.floor(left / 60)} 分 ${String(left % 60).padStart(2, '0')} 秒`}</td>
          <td>{leaves[id]?.count ? `${leaves[id].count} 次` : '0'}</td>
          <td className={s.multiWindow ? 'ec-flag' : undefined}>{s.multiWindow ? `${s.multiWindow} 次` : '0'}</td>
          <td>{started && !submitted && monitor.state === 'open' &&
            <button type="button" disabled={busy} onClick={() => void control('extendStudent', { studentId: id, seconds: 300 })}>延長 5 分</button>}</td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

/** 試務中心「班級匯出」：一班一個 Excel；選多班時打包成 zip。 */
export function ExamCenterExport({ api, courseId, notify }: { api: API; courseId: string; notify: (m: string) => void }) {
  const { classes, error: classError } = useClasses(api, courseId);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [summaries, setSummaries] = useState<Record<string, ClassSummary>>({});
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [sheets, setSheets] = useState<Set<ExportSheetKey>>(new Set(EXPORT_SHEETS.filter((s) => s.defaultOn).map((s) => s.key)));
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    for (const id of chosen) if (!summaries[id]) {
      void api.call<SummaryResponse>('examCenterSummary', { courseId, classId: id })
        .then(async (res) => (res.summary.updatedAt ? res : api.call<SummaryResponse>('examCenterRebuild', { courseId, classId: id })))
        .then((res) => setSummaries((old) => ({ ...old, [id]: res.summary })))
        .catch((e) => setError(errorText(e)));
    }
  }, [api, courseId, chosen, summaries]);
  const sittingsOf = (classId: string) => (summaries[classId] ? orderedSittings(summaries[classId]) : [])
    .filter((s) => (!from || s.date >= from) && (!to || s.date <= to));
  const flip = <T,>(set: Set<T>, value: T) => { const next = new Set(set); if (next.has(value)) next.delete(value); else next.add(value); return next; };
  const run = async () => {
    setError('');
    const files: Record<string, Uint8Array> = {};
    const now = Date.now();
    try {
      for (const classId of chosen) {
        const picks = sittingsOf(classId).filter((s) => !excluded.has(classId + '\u0000' + s.id)).map((s) => ({ examId: s.examId, sittingId: s.id }));
        if (!picks.length) continue;
        setBusy(`匯出 ${classes?.find((c) => c.classId === classId)?.name || classId}…`);
        const payload = await api.call<ExportPayload>('examCenterExport', { courseId, classId, sittings: picks, analysis: sheets.has('analysis') });
        const book = exportSheetsWorkbook(buildExportSheets(payload, [...sheets], now));
        files[exportFileName(courseId, payload.className || classId, true, now)] = book;
      }
      const names = Object.keys(files);
      if (!names.length) { setError('沒有可匯出的場次'); return; }
      const blob = names.length === 1
        ? new Blob([files[names[0]] as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
        : new Blob([zipFiles(files) as BlobPart], { type: 'application/zip' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = names.length === 1 ? names[0] : `${courseId}_試務匯出_${formatTime(now).slice(0, 10).replaceAll('-', '')}_含個資.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      notify(`已匯出 ${names.length} 個班級`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  };
  return <section className="z-card ec" aria-labelledby="ec-export-title">
    <h3 id="ec-export-title">班級匯出</h3>
    <p className="ec-note">一班一個 Excel 檔；選多個班會打包成 zip。檔案含學生姓名與學號，請妥善保存。</p>
    {classError && <p className="z-warn" role="alert">{classError}</p>}
    {!classes ? <p role="status">讀取班級…</p> : <fieldset className="ec-fieldset"><legend>1. 選班級</legend>
      {classes.map((c) => <label key={c.classId} className="check"><input type="checkbox" checked={chosen.has(c.classId)} onChange={() => setChosen((s) => flip(s, c.classId))} />{c.name}{c.test ? '（測試班）' : ''}</label>)}
    </fieldset>}
    {chosen.size > 0 && <fieldset className="ec-fieldset"><legend>2. 選場次（預設全部已結算場次）</legend>
      <div className="z-row">
        <label className="ec-field">從<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="ec-field">到<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {[...chosen].map((classId) => <div key={classId} className="ec-class-sittings">
        <strong>{classes?.find((c) => c.classId === classId)?.name || classId}</strong>
        {!summaries[classId] ? <span role="status">讀取場次…</span> : sittingsOf(classId).length === 0 ? <span>這段期間沒有已結算的場次</span> :
          sittingsOf(classId).map((s) => <label key={s.id} className="check">
            <input type="checkbox" checked={!excluded.has(classId + '\u0000' + s.id)} onChange={() => setExcluded((x) => flip(x, classId + '\u0000' + s.id))} />
            {s.date} {s.title}（{s.label}）{s.mode === 'zuvio' ? '・Zuvio' : ''}
          </label>)}
      </div>)}
    </fieldset>}
    {chosen.size > 0 && <fieldset className="ec-fieldset"><legend>3. 內容</legend>
      {EXPORT_SHEETS.map((s) => <label key={s.key} className="check"><input type="checkbox" checked={sheets.has(s.key)} onChange={() => setSheets((x) => flip(x, s.key))} />{s.name}</label>)}
    </fieldset>}
    {error && <p className="z-warn" role="alert">{error}</p>}
    <button type="button" className="primary" disabled={!chosen.size || !sheets.size || !!busy} onClick={() => void run()}>{busy || '匯出'}</button>
  </section>;
}
