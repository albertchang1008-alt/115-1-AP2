import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { allocate, drawItems, optionOrderFor, parseZuvioMatrix, type ZPoolEntry, type ZExamView, type ZItem } from '../shared/zuvio';
import { fakeZuvioExport } from '../shared/zuvioSample';
import { readXlsxFirstSheetMatrix } from './pptImportFiles';
import { cloudZuvioApi, sampleZuvioApi, type ZuvioApi, type ExamSummary, type ClassExamSummary, type ImportPreview, type Sitting, type FullZuvioReport } from './zuvioApi';
import { MOOD_STATES, type CareListEntry } from '../shared/zuvioExt';
import { PlatformQuizTeacher, QuizClassDirectory, quizStatusLabels, type ListedQuiz } from './PlatformQuizTeacher';
import { quizClassDirectory } from './teacherClassDirectories';
import { formatOpensAt, formatQuizDurationText, parseTeacherQuizHash, teacherQuizHash, type QuizAnswerMode, type TeacherQuizOrigin } from '../shared/platformQuiz';
import { isTestClass } from '../shared/answerIntegrity';
import type { API } from './service';
import { warmCallables } from './warmCallables';
import { SAMPLE_POOL } from '../shared/zuvioSamplePool';
import { ExamImport } from './ExamImport';
import { ExamPaperPreview } from './ExamPaperPreview';
import { cachedImages } from './SceneBox';
import { isImportUnit } from '../shared/examImport';
import { ExamCenterExport, ExamCenterSummary } from './ExamCenterTeacher';
import { captureServerClock, readServerClock, shouldResyncAfterHidden, type ServerClockSnapshot } from './serverClock';
import { useVisibleInterval } from './useVisibleInterval';

type Tab = 'classes' | 'make' | 'exams' | 'report' | 'summary' | 'export';
const uuid = () => (crypto as any).randomUUID?.() || 'x' + Math.random().toString(16).slice(2);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const pct = (x: number) => Math.round(x * 100) + '%';
const COUNT_LABEL: Record<string, string> = { notInRoster: '不在名冊', disabled: '已停用', wrongClass: '不屬於本場班級', needTextId: '學號需重新匯出為文字', duplicate: '重複學號' };

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const fileName = (t: string) => t.replace(/[\\/:*?"<>|]/g, '_') + '.csv';

/** 後台分頁入口：預覽模式用示範資料，正式模式走教師限定 callable；api 物件只建一次 */
export function ZuvioTab({ api, courseId, courseTitle, classNames, notify, moodEnabled = true, attendanceEnabled = false, classDirectory, prescriptionEnabled = false }: {
  api: API; courseId: string; courseTitle?: string; classNames?: Record<string, string>; notify: (m: string) => void; moodEnabled?: boolean; attendanceEnabled?: boolean; prescriptionEnabled?: boolean;
  classDirectory?: ReturnType<typeof quizClassDirectory>;
}) {
  const z = useMemo(() => (api.preview ? sampleZuvioApi(SAMPLE_POOL) : cloudZuvioApi(api, courseId)), [api, courseId]);
  const directory = useMemo(() => classDirectory ?? quizClassDirectory(api, courseId), [api, courseId, classDirectory]);
  return <ZuvioExams api={z} notify={notify} moodEnabled={moodEnabled} platform={!api.preview ? { api, courseId, courseTitle, classNames, attendanceEnabled, directory, prescriptionEnabled } : undefined} />;
}

export default function ZuvioExams({ api, notify = () => {}, moodEnabled = true, platform }: {
  api: ZuvioApi; notify?: (m: string) => void; moodEnabled?: boolean;
  platform?: { api: API; courseId: string; courseTitle?: string; classNames?: Record<string, string>; attendanceEnabled?: boolean; directory: ReturnType<typeof quizClassDirectory>; prescriptionEnabled?: boolean };
}) {
  const directory = platform?.directory;
  type ActiveSitting = { sittingId: string; examId?: string; classId?: string; from: TeacherQuizOrigin; row?: ListedQuiz; autoOpenSignin?: boolean };
  const [listBusyKey, setListBusyKey] = useState('');
  const [listSigninError, setListSigninError] = useState('');
  const initialRoute = platform ? parseTeacherQuizHash(location.hash) : null;
  const route = initialRoute && (!initialRoute.courseId || initialRoute.courseId === platform?.courseId) ? initialRoute : null;
  const [tab, setTab] = useState<Tab>((route?.subTab as Tab | undefined) || (platform ? 'classes' : 'make'));
  const [openExam, setOpenExam] = useState<string>(route?.subTab === 'exams' ? route.examId || '' : '');
  const [classes, setClasses] = useState(() => directory?.snapshot());
  const [exams, setExams] = useState<{ classId: string; list: ClassExamSummary[] }>();
  const [classId, setClassId] = useState(route?.classId || '');
  const [activeSitting, setActiveSitting] = useState<ActiveSitting | undefined>(() =>
    route?.sittingId
      ? {
          sittingId: route.sittingId,
          examId: route.examId,
          classId: route.classId,
          from: route.from || (route.subTab === 'exams' ? 'exams' : 'classes'),
        }
      : undefined,
  );
  const [loadError, setLoadError] = useState('');
  const [resolveError, setResolveError] = useState('');
  const [resolveRetry, setResolveRetry] = useState(0);
  const [revision, setRevision] = useState(0);
  const clockRef = useRef<ServerClockSnapshot | null>(null);
  const hiddenAtRef = useRef<{ mono: number; local: number } | null>(null);
  const [listNow, setListNow] = useState(Date.now);
  const resolvedSittingClassId = activeSitting?.classId || activeSitting?.row?.sitting.classIds[0] || classId;
  const className = classes?.find((item) => item.classId === (activeSitting ? resolvedSittingClassId : classId))?.name
    || (activeSitting ? resolvedSittingClassId : classId);
  const list = exams?.classId === classId ? exams.list : undefined;
  const reloadDirectory = () => setRevision((value) => value + 1);
  const platformApi = platform?.api;
  const syncHash = (nextTab: Tab, nextClassId: string, nextOpenExam: string, nextSitting?: ActiveSitting) => {
    if (!platform) return;
    const nextHash = teacherQuizHash({
      courseId: platform.courseId,
      subTab: nextTab,
      classId: nextClassId || undefined,
      examId: (nextTab === 'exams' ? nextOpenExam : undefined) || nextSitting?.examId || undefined,
      sittingId: nextSitting?.sittingId,
      from: nextSitting?.from,
    });
    if (location.hash !== nextHash) location.hash = nextHash;
  };
  useEffect(() => {
    if (!platform) return;
    const onHash = () => {
      const next = parseTeacherQuizHash(location.hash);
      if (!next || (next.courseId && next.courseId !== platform.courseId)) return;
      setTab((next.subTab as Tab | undefined) || 'classes');
      setClassId(next.classId || '');
      setOpenExam(next.subTab === 'exams' ? next.examId || '' : '');
      setActiveSitting((prev) => next.sittingId
        ? {
            sittingId: next.sittingId,
            examId: next.examId,
            classId: next.classId,
            from: next.from || (next.subTab === 'exams' ? 'exams' : 'classes'),
            ...(prev?.sittingId === next.sittingId && prev.row ? { row: prev.row } : {}),
          }
        : undefined);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [platform?.courseId]);
  useEffect(() => {
    if (!directory) return;
    if (tab !== 'classes' && !activeSitting) return;
    if (tab === 'classes' && classId && classes) return;
    let alive = true;
    setLoadError('');
    setClasses(directory.snapshot());
    directory.refresh()
      .then((result) => { if (alive) setClasses(result.classes); })
      .catch((error) => { if (alive) setLoadError(error.message); });
    return () => { alive = false; };
  }, [tab, directory, classId, activeSitting, revision]);
  useEffect(() => {
    if (!platform || !activeSitting || activeSitting.row) {
      setResolveError('');
      return;
    }
    let alive = true;
    setResolveError('');
    const findInExam = (exam: ClassExamSummary): ListedQuiz | undefined => {
      const sitting = exam.sittings.find((s) => s.id === activeSitting.sittingId);
      return sitting ? { exam, sitting } : undefined;
    };
    const resolve = async (): Promise<ListedQuiz | undefined> => {
      if (activeSitting.examId) {
        const detail = await api.getExam(activeSitting.examId);
        return findInExam(detail.summary);
      }
      if (activeSitting.classId) {
        const classExams = await api.listClassExams(activeSitting.classId);
        for (const exam of classExams) {
          const match = findInExam(exam);
          if (match) return match;
        }
      }
      const allExams = await api.listExams(true);
      for (const exam of allExams) {
        const match = findInExam(exam);
        if (match) return match;
      }
      return undefined;
    };
    void resolve()
      .then((found) => {
        if (!alive) return;
        if (!found) {
          setResolveError('找不到這場小考');
          return;
        }
        setActiveSitting((prev) => prev && prev.sittingId === activeSitting.sittingId
          ? { ...prev, examId: found.exam.id, classId: prev.classId || found.sitting.classIds[0], row: found }
          : prev);
      })
      .catch(() => {
        if (alive) setResolveError('找不到這場小考');
      });
    return () => { alive = false; };
  }, [platform, api, activeSitting?.sittingId, activeSitting?.examId, activeSitting?.classId, activeSitting?.row, resolveRetry]);
  useEffect(() => {
    if (tab !== 'classes' || !platformApi || !classId) return;
    let alive = true;
    setLoadError('');
    const loadList = api.listClassExamsWithClock
      ? api.listClassExamsWithClock(classId)
      : api.listClassExams(classId).then((result) => ({ exams: result, serverAt: undefined }));
    loadList
      .then((res) => {
        if (!alive) return;
        const snap = captureServerClock(res.serverAt);
        clockRef.current = snap;
        setListNow(readServerClock(snap));
        const result = res.exams;
        setExams({ classId, list: result });
        const viewingNonPlatform = activeSitting && (!activeSitting.row || activeSitting.row.exam.answerMode !== 'platform');
        if (!viewingNonPlatform && result.some((exam) => exam.answerMode === 'platform')) {
          warmCallables(platformApi, 'quiz-class', ['quizTeacherGet', 'quizControl', 'quizGet', 'quizStart', 'quizSave']);
        }
      })
      .catch((error) => { if (alive) setLoadError(error.message); });
    return () => { alive = false; };
  }, [tab, api, platformApi, classId, revision, activeSitting?.sittingId, activeSitting?.row?.exam.answerMode]);
  useVisibleInterval(
    () => setListNow(readServerClock(clockRef.current)),
    15_000,
    tab === 'classes' && !activeSitting && Boolean(classId),
  );
  useEffect(() => {
    if (!platformApi || tab !== 'classes' || activeSitting || !classId) return;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAtRef.current = { mono: performance.now(), local: Date.now() };
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (shouldResyncAfterHidden(hiddenAt)) reloadDirectory();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [platformApi, tab, activeSitting, classId]);
  const selectClass = (id: string) => {
    setExams(undefined);
    setLoadError('');
    setClassId(id);
    setActiveSitting(undefined);
    syncHash('classes', id, '');
  };
  const showTab = (next: Tab) => {
    setActiveSitting(undefined);
    setTab(next);
    syncHash(next, next === 'classes' ? classId : '', next === 'exams' ? openExam : '');
  };
  const openSittingFromClass = (nextRow: ListedQuiz, autoOpenSignin = false) => {
    setListSigninError('');
    const next: ActiveSitting = {
      sittingId: nextRow.sitting.id,
      examId: nextRow.exam.id,
      classId: classId || nextRow.sitting.classIds[0],
      from: 'classes',
      row: nextRow,
      ...(autoOpenSignin ? { autoOpenSignin: true } : {}),
    };
    setActiveSitting(next);
    syncHash('classes', next.classId || '', next.examId || '', next);
  };
  const openSittingFromExam = (sitting: Sitting, exam: ExamSummary) => {
    const targetClassId = sitting.classIds[0] || '';
    const listedRow: ListedQuiz = {
      exam: { id: exam.id, title: exam.title, createdAt: exam.createdAt, answerMode: exam.answerMode, sittings: exam.sittings },
      sitting,
    };
    const next: ActiveSitting = {
      sittingId: sitting.id,
      examId: exam.id,
      classId: targetClassId,
      from: 'exams',
      row: listedRow,
    };
    setOpenExam(exam.id);
    setActiveSitting(next);
    syncHash('exams', targetClassId, exam.id, next);
  };
  const closeActiveSitting = () => {
    if (!activeSitting) return;
    if (activeSitting.from === 'exams') {
      const targetExamId = activeSitting.row?.exam.id || activeSitting.examId || openExam;
      setActiveSitting(undefined);
      setResolveError('');
      setOpenExam(targetExamId);
      setTab('exams');
      syncHash('exams', '', targetExamId);
      reloadDirectory();
      return;
    }
    const rowClasses = activeSitting.row?.sitting.classIds || [];
    const preferredClassId = activeSitting.classId && (!rowClasses.length || rowClasses.includes(activeSitting.classId))
      ? activeSitting.classId
      : rowClasses[0];
    const targetClassId = preferredClassId || classId;
    setActiveSitting(undefined);
    setResolveError('');
    setClassId(targetClassId);
    setTab('classes');
    syncHash('classes', targetClassId, '');
    reloadDirectory();
  };
  const tabs: [Tab, string][] = platform
    ? [['classes', '班級小考'], ['make', '出題'], ['exams', '考卷與場次'], ['summary', '成績總表與補考'], ['export', '班級匯出']]
    : [['make', '出題'], ['exams', '考卷與場次'], ['report', '報表']];
  const resolvingActiveSitting = Boolean(platform && activeSitting && !activeSitting.row);
  const showingPlatformControl = Boolean(
    platform && activeSitting?.row && (tab === 'classes' || tab === 'exams') && activeSitting.row.exam.answerMode === 'platform',
  );
  const showingZuvioClassRow = Boolean(
    platform && activeSitting?.row && (tab === 'classes' || tab === 'exams') && activeSitting.row.exam.answerMode !== 'platform',
  );
  return (
    <div className="zuvio">
      <div className="sectionhead"><h2>試務中心</h2>{api.sample && <span className="z-badge">樣張：示範題目與合成學生</span>}</div>
      <div className="z-tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => showTab(k)}>{l}</button>
        ))}
      </div>
      {tab === 'classes' && platform && !activeSitting && <>
        {loadError && <p className="z-warn" role="alert">{loadError} <button type="button" onClick={reloadDirectory}>重新整理</button></p>}
        {!loadError && (classId ? !list : !classes) && <p role="status">{classId ? '讀取小考…' : '載入中…'}</p>}
        <QuizClassDirectory classes={classes} exams={list} selected={classId}
          attendanceEnabled={platform.attendanceEnabled}
          busyKey={listBusyKey}
          signinError={listSigninError}
          now={listNow}
          select={selectClass} open={openSittingFromClass} back={() => selectClass('')}
          onOpenSignin={(row) => openSittingFromClass(row, true)}
          onDismissSignin={async (row) => {
            try {
              await platform.api.call('quizPresenceDismiss', { courseId: platform.courseId, sittingId: row.sitting.id });
              reloadDirectory();
            } catch (e) {
              setListSigninError((e as Error).message || '操作失敗，請重試');
            }
          }}
          onCancelAbsent={async (row, studentId) => {
            const key = `${row.sitting.id}:${studentId}`;
            setListBusyKey(key);
            setListSigninError('');
            try {
              await platform.api.call('quizPresenceMark', { courseId: platform.courseId, sittingId: row.sitting.id, studentIds: [studentId], mark: 'present' });
              reloadDirectory();
            } catch (e) {
              setListSigninError((e as Error).message || '取消失敗，請重試');
            } finally {
              setListBusyKey('');
            }
          }} />
      </>}
      {resolvingActiveSitting && activeSitting && (
        <section className="z-card" role={resolveError ? 'alert' : 'status'}>
          <div className="z-row" style={{ marginTop: 0 }}>
            <button type="button" onClick={closeActiveSitting}>
              {activeSitting.from === 'exams' ? '← 考卷列表' : '← 班級列表'}
            </button>
          </div>
          {resolveError ? <>
            <p className="z-warn">{resolveError}</p>
            <button type="button" onClick={() => setResolveRetry((n) => n + 1)}>重新檢查</button>
          </> : <p>讀取場次…</p>}
        </section>
      )}
      {showingPlatformControl && platform && activeSitting && (
        <PlatformQuizTeacher
          key={activeSitting.sittingId}
          api={platform.api}
          courseId={platform.courseId}
          courseTitle={platform.courseTitle}
          className={className}
          classNames={platform.classNames}
          attendanceEnabled={platform.attendanceEnabled}
          autoOpenSignin={activeSitting.autoOpenSignin}
          row={activeSitting.row}
          sittingId={activeSitting.sittingId}
          backOrigin={activeSitting.from}
          back={closeActiveSitting}
          reload={reloadDirectory}
          report={(resolvedExamId, resolvedClass) => (
            <Report api={api} initial={resolvedExamId || activeSitting.examId || ''} classScope={resolvedClass || resolvedSittingClassId}
              sittingScope={activeSitting.sittingId} moodEnabled={moodEnabled} />
          )}
        />
      )}
      {showingZuvioClassRow && platform && activeSitting?.row && <>
        <ExamDetail api={api} notify={notify} examId={activeSitting.row.exam.id} classScope={resolvedSittingClassId} sittingScope={activeSitting.sittingId}
          className={activeSitting.from === 'exams' ? undefined : className} back={closeActiveSitting} onChanged={reloadDirectory} />
        <Report key={activeSitting.sittingId + ':' + (list?.find((exam) => exam.id === activeSitting.row!.exam.id)?.sittings.find((sitting) => sitting.id === activeSitting.sittingId)?.results?.revision || 0)}
          api={api} initial={activeSitting.row.exam.id} classScope={resolvedSittingClassId} sittingScope={activeSitting.sittingId} moodEnabled={moodEnabled} />
      </>}
      {tab === 'make' && <Make api={api} notify={notify} platform={!!platform} done={(id) => {
        setActiveSitting(undefined);
        setOpenExam(id);
        setTab('exams');
        syncHash('exams', '', id);
      }} />}
      {tab === 'exams' && !showingPlatformControl && !showingZuvioClassRow && !resolvingActiveSitting && <Exams api={api} notify={notify} open={openExam} revision={revision}
        moodEnabled={moodEnabled}
        setOpen={(id) => { setOpenExam(id); syncHash('exams', '', id); }}
        onManageSitting={platform ? openSittingFromExam : undefined} />}
      {tab === 'report' && <Report api={api} initial={openExam} moodEnabled={moodEnabled} />}
      {tab === 'summary' && platform && !activeSitting && <ExamCenterSummary api={platform.api} courseId={platform.courseId} notify={notify} prescriptionEnabled={platform.prescriptionEnabled} />}
      {tab === 'export' && platform && !activeSitting && <ExamCenterExport api={platform.api} courseId={platform.courseId} notify={notify} />}
    </div>
  );
}

// ---------------- 出題 ----------------
type Mode = 'proportional' | 'equal' | 'custom';
function Make({ api, notify, done, platform }: { api: ZuvioApi; notify: (m: string) => void; done: (id: string) => void; platform: boolean }) {
  const [source, setSource] = useState<'bank' | 'import'>('bank');
  const [answerMode, setAnswerMode] = useState<QuizAnswerMode>('zuvio');
  const [data, setData] = useState<Awaited<ReturnType<ZuvioApi['pool']>>>();
  const [checked, setChecked] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [total, setTotal] = useState(20);
  const [mode, setMode] = useState<Mode>('proportional');
  const [custom, setCustom] = useState<Record<string, number>>({});
  const [scorePer, setScorePer] = useState(5);
  const [title, setTitle] = useState(`${new Date().getMonth() + 1}/${new Date().getDate()} 小考`);
  const [shuffleOpts, setShuffleOpts] = useState(false);
  const [fresh, setFresh] = useState(true);
  const [classIds, setClassIds] = useState<string[]>([]);
  const [picked, setPicked] = useState<{ e: ZPoolEntry; order: string[] }[]>([]);
  const [short, setShort] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.pool().then((d) => { setData(d); setClassIds(d.classes); }); }, [api]);
  const tree = useMemo(() => {
    const g = new Map<string, Map<string, { title: string; n: number }>>();
    for (const e of data?.entries || []) {
      if (data?.unitClasses && !classIds.every((cl) => data.unitClasses![e.unitId]?.includes(cl))) continue;
      if (!g.has(e.group)) g.set(e.group, new Map());
      const u = g.get(e.group)!;
      u.set(e.unitId, { title: e.unitTitle, n: (u.get(e.unitId)?.n || 0) + 1 });
    }
    return g;
  }, [data, classIds.join()]);
  const unitInfo = useMemo(() => new Map([...tree.values()].flatMap((m) => [...m])), [tree]);
  const sel = checked.filter((u) => unitInfo.has(u)).map((u) => ({ unitId: u, n: unitInfo.get(u)!.n }));
  const available = sel.reduce((a, b) => a + b.n, 0);
  const plan: Record<string, number> = mode === 'custom'
    ? Object.fromEntries(sel.map((u) => [u.unitId, Math.min(u.n, custom[u.unitId] ?? 0)]))
    : allocate(sel, total, mode);
  const planned = Object.values(plan).reduce((a, b) => a + b, 0);
  const qCount = picked.length || planned;
  const totalScore = Math.round(scorePer * qCount * 100) / 100;
  if (!data) return <p className="muted">讀取題庫中…</p>;
  const excludedText = Object.entries(data.excluded).filter(([, n]) => n).map(([k, n]) => `${{ image: '圖片題', reserved: '正式前後測題', unsafe: '無法安全輸出', invalid: '資料不完整' }[k] || k} ${n}`).join('、');
  const toggle = (ids: string[], on: boolean) => setChecked(on ? [...new Set([...checked, ...ids])] : checked.filter((x) => !ids.includes(x)));
  function draw() {
    const ok = new Set(sel.map((u) => u.unitId));
    const r = drawItems(data!.entries.filter((e) => ok.has(e.unitId)), { units: plan, groups: {} }, data!.usage, Math.random, fresh);
    setPicked(r.picked.map((e) => ({ e, order: optionOrderFor(e.question, shuffleOpts, Math.random) })));
    setShort(r.short);
  }
  function swap(i: number) {
    const cur = picked[i].e;
    const taken = new Set(picked.map((p) => p.e.question.id));
    const alt = data!.entries.find((e) => !taken.has(e.question.id) && e.unitId === cur.unitId);
    if (!alt) return notify('這個次單元已沒有其他題目可換');
    const next = [...picked];
    next[i] = { e: alt, order: optionOrderFor(alt.question, shuffleOpts, Math.random) };
    setPicked(next);
  }
  async function create() {
    if (!title.trim() || title.trim().length > 60 || /^[=+\-@]/.test(title.trim())) return notify('考卷名稱需 1–60 字，且不能以 = + - @ 開頭');
    if (!classIds.length) return notify('至少選一個班級');
    if (!Number.isInteger(scorePer) || scorePer < 1 || scorePer > 100) return notify('每題配分需為 1–100 的整數');
    setBusy(true);
    try {
      const items: ZItem[] = picked.map((p) => ({ questionId: p.e.question.id, unitId: p.e.unitId, version: p.e.version, optionOrder: p.order }));
      const r = await api.createExam({ examId: uuid(), title: title.trim(), score: scorePer, classIds, items, answerMode });
      if (r.csv) download(fileName(title.trim()), r.csv);
      notify(r.csv ? '已建立考卷並下載 CSV' : '已建立平台小考考卷');
      done(r.examId);
    } catch (e: any) { notify(e.message); } finally { setBusy(false); }
  }
  const pickedBy = (u: string) => picked.filter((p) => p.e.unitId === u).length;
  const sourceTabs = platform && (
    <div className="z-tabs z-source" role="group" aria-label="題目來源">
      <button type="button" className={source === 'bank' ? 'active' : ''} aria-pressed={source === 'bank'} onClick={() => setSource('bank')}>從題庫抽題</button>
      <button type="button" className={source === 'import' ? 'active' : ''} aria-pressed={source === 'import'} onClick={() => setSource('import')}>匯入 CSV 題目</button>
    </div>
  );
  if (platform && source === 'import') return <>
    {sourceTabs}
    <ExamImport api={api} classes={data.classes} notify={notify} done={done} download={download} examId={uuid} />
  </>;
  return (
    <>
      {sourceTabs}
      <section className="z-card">
        <h3>1. 勾選出題範圍（次單元）</h3>
        {excludedText && <p className="muted">已自動排除：{excludedText}。</p>}
        <div className="z-range-actions">
          <button type="button" onClick={() => setExpanded(new Set(tree.keys()))}>全部展開</button>
          <button type="button" onClick={() => setExpanded(new Set())}>全部收起</button>
        </div>
        {[...tree].map(([g, us]) => {
          const units = [...us];
          const ids = units.map(([id]) => id);
          const selected = units.filter(([id]) => checked.includes(id));
          const all = selected.length === units.length;
          const open = expanded.has(g);
          return (
            <div className="z-group" key={g}>
              <div className="z-grouphead">
                <label>
                  <input type="checkbox" aria-label={g} checked={all}
                    ref={(el) => { if (el) el.indeterminate = !all && selected.length > 0; }}
                    onChange={(e) => toggle(ids, e.target.checked)} />
                  <b>{g}</b>
                </label>
                <span className="muted">{units.reduce((n, [, info]) => n + info.n, 0)} 題</span>
                {selected.length > 0 && <span className="muted z-group-picked">
                  已選 {selected.length}／{units.length} 個次單元・{selected.reduce((n, [, info]) => n + info.n, 0)} 題
                </span>}
                <button type="button" className="z-group-toggle" aria-expanded={open}
                  aria-label={`${open ? '收起' : '展開'} ${g}`}
                  onClick={() => setExpanded((old) => {
                    const next = new Set(old);
                    if (next.has(g)) next.delete(g);
                    else next.add(g);
                    return next;
                  })}>{open ? '▾' : '▸'}</button>
              </div>
              {open && units.map(([u, info]) => (
                <label className="z-unit" key={u}><input type="checkbox" checked={checked.includes(u)} onChange={(e) => toggle([u], e.target.checked)} /><span>{info.title}</span><span className="muted">{info.n} 題</span></label>
              ))}
            </div>
          );
        })}
      </section>
      <section className="z-card">
        <h3>2. 題數與次單元比例</h3>
        <div className="z-row">
          <label>總題數<input type="number" min={1} max={100} value={mode === 'custom' ? planned : total} disabled={mode === 'custom'} onChange={(e) => setTotal(Math.max(0, Number(e.target.value) || 0))} /></label>
          <label>分配方式<select value={mode} onChange={(e) => { const m = e.target.value as Mode; if (m === 'custom') setCustom(plan); setMode(m); }}>
            <option value="proportional">依各次單元題庫題數比例</option><option value="equal">各次單元平均</option><option value="custom">自訂每個次單元題數</option></select></label>
          <span className="muted">已勾 {sel.length} 個次單元，可出 {available} 題</span>
        </div>
        {sel.length > 0 ? (
          <table className="z-table z-alloc"><thead><tr><th>次單元</th><th>可出題數</th><th>出題數</th><th>比例</th>{picked.length > 0 && <th>已抽到</th>}</tr></thead>
            <tbody>{sel.map((u) => (
              <tr key={u.unitId}><td>{unitInfo.get(u.unitId)!.title}</td><td>{u.n}</td>
                <td>{mode === 'custom' ? <input type="number" min={0} max={u.n} aria-label={unitInfo.get(u.unitId)!.title + ' 題數'} value={custom[u.unitId] ?? 0} onChange={(e) => setCustom({ ...custom, [u.unitId]: Math.max(0, Math.min(u.n, Number(e.target.value) || 0)) })} /> : plan[u.unitId]}</td>
                <td><span className="z-pbar"><i style={{ width: planned ? (plan[u.unitId] / planned) * 100 + '%' : 0 }} /></span>{planned ? Math.round((plan[u.unitId] / planned) * 100) : 0}%</td>
                {picked.length > 0 && <td>{pickedBy(u.unitId)}</td>}</tr>
            ))}
              <tr className="z-sum"><td>合計</td><td>{available}</td><td>{planned}</td><td>100%</td>{picked.length > 0 && <td>{picked.length}</td>}</tr></tbody></table>
        ) : <p className="muted">請先在上面勾選次單元。</p>}
        {mode !== 'custom' && total > available && sel.length > 0 && <p className="z-warn">勾選範圍只有 {available} 題，少於總題數 {total}。</p>}
      </section>
      <section className="z-card">
        <h3>3. 配分與考卷設定</h3>
        <div className="z-row">
          {platform && <label>作答方式<select value={answerMode} onChange={(event) => setAnswerMode(event.target.value as QuizAnswerMode)}>
            <option value="zuvio">Zuvio 匯入</option><option value="platform">平台作答</option>
          </select></label>}
          <label>考卷名稱<input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>每題配分（整數）<input type="number" min={1} max={100} step={1} value={scorePer} onChange={(e) => setScorePer(Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))))} /></label>
          <span className="z-total">總分：{qCount} 題 × {scorePer} 分 ＝ <b>{totalScore}</b> 分</span>
        </div>
        <div className="z-row">
          <label className="z-check"><input type="checkbox" checked={shuffleOpts} onChange={(e) => setShuffleOpts(e.target.checked)} />打亂選項順序</label>
          <label className="z-check"><input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />優先抽較少出過的題目</label>
        </div>
        <div className="z-row"><span>使用班級：</span>{data.classes.map((c) => (
          <label key={c} className="z-check"><input type="checkbox" checked={classIds.includes(c)} onChange={(e) => setClassIds(e.target.checked ? [...classIds, c] : classIds.filter((x) => x !== c))} />{c}</label>
        ))}</div>
        <button className="primary" disabled={!planned} onClick={draw}>抽題{planned ? `（${planned} 題）` : ''}</button>
      </section>
      {picked.length > 0 && (
        <section className="z-card">
          <div className="z-row"><h3 style={{ margin: 0 }}>4. 預覽（{picked.length} 題，每題 {scorePer} 分，總分 {totalScore} 分）</h3><span className="z-sp" />
            <button onClick={draw}>全部重抽</button><button className="primary" disabled={busy} onClick={create}>{answerMode === 'platform' ? '建立考卷' : '建立考卷並下載 CSV'}</button></div>
          {short.length > 0 && <p className="z-warn">題數不足：{short.join('、')}</p>}
          <ol className="z-qs">
            {picked.map(({ e, order }, i) => (
              <li key={e.question.id}>
                <div className="z-qmeta"><span className="z-tag">{e.question.id}</span><span className="z-tag">{e.unitTitle}</span>{data.usage[e.question.id]?.n ? <span className="z-tag">出過 {data.usage[e.question.id].n} 次</span> : null}
                  <span className="z-sp" /><button onClick={() => swap(i)}>換一題</button><button onClick={() => setPicked(picked.filter((_, k) => k !== i))}>刪除</button></div>
                <p>{e.question.text}</p>
                <ol className="z-opts">{order.map((id) => <li key={id} className={id === e.question.answer ? 'z-ans' : ''}>{e.question.options.find((o) => o.id === id)!.text}</li>)}</ol>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

// ---------------- 考卷與場次 ----------------
const isSittingDeletable = (s: Sitting, platform: boolean) =>
  !s.results && !s.pendingCleanup && (!platform || !s.platformState || s.platformState === 'prepared');
const canDeleteExamSummary = (e: ExamSummary) =>
  e.sittings.every((s) => isSittingDeletable(s, e.answerMode === 'platform'));

function Exams({ api, notify, open, setOpen, revision = 0, moodEnabled = true, onManageSitting }: {
  api: ZuvioApi; notify: (m: string) => void; open: string; setOpen: (id: string) => void;
  revision?: number; moodEnabled?: boolean; onManageSitting?: (sitting: Sitting, exam: ExamSummary) => void;
}) {
  const [list, setList] = useState<ExamSummary[]>();
  const [filter, setFilter] = useState<'active' | 'archived'>('active');
  const [confirmDelete, setConfirmDelete] = useState<ExamSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = () => api.listExams(true).then(setList);
  useEffect(() => { reload(); }, [api, revision]);
  if (!list) return <p className="muted">讀取中…</p>;
  if (open) return <ExamDetail api={api} notify={notify} examId={open} revision={revision} moodEnabled={moodEnabled}
    onManageSitting={onManageSitting} back={() => { setOpen(''); reload(); }} />;
  const activeExams = list.filter((e) => !e.archived);
  const archivedExams = list.filter((e) => e.archived);
  const shown = filter === 'active' ? activeExams : archivedExams;
  return (
    <section className="z-card">
      <div className="z-row">
        <h3 style={{ margin: 0 }}>考卷紀錄</h3>
        <span className="z-sp" />
        <button type="button" className={filter === 'active' ? 'primary' : ''} onClick={() => setFilter('active')}>
          進行中（{activeExams.length}）
        </button>
        <button type="button" className={filter === 'archived' ? 'primary' : ''} onClick={() => setFilter('archived')}>
          已封存（{archivedExams.length}）
        </button>
      </div>
      {confirmDelete && (
        <div className="z-warn" role="alertdialog" aria-label="確認刪除未使用考卷" style={{ marginBottom: 12 }}>
          <p style={{ margin: '0 0 8px' }}>
            確定要永久刪除未使用的考卷「<b>{confirmDelete.title}</b>」嗎？
            {confirmDelete.sittings.length > 0
              ? `將一併刪除 ${confirmDelete.sittings.length} 個未公告且無紀錄的場次（影響班級：${[...new Set(confirmDelete.sittings.flatMap((s) => s.classIds))].join('、')}）。`
              : '目前尚無任何場次。'}
          </p>
          <div className="z-row" style={{ margin: 0 }}>
            <button type="button" className="primary" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await api.deleteExam(confirmDelete.id);
                setConfirmDelete(null);
                notify('已刪除未使用考卷');
                await reload();
              } catch (error) {
                notify((error as Error).message);
              } finally {
                setBusy(false);
              }
            }}>確認刪除考卷</button>
            <button type="button" disabled={busy} onClick={() => setConfirmDelete(null)}>取消</button>
          </div>
        </div>
      )}
      {!shown.length && <p className="muted">{filter === 'active' ? '目前沒有進行中的考卷。到「出題」建立第一份。' : '目前沒有已封存的考卷。'}</p>}
      {shown.length > 0 && <table className="z-table"><thead><tr><th>建立日期</th><th>考卷名稱</th><th>題數</th><th>場次</th><th>成績</th><th /></tr></thead>
        <tbody>{shown.map((e) => (
          <tr key={e.id}><td>{new Date(e.createdAt).toLocaleDateString('zh-TW')}</td><td>{e.title}</td><td>{e.count}</td><td>{e.sittings.length}</td><td>{e.sittings.filter((s) => s.results).length}</td>
            <td>
              <div className="z-row" style={{ margin: 0, gap: 6 }}>
                <button type="button" onClick={() => setOpen(e.id)}>開啟</button>
                {e.archived
                  ? <button type="button" disabled={busy} onClick={async () => {
                    setBusy(true);
                    try { await api.archive(e.id, false); notify('已還原考卷'); await reload(); }
                    catch (err) { notify((err as Error).message); }
                    finally { setBusy(false); }
                  }}>還原</button>
                  : <button type="button" disabled={busy} onClick={async () => {
                    if (!confirm(`確定封存「${e.title}」？封存後仍可查看舊報表並隨時還原。`)) return;
                    setBusy(true);
                    try { await api.archive(e.id, true); notify('已封存考卷'); await reload(); }
                    catch (err) { notify((err as Error).message); }
                    finally { setBusy(false); }
                  }}>封存</button>}
                {canDeleteExamSummary(e) && (
                  <button type="button" disabled={busy} onClick={() => setConfirmDelete(e)}>刪除考卷</button>
                )}
              </div>
            </td></tr>
        ))}</tbody></table>}
    </section>
  );
}

type BatchDraftRow = { classId: string; label: string; date: string; durationSeconds: number };

function ExamDetail({ api, notify, examId, back, classScope, sittingScope, className, onChanged, revision = 0, moodEnabled = true, onManageSitting }: {
  api: ZuvioApi; notify: (m: string) => void; examId: string; back: () => void;
  classScope?: string; sittingScope?: string; className?: string; onChanged?: () => void;
  revision?: number; moodEnabled?: boolean; onManageSitting?: (sitting: Sitting, exam: ExamSummary) => void;
}) {
  const [d, setD] = useState<Awaited<ReturnType<ZuvioApi['getExam']>>>();
  const loadImage = useMemo(() => cachedImages((image) => api.examImage(examId, image)), [api, examId]);
  const [newS, setNewS] = useState({ label: '', date: today(), classIds: [] as string[] });
  const [batchDefaults, setBatchDefaults] = useState({ date: today(), durationSeconds: 0 });
  const [batchRows, setBatchRows] = useState<BatchDraftRow[]>([]);
  const [batchRequestId, setBatchRequestId] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [poolInfo, setPoolInfo] = useState<{ classes: string[]; unitClasses?: Record<string, string[]> }>();
  const [addSelection, setAddSelection] = useState<string[]>([]);
  const [confirmSitting, setConfirmSitting] = useState<Sitting | null>(null);
  const [confirmDeleteExam, setConfirmDeleteExam] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState<string>('');
  const [durationSeconds, setDurationSeconds] = useState<number>();
  const reload = () => api.getExam(examId).then((res) => {
    setD(res);
    setBatchDefaults((prev) => prev.durationSeconds ? prev : { ...prev, durationSeconds: res.view.items.length * 30 });
  });
  useEffect(() => { reload(); }, [examId, revision]);
  if (!d) return <p className="muted">讀取中…</p>;
  const platform = d.summary.answerMode === 'platform';
  const sittings = d.summary.sittings.filter((row) => !sittingScope || row.id === sittingScope);
  const effectiveDuration = durationSeconds ?? d.view.items.length * 30;
  const durMins = Math.floor(effectiveDuration / 60);
  const durSecs = effectiveDuration % 60;
  const defaultBatchDur = batchDefaults.durationSeconds || d.view.items.length * 30;
  const batchDefMins = Math.floor(defaultBatchDur / 60);
  const batchDefSecs = defaultBatchDur % 60;
  const nextLabelForClass = (cl: string) => {
    const count = d.summary.sittings.filter((s) => s.classIds.includes(cl)).length + 1;
    return `${cl} 第${count}次`;
  };
  const toggleBatchClass = (cl: string, checked: boolean) => {
    setBatchRequestId('');
    setBatchRows((prev) => checked
      ? (prev.some((r) => r.classId === cl) ? prev : [...prev, { classId: cl, label: nextLabelForClass(cl), date: batchDefaults.date, durationSeconds: defaultBatchDur }])
      : prev.filter((r) => r.classId !== cl));
  };
  const updateBatchRow = (cl: string, patch: Partial<BatchDraftRow>) => {
    setBatchRequestId('');
    setBatchRows((prev) => prev.map((r) => (r.classId === cl ? { ...r, ...patch } : r)));
  };
  const applyBatchDefaults = () => {
    setBatchRequestId('');
    setBatchRows((prev) => prev.map((r) => ({ ...r, date: batchDefaults.date, durationSeconds: defaultBatchDur })));
  };
  async function createBatchSittings() {
    if (!batchRows.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const requestId = batchRequestId || (api.issueBatchToken ? (await api.issueBatchToken(examId)).requestId : uuid());
      if (!batchRequestId) setBatchRequestId(requestId);
      const res = await api.createSittingBatch(examId, {
        requestId,
        items: batchRows.map((r) => ({ ...r, label: r.label.trim() })),
      });
      notify(res.idempotent ? `已載入 ${res.sittings.length} 個場次` : `已批次建立 ${res.sittings.length} 個待公告場次`);
      setBatchRows([]);
      setBatchRequestId('');
      await reload();
      onChanged?.();
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setBatchBusy(false);
    }
  }
  async function openAddClasses() {
    setAddOpen((v) => !v);
    if (!poolInfo && typeof api.pool === 'function') {
      try {
        const p = await api.pool();
        setPoolInfo({ classes: p.classes, unitClasses: p.unitClasses });
      } catch (error) {
        notify((error as Error).message);
      }
    }
  }
  async function submitAddClasses() {
    if (!addSelection.length || busy) return;
    setBusy(true);
    try {
      const res = await api.addExamClasses(examId, addSelection);
      notify(res.added.length ? `已追加班級：${res.added.join('、')}` : '沒有新增班級');
      setAddSelection([]);
      setAddOpen(false);
      await reload();
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function addSitting() {
    if (!newS.label.trim() || !newS.classIds.length) return notify('請填場次名稱並選班級');
    try {
      await api.createSitting(examId, { ...newS, label: newS.label.trim(), ...(platform && durationSeconds !== undefined ? { durationSeconds } : {}) });
    } catch (error) {
      notify((error as Error).message);
      return;
    }
    setNewS({ label: '', date: today(), classIds: [] });
    reload();
  }
  async function cleanupResults(sittingId: string) {
    try {
      await api.deleteResults(examId, sittingId, true);
    } catch (error) {
      notify(error instanceof Error && error.message ? error.message : '清理殘留成績失敗，請重試');
      return;
    }
    reload();
  }
  const hasTestClass = d.classIds.some(isTestClass);
  const hasFormalClass = d.classIds.some((c) => !isTestClass(c));
  const addableClasses = (poolInfo?.classes || []).filter((cl) => !d.classIds.includes(cl));
  const examUnitIds = [...new Set(d.view.items.map((it) => it.unitId))].filter((id) => !isImportUnit(id));
  const deletableExam = !sittingScope && canDeleteExamSummary(d.summary);
  const hasAnyResults = d.summary.sittings.some((s) => s.results);
  return (
    <>
      <div className="z-row">
        <button onClick={back}>{className ? '← ' + className + '的小考' : '← 考卷列表'}</button>
        <span className="z-sp" />
        {!sittingScope && hasAnyResults && (
          <button type="button" onClick={() => setShowReport((v) => !v)}>{showReport ? '收合報表' : '查看本卷報表'}</button>
        )}
        {!sittingScope && (
          d.summary.archived
            ? <button type="button" disabled={busy} onClick={async () => {
              setBusy(true);
              try { await api.archive(examId, false); notify('已還原考卷'); await reload(); }
              catch (err) { notify((err as Error).message); }
              finally { setBusy(false); }
            }}>還原考卷</button>
            : <button type="button" disabled={busy} onClick={async () => {
              if (!confirm(`確定封存「${d.summary.title}」？封存後仍可查看舊報表並隨時還原。`)) return;
              setBusy(true);
              try { await api.archive(examId, true); notify('已封存考卷'); await reload(); }
              catch (err) { notify((err as Error).message); }
              finally { setBusy(false); }
            }}>封存考卷</button>
        )}
        {deletableExam && <button type="button" disabled={busy} onClick={() => setConfirmDeleteExam(true)}>刪除考卷</button>}
        {d.csv ? <button onClick={() => download(fileName(d.summary.title), d.csv!)}>重新下載 CSV</button> : !platform && <span className="z-warn">有 {d.masked} 題已列為正式測驗保留題，不能重新下載</span>}
      </div>
      {confirmDeleteExam && (
        <section className="z-card z-warn" role="alertdialog" aria-label="確認刪除考卷">
          <p style={{ margin: '0 0 8px' }}>
            確定刪除「<b>{d.summary.title}</b>」？
            {d.summary.sittings.length
              ? `將同時移除 ${d.summary.sittings.length} 個尚未公告且無任何紀錄的場次（${d.summary.sittings.map((s) => s.label).join('、')}）。`
              : '此考卷尚無任何場次。'}
          </p>
          <div className="z-row" style={{ margin: 0 }}>
            <button type="button" className="primary" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await api.deleteExam(examId);
                notify('已刪除未使用考卷');
                back();
              } catch (err) {
                notify((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}>確認刪除考卷</button>
            <button type="button" disabled={busy} onClick={() => setConfirmDeleteExam(false)}>取消</button>
          </div>
        </section>
      )}
      <section className="z-card">
        <h3>{d.summary.title}{d.summary.archived ? '（已封存）' : ''}</h3>
        <div className="z-row" style={{ marginTop: 0 }}>
          <span className="muted">{d.view.items.length} 題・每題 {d.view.score} 分・可使用班級：{d.classIds.join('、')}{platform ? '・平台作答' : '・重新下載的檔案與建立時完全相同'}</span>
          {!sittingScope && !d.summary.archived && (
            <button type="button" onClick={() => void openAddClasses()}>{addOpen ? '取消追加班級' : '追加可使用班級'}</button>
          )}
        </div>
        {addOpen && (
          <div className="z-card" style={{ background: '#f8fafc' }}>
            <h4 style={{ marginTop: 0 }}>追加可使用班級</h4>
            <p className="muted" style={{ marginTop: 0 }}>保留既有題目、版本、配分與已建場次；系統會驗證各新增班級是否看得到這份考卷的所有次單元。</p>
            {!poolInfo ? <p className="muted">讀取班級名單…</p>
              : !addableClasses.length ? <p className="muted">目前沒有可追加的其他已發布班級。</p>
              : <>
                <div className="z-row">
                  {addableClasses.map((cl) => {
                    const mixBlocked = platform && ((hasTestClass && !isTestClass(cl)) || (hasFormalClass && isTestClass(cl)));
                    const missingUnits = poolInfo.unitClasses
                      ? examUnitIds.filter((uid) => !poolInfo.unitClasses![uid]?.includes(cl))
                      : [];
                    return (
                      <label key={cl} className="z-check">
                        <input type="checkbox" disabled={mixBlocked} checked={addSelection.includes(cl)}
                          onChange={(e) => setAddSelection(e.target.checked ? [...addSelection, cl] : addSelection.filter((x) => x !== cl))} />
                        <span>{cl}</span>
                        {mixBlocked && <small className="muted">（測試班與正式班須分開）</small>}
                        {!mixBlocked && missingUnits.length > 0 && <small className="z-warn">缺少 {missingUnits.length} 個次單元權限</small>}
                      </label>
                    );
                  })}
                </div>
                <button type="button" className="primary" disabled={!addSelection.length || busy} onClick={() => void submitAddClasses()}>
                  確認追加（{addSelection.length} 班）
                </button>
              </>}
          </div>
        )}
        <h4>場次</h4>
        {confirmSitting && (
          <div className="z-warn" role="alertdialog" aria-label="確認刪除場次" style={{ marginBottom: 10 }}>
            <p style={{ margin: '0 0 8px' }}>
              確定刪除「<b>{confirmSitting.label}</b>」（班級：{confirmSitting.classIds.join('、')}）？
              僅刪除這一個未公告且無使用紀錄的場次；共用考卷與其他班級場次不受影響。
            </p>
            <div className="z-row" style={{ margin: 0 }}>
              <button type="button" className="primary" disabled={busy} onClick={async () => {
                setBusy(true);
                try {
                  await api.deleteSitting(examId, confirmSitting.id);
                  setConfirmSitting(null);
                  notify('已刪除未使用場次');
                  await reload();
                  onChanged?.();
                } catch (err) {
                  notify((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}>確認刪除場次</button>
              <button type="button" disabled={busy} onClick={() => setConfirmSitting(null)}>取消</button>
            </div>
          </div>
        )}
        <table className="z-table z-sittings-table"><thead><tr><th>場次</th><th>日期</th><th>{platform ? '狀態／開考時間' : '開考時間'}</th><th>班級</th><th>成績</th><th /></tr></thead>
          <tbody>{sittings.map((s) => (
            <tr key={s.id}><td>{s.label}</td><td>{s.date}</td>
              <td>
                {platform
                  ? <>
                      <span>{quizStatusLabels[s.platformState || 'prepared']}</span>
                      {s.opensAt && s.platformState === 'announced' && `・${formatOpensAt(s.opensAt)} 自動開放`}
                      {s.startsAt && !['prepared', 'announced'].includes(s.platformState || '') && `・${new Date(s.startsAt).toLocaleString('zh-TW', { hour12: false })}`}
                    </>
                  : <>
                      {s.startsAt ? new Date(s.startsAt).toLocaleString('zh-TW', { hour12: false }) : '未開放'}
                      {' '}
                      <button type="button" onClick={async () => {
                        const cur = new Date(s.startsAt || Date.now());
                        const pad = (n: number) => String(n).padStart(2, '0');
                        const def = `${cur.getFullYear()}-${pad(cur.getMonth() + 1)}-${pad(cur.getDate())}T${pad(cur.getHours())}:${pad(cur.getMinutes())}`;
                        const v = prompt('修改開考時間（YYYY-MM-DDTHH:mm，台北時間）', def);
                        if (!v) return;
                        const ms = Date.parse(v);
                        if (!Number.isFinite(ms)) return notify('時間格式無效');
                        await api.updateSittingStart(examId, s.id, ms);
                        reload();
                      }}>改時間</button>
                    </>}
              </td>
              <td>{classScope || s.classIds.join('、')}</td>
              <td>{s.results ? (platform ? '已批改 ' : '已匯入 ') + s.results.matched + ' 人' : <span className="muted">{platform ? '尚無成績' : '尚未匯入'}</span>}</td>
              <td>{platform
                ? <div className="z-row" style={{ margin: 0, gap: 6 }}>
                    {onManageSitting ? <button type="button" onClick={() => onManageSitting(s, d.summary)}>管理本班場次</button> : '從班級小考管理'}
                    {!sittingScope && !d.summary.archived && isSittingDeletable(s, true) && (
                      <button type="button" disabled={busy} onClick={() => setConfirmSitting(s)}>刪除場次</button>
                    )}
                  </div>
                : <><button onClick={() => setImporting(s.id)}>{s.results ? '重新匯入' : '匯入成績'}</button>
                  {s.results && <button onClick={async () => { if (confirm('刪除這一場的成績？')) { await api.deleteResults(examId, s.id); reload(); onChanged?.(); } }}>刪除成績</button>}
                  {s.pendingCleanup && <button onClick={() => void cleanupResults(s.id)}>清理殘留成績</button>}
                  {!sittingScope && !d.summary.archived && isSittingDeletable(s, false) && (
                    <button type="button" disabled={busy} onClick={() => setConfirmSitting(s)}>刪除場次</button>
                  )}
                  <button onClick={async () => { if (confirm('清除這一場的情緒簽到紀錄？')) { await api.deleteMood(examId, s.id); notify('已清除情緒紀錄'); } }}>刪情緒</button></>}</td></tr>
          ))}</tbody></table>
        {!sittingScope && !d.summary.archived && platform && (
          <div className="z-new">
            <h4 style={{ marginTop: 8 }}>同卷批次建立場次（每班獨立場次，建立後停在待公告）</h4>
            <div className="z-row">
              <span>選取班級：</span>
              {d.classIds.map((cl) => (
                <label key={cl} className="z-check">
                  <input type="checkbox" checked={batchRows.some((r) => r.classId === cl)}
                    onChange={(e) => toggleBatchClass(cl, e.target.checked)} />
                  {cl}
                </label>
              ))}
              <button type="button" onClick={() => {
                setBatchRequestId('');
                setBatchRows(d.classIds.map((cl) => ({ classId: cl, label: nextLabelForClass(cl), date: batchDefaults.date, durationSeconds: defaultBatchDur })));
              }}>全選班級</button>
              {batchRows.length > 0 && <button type="button" onClick={() => { setBatchRequestId(''); setBatchRows([]); }}>清除</button>}
            </div>
            <div className="z-row">
              <label>預設日期<input type="date" value={batchDefaults.date}
                onChange={(e) => setBatchDefaults({ ...batchDefaults, date: e.target.value })} /></label>
              <label>預設限時（分）<input type="number" min="0" max="240" value={batchDefMins}
                onChange={(e) => setBatchDefaults({ ...batchDefaults, durationSeconds: Math.max(0, Math.min(240, Math.floor(Number(e.target.value) || 0))) * 60 + batchDefSecs })} /></label>
              <label>預設限時（秒）<input type="number" min="0" max="59" value={batchDefSecs}
                onChange={(e) => setBatchDefaults({ ...batchDefaults, durationSeconds: batchDefMins * 60 + Math.max(0, Math.min(59, Math.floor(Number(e.target.value) || 0))) })} /></label>
              <span className="muted">{formatQuizDurationText(defaultBatchDur)}</span>
              {batchRows.length > 0 && <button type="button" onClick={applyBatchDefaults}>套用預設到已選班級</button>}
            </div>
            {batchRows.length > 0 && (
              <>
                <table className="z-table" aria-label="批次建場預覽">
                  <thead><tr><th>班級</th><th>場次名稱</th><th>日期</th><th>限時（分）</th><th>限時（秒）</th><th>預覽</th></tr></thead>
                  <tbody>{batchRows.map((row) => {
                    const rm = Math.floor(row.durationSeconds / 60);
                    const rs = row.durationSeconds % 60;
                    return <tr key={row.classId}>
                      <td><b>{row.classId}</b></td>
                      <td><input aria-label={`${row.classId} 場次名稱`} value={row.label} maxLength={40}
                        onChange={(e) => updateBatchRow(row.classId, { label: e.target.value })} /></td>
                      <td><input type="date" aria-label={`${row.classId} 日期`} value={row.date}
                        onChange={(e) => updateBatchRow(row.classId, { date: e.target.value })} /></td>
                      <td><input type="number" min="0" max="240" aria-label={`${row.classId} 限時（分）`} value={rm}
                        onChange={(e) => updateBatchRow(row.classId, { durationSeconds: Math.max(0, Math.min(240, Math.floor(Number(e.target.value) || 0))) * 60 + rs })} /></td>
                      <td><input type="number" min="0" max="59" aria-label={`${row.classId} 限時（秒）`} value={rs}
                        onChange={(e) => updateBatchRow(row.classId, { durationSeconds: rm * 60 + Math.max(0, Math.min(59, Math.floor(Number(e.target.value) || 0))) })} /></td>
                      <td className="muted">{formatQuizDurationText(row.durationSeconds)}</td>
                    </tr>;
                  })}</tbody>
                </table>
                <div className="z-row">
                  <button type="button" className="primary" disabled={batchBusy || batchRows.some((r) => !r.label.trim() || r.durationSeconds < 1)}
                    onClick={() => void createBatchSittings()}>
                    批次建立場次（{batchRows.length} 班）
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {!sittingScope && !d.summary.archived && !platform && <div className="z-row z-new">
          <label>新增場次<input placeholder="例：乙班 第1次" value={newS.label} onChange={(e) => setNewS({ ...newS, label: e.target.value })} /></label>
          <label>日期<input type="date" value={newS.date} onChange={(e) => setNewS({ ...newS, date: e.target.value })} /></label>
          {d.classIds.map((c) => <label key={c} className="z-check"><input type="checkbox" checked={newS.classIds.includes(c)} onChange={(e) => setNewS({ ...newS, classIds: e.target.checked ? [...newS.classIds, c] : newS.classIds.filter((x) => x !== c) })} />{c}</label>)}
          <button onClick={addSitting}>新增</button>
        </div>}
        {!platform && <p className="muted">再考一次時，請在 Zuvio 複製一份新考卷或重新匯入同一個 CSV，不要重新開放舊考卷，以免匯出檔只剩最後一次作答。</p>}
      </section>
      {showReport && !sittingScope && <Report api={api} initial={examId} moodEnabled={moodEnabled} />}
      {importing && <ImportPanel api={api} notify={notify} view={d.view} examId={examId} sitting={d.summary.sittings.find((s) => s.id === importing)!} close={() => { setImporting(''); reload(); onChanged?.(); }} />}
      <section className="z-card">
        <h4>{platform ? '題目（報表順序）' : '題目（依 Zuvio 顯示順序）'}</h4>
        {isImportUnit(d.view.items[0]?.unitId || '')
          ? <ExamPaperPreview title={d.view.title} load={loadImage} shuffled={!d.view.keepQuestionOrder}
            questions={d.view.items.map((it) => ({ id: it.questionId, text: it.text, options: it.options, answer: it.answer, ...(it.scene ? { scene: it.scene } : {}) }))} />
          : <ol className="z-qs">{d.view.items.map((it) => (
          <li key={it.questionId}><div className="z-qmeta"><span className="z-tag">{it.questionId}</span></div><p className="z-text">{it.text}</p>
            <ol className="z-opts">{it.optionOrder.map((id) => <li key={id} className={id === it.answer ? 'z-ans' : ''}>{it.options.find((o) => o.id === id)!.text}</li>)}</ol></li>
        ))}</ol>}
      </section>
    </>
  );
}

function ImportPanel({ api, notify, view, examId, sitting, close }: { api: ZuvioApi; notify: (m: string) => void; view: ZExamView; examId: string; sitting: Sitting; close: () => void }) {
  const [pv, setPv] = useState<ImportPreview>();
  const [err, setErr] = useState('');
  async function useMatrix(m: string[][]) {
    setErr('');
    const parsed = parseZuvioMatrix(m); // 姓名在這一步就丟掉，不會送出
    setPv(await api.previewImport(examId, sitting.id, parsed));
  }
  async function onFile(f?: File) {
    if (!f) return;
    if (f.size > 5_000_000) return setErr('檔案超過 5 MB');
    try { await useMatrix(await readXlsxFirstSheetMatrix(await f.arrayBuffer())); } catch (e: any) { setErr('讀檔失敗：' + e.message); }
  }
  function demoFile(kind: 'ok' | 'wrong') {
    const students = Array.from({ length: 30 }, (_, i) => ({ studentId: 'T' + String(i * 3 + (sitting.classIds[0] === '乙班' ? 2 : sitting.classIds[0] === '丙班' ? 3 : 1)).padStart(3, '0'), name: '示範' + i }));
    students.push({ studentId: 'X999', name: '外班' });
    const m = fakeZuvioExport(view, students, (si, ii) => (si === 3 ? null : (si + ii) % view.items[ii].optionOrder.length), { garble: { item: 0, option: 1 }, titleOverride: kind === 'wrong' ? view.title + '（舊版）' : undefined });
    useMatrix(m);
  }
  return (
    <section className="z-card z-import">
      <div className="z-row"><h3 style={{ margin: 0 }}>匯入成績：{sitting.label}</h3><span className="z-sp" /><button onClick={close}>關閉</button></div>
      <p>在 Zuvio 這份考卷右上角「更多 → 下載數據」，選擇下載的 xlsx。檔案只在這個瀏覽器裡解析，<b>學生姓名不會上傳</b>，原檔也不保存。</p>
      <input type="file" accept=".xlsx" onChange={(e) => onFile(e.target.files?.[0])} />
      {api.sample && <div className="z-row"><button onClick={() => demoFile('ok')}>載入示範成績檔</button><button onClick={() => demoFile('wrong')}>載入「錯的考卷」示範</button></div>}
      {err && <p className="z-err">{err}</p>}
      {pv && (
        <div className="z-preview">
          {pv.blocking.length ? (
            <div className="z-err"><b>不能匯入，請確認是不是選錯檔案：</b><ul>{pv.blocking.slice(0, 12).map((b) => <li key={b}>{b}</li>)}</ul></div>
          ) : <p className="z-ok">考卷比對通過：{view.items.length} 題全部相符{pv.garbled ? `（${pv.garbled} 題有 Zuvio 匯出亂碼，已依選項位置還原）` : ''}。</p>}
          <p>可匯入 <b>{pv.matched}</b> 人。{Object.entries(pv.counts).filter(([, n]) => n).map(([k, n]) => `${COUNT_LABEL[k]} ${n} 人`).join('、') || '沒有異常名單。'}</p>
          {pv.details.length > 0 && <details><summary>未匯入名單（學號已遮碼，只顯示在這個畫面）</summary><ul>{pv.details.map((x, i) => <li key={i}>{x}</li>)}</ul></details>}
          {!pv.blocking.length && <button className="primary" onClick={async () => { await api.confirmImport(examId, sitting.id, pv.previewId); notify('成績已匯入'); close(); }}>{pv.replaces ? '確認匯入（取代這一場原有成績）' : '確認匯入'}</button>}
        </div>
      )}
    </section>
  );
}

// ---------------- 報表 ----------------
export function Report({ api, initial, moodEnabled = true, classScope, sittingScope }: {
  api: ZuvioApi; initial: string; moodEnabled?: boolean; classScope?: string; sittingScope?: string;
}) {
  const [list, setList] = useState<ClassExamSummary[]>([]);
  const [examId, setExamId] = useState(initial);
  const [sel, setSel] = useState<string[]>([]);
  const [cls, setCls] = useState(classScope || '');
  const [threshold, setThreshold] = useState(80);
  const [full, setFull] = useState<FullZuvioReport>();
  const [care, setCare] = useState<CareListEntry[]>([]);
  const [careIncomplete, setCareIncomplete] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [exporting, setExporting] = useState('');
  const [reportError, setReportError] = useState('');

  useEffect(() => {
    let alive = true;
    const request = classScope ? api.listClassExams(classScope) : api.listExams(true);
    request.then((l) => {
      if (!alive) return;
      setList(l);
      const first = initial || l.find((e) => e.sittings.some((s) => s.results))?.id || l[0]?.id || '';
      setExamId(first);
    }).catch((error) => { if (alive) setReportError(error.message); });
    return () => { alive = false; };
  }, [api, initial, classScope]);

  const exam = list.find((e) => e.id === examId);
  const platform = exam?.answerMode === 'platform';
  const availableSittings = (exam?.sittings || []).filter((s) =>
    (moodEnabled || s.results) && (!classScope || s.classIds.includes(classScope)));
  const moodOn = moodEnabled && full?.moodEnabled !== false;
  const analysisOn = moodOn || platform;

  useEffect(() => {
    const firstWithRes = availableSittings.find((s) => s.results);
    const defaultSel = firstWithRes ? [firstWithRes.id] : availableSittings.slice(0, 1).map((s) => s.id);
    setSel(sittingScope ? [sittingScope] : defaultSel);
    setCls(classScope || '');
    setRevealed({});
  }, [examId, list, moodEnabled, classScope, sittingScope]);

  useEffect(() => {
    if (!examId || !sel.length) { setFull(undefined); setCare([]); setCareIncomplete(false); return; }
    let alive = true;
    setReportError('');
    api.fullReport(examId, sel, cls || undefined, threshold).then((result) => { if (alive) setFull(result); })
      .catch((error) => { if (alive) { setFull(undefined); setReportError(error.message); } });
    if (moodEnabled && sel.length === 1) {
      api.careList(examId, sel[0], cls || undefined, threshold).then((r) => {
        if (!alive) return;
        setCare(r.entries);
        setCareIncomplete(Boolean(r.preExamIncomplete));
      }).catch(() => { if (alive) { setCare([]); setCareIncomplete(false); } });
    } else {
      setCare([]);
      setCareIncomplete(false);
    }
    return () => { alive = false; };
  }, [api, examId, sel.join(), cls, threshold, moodEnabled]);

  const classes = [...new Set(availableSittings.filter((s) => sel.includes(s.id)).flatMap((s) => s.classIds))];
  const rep = full?.report;
  const cmp = full?.compare;
  const platformStats = full?.platformStats;
  const largestBin = Math.max(1, ...(platformStats?.bins.map((bin) => bin.count) ?? []));
  const analysis = analysisOn ? full?.analysis : undefined;
  const mood = moodOn ? full?.moodSummary : undefined;
  const preExam = moodOn ? full?.preExamCounts : undefined;
  const preDetail = moodOn ? full?.preExamDetail : undefined;
  const hasResults = (rep?.students ?? 0) > 0;

  const doExport = async (kind: 'itemAnalysis' | 'researchAnon' | 'researchNamed') => {
    if (!examId || !sel.length || exporting || (!moodOn && !(platform && kind === 'itemAnalysis'))) return;
    setExporting(kind);
    try {
      const res = await api.exportCsv(examId, sel, kind, cls || undefined);
      download(res.filename, res.csv);
    } catch (error) {
      setReportError((error as Error).message);
    } finally {
      setExporting('');
    }
  };

  return (
    <>
      <section className="z-card">
        <div className="z-row" style={{ flexWrap: 'wrap', gap: 8 }}>
          {!classScope && <label>考卷<select value={examId} onChange={(e) => setExamId(e.target.value)}>{list.map((e) => <option key={e.id} value={e.id}>{e.title}{(e as ExamSummary).archived ? '（已封存）' : ''}</option>)}</select></label>}
          {!classScope && classes.length > 1 && <label>班級<select value={cls} onChange={(e) => setCls(e.target.value)}><option value="">全部</option>{classes.map((c) => <option key={c}>{c}</option>)}</select></label>}
          {moodOn && (
            <label>高分門檻 (%)<input type="number" min={0} max={100} value={threshold} onChange={(e) => setThreshold(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} style={{ width: 64 }} /></label>
          )}
          <span className="z-sp" />
          {analysisOn && <button type="button" disabled={!sel.length || !!exporting || !hasResults} onClick={() => void doExport('itemAnalysis')}>試題分析 CSV</button>}
          {moodOn && (
            <>
              <button type="button" disabled={!sel.length || !!exporting || !!full?.preExamIncomplete} title={full?.preExamIncomplete ? '考前練習資料不完整，暫停匯出' : undefined} onClick={() => void doExport('researchAnon')}>研究 CSV（去識別）</button>
              <button type="button" disabled={!sel.length || !!exporting || !!full?.preExamIncomplete} title={full?.preExamIncomplete ? '考前練習資料不完整，暫停匯出' : undefined} onClick={() => void doExport('researchNamed')}>研究 CSV（具名・含個資）</button>
            </>
          )}
        </div>
        {reportError && <p className="z-warn" role="alert">{reportError}</p>}
        <div className="z-row"><span>場次：</span>{availableSittings.map((s) => (
          <label key={s.id} className="z-check">
            <input type="checkbox" checked={sel.includes(s.id)} disabled={!!sittingScope && s.id === sittingScope} onChange={(e) => setSel(e.target.checked ? [...sel.slice(0, classScope ? 1 : sel.length), s.id] : sel.filter((x) => x !== s.id))} />
            {s.label}（{s.results ? `${s.results.matched} 人` : '尚無成績'}）
          </label>
        ))}</div>
        <p className="muted">{classScope ? '可勾選同班另一場比較。' : '勾一場＝單場；勾多場＝合併。'}{moodOn ? '未匯入成績場次可先看考前練習覆蓋率與情緒分布；剛好勾兩場時顯示比較。' : '剛好勾兩場時顯示兩場比較。'}</p>
        {moodOn && exam?.source === 'import' && <p className="muted">這份考卷的題目是匯入的，不屬於任何次單元，考前練習一律會顯示未練習，請不要用來判斷學生有沒有準備。</p>}
      </section>

      {rep && (
        <>
          {!hasResults && moodOn && (
            <section className="z-card">
              <p className="muted">本場次尚未匯入 Zuvio 成績（以下顯示考前練習與課前情緒統計；匯入成績後將自動出現試題分析與交叉表）。</p>
            </section>
          )}

          {full?.preExamIncomplete && moodOn && (
            <section className="z-card">
              <p className="z-warn">部分單元作答紀錄超過單次查詢上限，考前練習資料可能不完整（系統未永久定稿）。</p>
            </section>
          )}

          {platform && platformStats && (
            <section className="z-card pq-teacher pq-score-report">
              <h3>成績分布</h3>
              {!!full?.excludedByPresenceCount && (
                <p className="muted" role="status">已排除未到場 {full.excludedByPresenceCount} 人（不計入平均、中位數與完成人數）。</p>
              )}
              <div className="z-metrics">
                <div className="z-metric">平均 <b>{platformStats.mean ?? '—'}</b></div>
                <div className="z-metric">中位數 <b>{platformStats.median ?? '—'}</b></div>
                <div className="z-metric">最高 <b>{platformStats.max ?? '—'}</b></div>
                <div className="z-metric">最低 <b>{platformStats.min ?? '—'}</b></div>
              </div>
              <div className="pq-distribution-scroll">
                <div className="pq-distribution" role="group" aria-label="分數區間成績分布"
                  style={{ '--pq-bins': platformStats.bins.length } as CSSProperties}>
                  {platformStats.bins.map((bin) => (
                    <div key={bin.label} role="group" aria-label={`${bin.label} 分，${bin.count} 人`}>
                      <b aria-hidden="true">{bin.count}</b>
                      <i aria-hidden="true" style={{ height: (bin.count / largestBin) * 105 }} />
                      <span aria-hidden="true" className="pq-score-range">{bin.label}</span>
                    </div>
                  ))}
                </div>
              </div>
              <p className="pq-axis-note">橫軸：原始分數，每 10 分一組（滿分 {platformStats.maxScore} 分）</p>
            </section>
          )}
          {!moodOn && !platform && (
            <section className="z-card">
              <h3>場次摘要（{rep.students} {sel.length > 1 ? '人次' : '人'}）</h3>
              <div className="z-metrics">
                <div className="z-metric"><small>作答人數</small><b>{rep.students} {sel.length > 1 ? '人次' : '人'}</b></div>
              </div>
              <h4>次單元答對率</h4>
              {rep.subunits.map((s) => <div key={s.unitId} className="z-bar"><span>{s.title}</span><i style={{ width: pct(s.rate) }} /><b>{pct(s.rate)}</b></div>)}
              <h4>逐題答對率</h4>
              <table className="z-table">
                <thead><tr><th>題</th><th>題目</th><th>答對率</th>{cmp && <th>兩場比較</th>}</tr></thead>
                <tbody>{rep.questions.map((q, i) => (
                  <tr key={q.questionId}>
                    <td>Q{i + 1}</td>
                    <td className="z-qtext">{q.text}</td>
                    <td>{pct(q.rate)}</td>
                    {cmp && <td>{pct(cmp[i].rateA)} → {pct(cmp[i].rateB)}</td>}
                  </tr>
                ))}</tbody>
              </table>
            </section>
          )}

          {analysisOn && hasResults && analysis && (
            <section className="z-card">
              <h3>甲表：整卷統計與信度（{rep.students} {sel.length > 1 ? '人次' : '人'}）</h3>
              {!!full?.excludedByPresenceCount && (
                <p className="muted" role="status">試題分析（甲表、乙表）含未到場 {full.excludedByPresenceCount} 人；上方成績分布與作答人數已排除未到場 {full.excludedByPresenceCount} 人。</p>
              )}
              {analysis.summary.lowSample && <p className="z-warn">作答人數少於 30 人，統計結果僅供參考。</p>}
              {analysis.summary.kr20Low && <p className="z-warn">KR-20 低於 0.50，整卷內部一致性偏低，請留意乙表異常題。</p>}
              <div className="z-metrics">
                <div className="z-metric"><small>平均數</small><b>{analysis.summary.mean}</b><small>SD {analysis.summary.sd}</small></div>
                <div className="z-metric"><small>最低／最高</small><b>{analysis.summary.min} / {analysis.summary.max}</b><small>{analysis.summary.itemCount} 題</small></div>
                <div className="z-metric"><small>KR-20</small><b>{analysis.summary.kr20 ?? '—'}</b><small>SEM {analysis.summary.sem ?? '—'}</small></div>
                {preExam && (
                  <div className="z-metric"><small>考前練習（平均覆蓋 {preDetail?.avgCoverage ?? 0}%）</small><b>達標 {preExam.passed} · 練過 {preExam.practiced}</b><small>僅看教材 {preExam.infographic_only} · 未練 {preExam.none}</small></div>
                )}
              </div>
              {!platform && <><h4>分數分布</h4>
              {analysis.summary.scoreBins.map((b) => (
                <div key={b.label} className="z-bar"><span>{b.label}</span><i style={{ width: pct(analysis.summary.students ? b.count / analysis.summary.students : 0) }} /><b>{b.count} 人</b></div>
              ))}</>}
              <h4>次單元答對率</h4>
              {rep.subunits.map((s) => <div key={s.unitId} className="z-bar"><span>{s.title}</span><i style={{ width: pct(s.rate) }} /><b>{pct(s.rate)}</b></div>)}
            </section>
          )}

          {moodOn && preDetail && (
            <section className="z-card">
              <h3>考前練習詳細統計（全班平均題目覆蓋率 {preDetail.avgCoverage}%）</h3>
              {!hasResults && preExam && (
                <div className="z-metrics" style={{ marginBottom: 12 }}>
                  <div className="z-metric"><small>考前狀態</small><b>達標 {preExam.passed} · 練過 {preExam.practiced}</b><small>僅看教材 {preExam.infographic_only} · 未練 {preExam.none}</small></div>
                </div>
              )}
              <h4>考前覆蓋率 × 分數表現</h4>
              <table className="z-table">
                <thead><tr><th>考前覆蓋率</th><th>人數</th><th>平均分數 (%)</th></tr></thead>
                <tbody>
                  {preDetail.coverageBands.map((b) => (
                    <tr key={b.label}>
                      <td>{b.label}</td>
                      <td>{b.count}</td>
                      <td>{b.avgPercentage !== null ? `${b.avgPercentage}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {hasResults && (
                <>
                  <h4 style={{ marginTop: 12 }}>逐題：練過 vs 沒練過答對率與鑑別度</h4>
                  <table className="z-table">
                    <thead><tr><th>題</th><th>練過（人數 / 答對率 / D）</th><th>練過且曾答錯（人數 / 答對率）</th><th>沒練過（人數 / 答對率 / D）</th></tr></thead>
                    <tbody>
                      {preDetail.byQuestion.map((q) => (
                        <tr key={q.qid}>
                          <td>{q.label}</td>
                          <td>{q.practicedCount ? `${q.practicedCount} 人 / ${pct(q.practicedAccuracy || 0)} / ${q.practicedD !== null ? q.practicedD.toFixed(2) : '—'}` : '—'}</td>
                          <td>{q.practicedWrongCount ? `${q.practicedWrongCount} 人 / ${pct(q.practicedWrongAccuracy || 0)}` : '—'}</td>
                          <td>{q.unpracticedCount ? `${q.unpracticedCount} 人 / ${pct(q.unpracticedAccuracy || 0)} / ${q.unpracticedD !== null ? q.unpracticedD.toFixed(2) : '—'}` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </section>
          )}

          {mood && mood.totalResponded > 0 && (
            <section className="z-card">
              <h3>考前情緒分布與成績交叉（高分門檻 {mood.threshold}%，填答 {mood.totalResponded} 人）</h3>
              <table className="z-table">
                <thead><tr><th>情緒狀態</th><th>總人數</th><th>≥ {mood.threshold}%</th><th>&lt; {mood.threshold}%</th><th>高分比例</th></tr></thead>
                <tbody>
                  {mood.byScore.map((m) => {
                    const matched = mood.counts[m.code] || 0;
                    return (
                      <tr key={m.code}>
                        <td style={{ color: m.color, fontWeight: 600 }}>{m.label}</td>
                        <td>{matched}</td>
                        <td>{m.highCount}</td>
                        <td>{m.lowCount}</td>
                        <td>{m.total ? pct(m.passRate) : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {mood.shifts && (
                <p className="muted" style={{ marginTop: 8 }}>
                  兩場情緒變化（配對 {mood.shifts.totalPaired} 人）：維持不變 {mood.shifts.unchanged} 人・轉綠（微風） {mood.shifts.toGreen} 人・轉紅／霧 {mood.shifts.toFogOrRed} 人
                </p>
              )}
            </section>
          )}

          {analysisOn && hasResults && analysis && (
            <section className="z-card">
              <h3>乙表：逐題難度、鑑別度、r_pb 與誘答分析</h3>
              <table className="z-table">
                <thead><tr><th>題</th><th>題目</th><th>難度 P</th><th>鑑別度 D</th><th>r_pb</th><th>誘答（高分/低分）</th><th>未答</th><th>異常</th>{cmp && <th>兩場比較</th>}</tr></thead>
                <tbody>{analysis.items.map((it, i) => {
                  const q = rep.questions[i];
                  return (
                    <tr key={it.qid}>
                      <td>{it.label}</td>
                      <td className="z-qtext">{q?.text || it.qid}</td>
                      <td><b>{it.p.toFixed(2)}</b></td>
                      <td>{it.d.toFixed(2)}</td>
                      <td>{it.rpb.toFixed(2)}</td>
                      <td>{it.distractors.map((d) => (
                        <span key={d.option} className={'z-opt' + (d.isKey ? ' z-ans' : '')}>
                          {d.option}:{d.total}({d.high}/{d.low})
                        </span>
                      ))}</td>
                      <td>{it.blank}</td>
                      <td>{it.flags.length ? <span className="z-warn">{it.flags.join('、')}</span> : '—'}</td>
                      {cmp && <td>{pct(cmp[i].rateA)} → {pct(cmp[i].rateB)}<br /><small>錯→對 {cmp[i].wrongToRight}・對→錯 {cmp[i].rightToWrong}</small></td>}
                    </tr>
                  );
                })}</tbody>
              </table>
            </section>
          )}

          {mood && mood.totalResponded > 0 && hasResults && (
            <section className="z-card">
              <h4>逐題答對率 × 情緒狀態</h4>
              <table className="z-table">
                <thead><tr><th>題</th>{MOOD_STATES.map((m) => <th key={m.code} style={{ color: m.color }}>{m.label.split('（')[0]}</th>)}</tr></thead>
                <tbody>
                  {mood.byQuestion.map((row) => (
                    <tr key={row.qid}>
                      <td>{row.label}</td>
                      {MOOD_STATES.map((m) => {
                        const st = row.stats[m.code];
                        return <td key={m.code}>{st.count ? `${pct(st.accuracy || 0)} (${st.count})` : '—'}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {moodOn && sel.length === 1 && (
            <section className="z-card">
              <h3>關懷名單（僅教師可見 · {care.length} 人）</h3>
              {(careIncomplete || full?.preExamIncomplete) && (
                <p className="z-warn">部分單元作答紀錄超過單次查詢上限，考前練習資料不完整，未讀到者暫不判為確定未練。</p>
              )}
              {!care.length ? <p className="muted">本場次無符合條件的關懷對象。</p> : (
                <table className="z-table">
                  <thead><tr><th>姓名（點擊顯示）</th><th>班級</th><th>成績</th><th>情緒</th><th>考前狀態 / 覆蓋率</th><th>練習分類</th><th>觸發原因</th></tr></thead>
                  <tbody>
                    {care.map((c) => {
                      const show = !!revealed[c.uid];
                      const prepText = c.preExamIncomplete && c.preExamCoverage === 0 && c.preExamStatus === 'none'
                        ? '資料不完整'
                        : `${c.preExamStatus}（${c.preExamCoverage}%）`;
                      return (
                        <tr key={c.uid}>
                          <td>
                            <button type="button" className="z-care-btn" onClick={() => setRevealed((old) => ({ ...old, [c.uid]: !old[c.uid] }))}>
                              {show ? `${c.name} (${c.studentId})` : c.maskedName}
                            </button>
                          </td>
                          <td>{c.classId}</td>
                          <td>{c.score !== null ? `${c.score}${c.percentage !== null ? ` (${c.percentage}%)` : ''}` : '缺考'}</td>
                          <td>{c.mood ? MOOD_STATES.find((m) => m.code === c.mood)?.label.split('（')[0] : '未填'}</td>
                          <td>{prepText}</td>
                          <td>{c.practiceGroup || '—'}</td>
                          <td>{[...c.tags, ...c.streakNotes].join('、')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}
