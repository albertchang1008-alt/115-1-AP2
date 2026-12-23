import { registerPendingSync, useAutoUpdateWhitelist, useUpdateProtection } from './updateActivity';
import { ANSWER_INTEGRITY, integrityApplies, classifyAttemptIntegrity } from '../shared/answerIntegrity';
import { useLeaveTracking, LeaveTrackingNotice } from './LeaveTracking';
import { featureEnabled, withoutDisabledActivities } from '../shared/features';
import { researchBridge } from './ResearchBridge';
import { ReflectionPage } from './ReflectionPage';
import { AssignmentPage } from './AssignmentPage';
import { storageUploader } from './assignmentUpload';
import { StudentAssessments } from './Assessments';
import { MixedScopeCard, MixedPractice } from './MixedPractice';
import { selectPracticeRows } from '../shared/practice';
import { Flashcards, UnitWrongPractice } from './PracticeModes';
import { QuestionImage, Explanations, ExplanationText } from './QuestionContent';
import { AnswerReviewCard, YourAnswerLine } from './AnswerReview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  BookOpen,
  Play,
  RotateCcw,
  Clock,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleDashed,
  AlertCircle,
  Lock,
  Eye,
  Settings2,
  X,
  Youtube as YoutubeIcon,
  Image as ImageIcon,
  ExternalLink,
  ListChecks,
  Upload,
} from 'lucide-react';
import {
  Course,
  Unit,
  Question,
  Progress,
  Mode,
  Attempt,
  ExplanationResearchEvent,
  emptyProgress,
  completion,
  complete,
  unitCompletion,
  unitVisibility,
  phases,
  modes,
  studentPhaseLabel,
  grade,
  shuffle,
  wrongEntries,
  wrongGroups,
  Chapter,
  chaptersOf,
  orderedChapters,
  chapterName,
  chapterCompletion,
  chapterActivityKey,
  parseCourseTime,
  isReviewUnit,
  isOverdue,
  drawReviewQuestions,
  isExamOnlyClass,
  isRequiredActivity,
  summarizeUnit,
  UnitProgressSummary,
  itemStatusForCategory,
} from '../shared/model';
import { API, cachedBank, enqueue, dequeue, pending, sampleProgress } from './service';
import { Youtube, HtmlMaterial } from './Player';
import { parseStudentRoute } from './studentRoute';
import { QuizEntry } from './PlatformQuizStudent';
import { RxHomeCard } from './Prescription';
import { MakeupInbox } from './ExamCenterStudent';
import ThemePicker from './ThemePicker';
import FontSizePicker from './FontSizePicker';
type Props = {
  api: API;
  course: Course;
  uid: string;
  preview?: boolean;
  classLabel?: string;
  initialUnit?: string;
  initialActivity?: string;
  sim?: string;
  notify: (s: string) => void;
};
export default function Student({
  api,
  course: fullCourse,
  uid,
  preview = false,
  classLabel = '',
  initialUnit,
  initialActivity,
  sim = 'none',
  notify,
}: Props) {
  // 作業上傳關閉時，作業活動不顯示也不計完成度；fullCourse 只用來辨認「直接開啟未開放的作業」。
  const course = useMemo(() => withoutDisabledActivities(fullCourse, fullCourse.features), [fullCourse]);
  const [progressLoad, setProgressLoad] = useState({ ready: false, error: '', retry: 0 });
  const [progress, setProgress] = useState<Progress>(emptyProgress()),
    [unitId, setUnitId] = useState(initialUnit || ''),
    [activityId, setActivityId] = useState(initialActivity || ''),
    [questions, setQuestions] = useState<Question[]>([]),
    [mode, setMode] = useState<Mode>('quiz'),
    [taking, setTaking] = useState(false),
    [quizRun, setQuizRun] = useState(0),
    [mixedIds, setMixedIds] = useState<string[] | null>(null),
    [full, setFull] = useState(true),
    [busy, setBusy] = useState(false),
    [history, setHistory] = useState<Attempt[]>([]),
    [next, setNext] = useState<any>(null),
    [historyOpen, setHistoryOpen] = useState(false),
    [archiveOpen, setArchiveOpen] = useState(false),
    [outstandingAll, setOutstandingAll] = useState(false),
    [exitRequested, setExitRequested] = useState(false),
    [tab, setTab] = useState<'pre' | 'class' | 'post' | 'practice'>('pre'),
    [focusUnitId, setFocusUnitId] = useState(''),
    [queueCount, setQueueCount] = useState(preview ? 0 : pending(uid).length);
  useEffect(() => {
    if (!unitId || course.units.some(u => u.id === unitId)) return;
    setUnitId('');
    setActivityId('');
    setTaking(false);
    setQuestions([]);
    setMixedIds(null);
    location.hash = `#/course/${encodeURIComponent(course.id)}`;
    notify('教師已調整單元開放，請依目前課堂進度繼續。');
  }, [course.units, unitId]);
  const pRef = useRef(progress);
  const takingRef = useRef(taking);
  pRef.current = progress;
  takingRef.current = taking;
  const unit = course.units.find((u) => u.id === unitId);
  const researchQueue = useRef<ReturnType<typeof researchBridge> | null>(null);
  const volatileAttemptsRef = useRef<Map<string, Attempt>>(new Map());
  const researchNotify = useRef(notify);
  researchNotify.current = notify;
  useEffect(() => {
    if (preview || api.preview || !unit?.bankVersion || unit.research?.enabled === false) return;
    const reported = new Set<string>();
    const bridge = researchBridge(api, { uid, courseId: course.id, unitId: unit.id, version: unit.bankVersion }, (permanent = false, held = false) => {
      const kind = held ? 'held' : permanent ? 'permanent' : 'temporary';
      if (!reported.has(kind)) researchNotify.current(held
        ? '研究資料已暫存在這台裝置；請重新登入後再開啟活動，資料會自動送出。'
        : permanent
          ? '研究資料遭伺服器拒絕，已停止重送；請重新開啟活動或聯絡教師。'
          : '研究資料暫時無法同步，請保持此頁開啟並連線。');
      reported.add(kind);
    });
    researchQueue.current = bridge;
    return () => { researchQueue.current = null; bridge.close(); };
  }, [api, preview, uid, course.id, unit?.id, unit?.bankVersion, unit?.research?.enabled]);
  const selectedChapterName = unit ? chapterName(unit) : '';
  const chapter = selectedChapterName ? chaptersOf(course)[selectedChapterName] : undefined;
  const chapterUnits = selectedChapterName ? course.units.filter((u) => chapterName(u) === selectedChapterName) : [];
  const activity = chapter?.activities.find((a) => a.id === activityId);
  const closedAssignment = !activity && activityId ? chaptersOf(fullCourse)[selectedChapterName]?.activities.find((a) => a.id === activityId && a.type === 'assignment') : undefined;
  // 關閉作業後沒有任何活動與題庫的單元，不放在首頁，也不會被當成已完成。
  const hasContent = ({ name, chapter, units }: ReturnType<typeof orderedChapters>[number]) =>
    chapter.activities.length > 0 || units.some((u) => !!u.bankVersion) || !chaptersOf(fullCourse)[name]?.activities.length;
  useAutoUpdateWhitelist(!preview && !api.preview && !activityId && !activity && !taking, course.id);
  const ratio = completion(course, progress);
  const currentUnits = course.units.filter((u) => unitVisibility(u) === 'current');
  const archivedUnits = course.units.filter((u) => unitVisibility(u) === 'archived');
  const currentChapters = orderedChapters(course).filter(({ units }) => units.some((u) => unitVisibility(u) === 'current')).filter(hasContent);
  const examOnly = !!course.enrollmentClassId && isExamOnlyClass(course, course.enrollmentClassId);
  const archivedChapters = orderedChapters(course).filter(({ units }) => units.length > 0 && units.every((u) => unitVisibility(u) === 'archived')).filter(hasContent);
  const chapterProgress = currentChapters.map(({ name, chapter, units }) => ({ name, chapter, units, summary: summarizeUnit({ ...chapter, id: name, bankVersion: '', categories: units, activityOwnerKey: `chapter:${name}` } as any, progress) }));
  const requiredProgress = chapterProgress.filter((x) => x.chapter.required);
  const optionalProgress = chapterProgress.filter((x) => !x.chapter.required);
  const todoItems = requiredProgress.filter((x) => x.summary.state !== 'locked').flatMap((x) => x.summary.requiredItems.filter((item) => item.status !== 'done').map((item) => ({ ...item, chapter: x })));
  const overdueItems = todoItems.filter((item) => item.chapter.summary.state === 'overdue');
  const soonItems = todoItems.filter((item) => item.chapter.summary.daysLeft !== undefined && item.chapter.summary.daysLeft! >= 0 && item.chapter.summary.daysLeft! <= 7);
  const route = (path = '') => {
    if (preview) {
      if (!path) { setUnitId(''); setActivityId(''); setFocusUnitId(''); setTaking(false); return; }
      const parsed = parseStudentRoute(`#/course/${encodeURIComponent(course.id)}${path}`, course.id);
      if (!parsed) return;
      if (parsed.kind === 'mixed') { setUnitId(''); setActivityId(`__mixed_${parsed.practiceMode || 'quiz'}_${parsed.count}`); setFocusUnitId(''); setTaking(false); return; }
      if (parsed.kind === 'home') { setUnitId(''); setActivityId(''); setFocusUnitId(''); setTaking(false); return; }
      const nextUnit = course.units.find((u) => u.id === parsed.unitId);
      if (!nextUnit) return;
      setUnitId(nextUnit.id);
      setActivityId(parsed.kind === 'activity' ? parsed.activityId : parsed.kind === 'wrongcards' ? '__wrongcards' : '');
      if (parsed.kind === 'unit') {
        const nextChapterName = chapterName(nextUnit);
        setTab(resolveUnitTab(chaptersOf(course)[nextChapterName], pRef.current, `chapter:${nextChapterName}`, parsed.tab));
        setFocusUnitId(parsed.focus || '');
      } else {
        setFocusUnitId('');
      }
      if (!['quiz', 'flashcard'].includes(parsed.kind)) setTaking(false);
      return;
    }
    location.hash = `#/course/${encodeURIComponent(course.id)}${path}`;
  };
  useEffect(() => {
    if (preview) return;
    const read = () => {
      const parsed = parseStudentRoute(location.hash, course.id);
      if (!parsed) { if (location.hash) { route(); notify('此單元目前未開放'); } return; }
      if (takingRef.current && !['quiz', 'flashcard'].includes(parsed.kind)) { setExitRequested(true); return; }
      if (parsed.kind === 'home') { setUnitId(''); setActivityId(''); setFocusUnitId(''); setTaking(false); return; }
      if (parsed.kind === 'mixed') { setUnitId(''); setActivityId(`__mixed_${parsed.practiceMode || 'quiz'}_${parsed.count}`); setFocusUnitId(''); setTaking(false); return; }
      const nextUnit = parsed.unitId;
      const nextActivity = parsed.kind === 'activity' ? parsed.activityId : parsed.kind === 'wrongcards' ? '__wrongcards' : '';
      const allowed = course.units.find((u) => u.id === nextUnit);
      if (!allowed) { route(); notify('此單元目前未開放'); return; }
      if (isReviewUnit(allowed) && (parsed.kind === 'flashcard' || (parsed.kind === 'quiz' && parsed.mode === 'draw'))) { route(`/unit/${encodeURIComponent(allowed.id)}?tab=practice`); return; }
      setUnitId(nextUnit);
      setActivityId(nextActivity);
      if (parsed.kind === 'unit') {
        const nextChapterName = chapterName(allowed);
        setTab(resolveUnitTab(chaptersOf(course)[nextChapterName], pRef.current, `chapter:${nextChapterName}`, parsed.tab));
        setFocusUnitId(parsed.focus || '');
      } else {
        setFocusUnitId('');
      }
      if (parsed.kind === 'quiz') void start('quiz', parsed.mode === 'draw' ? parsed.count : undefined, allowed);
      else if (parsed.kind === 'flashcard') void start('flashcard', undefined, allowed);
      // 作答路由由 start() 載入題庫後開啟；不要讓 hashchange 把剛開啟的全螢幕作答關掉。
      if (!['quiz', 'flashcard'].includes(parsed.kind)) setTaking(false);
    };
    if (!location.hash) route();
    read();
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, [course.id, preview]);
  useEffect(() => {
    let active = true;
    setProgressLoad(s => ({ ...s, ready: false, error: '' }));
    api
      .call<Progress>('getProgress', { courseId: course.id })
      .then((p) => {
        if (!active) return;
        if (preview && sim !== 'none') {
          p = sampleProgress(course, sim);
        }
        if (preview) void api.call('setPreviewProgress', { progress: p });
        setProgress(p);
        if (!preview) {
          const parsed = parseStudentRoute(location.hash, course.id);
          const targetUnit = parsed?.kind === 'unit' ? course.units.find((u) => u.id === parsed.unitId) : undefined;
          const targetChapter = targetUnit ? chaptersOf(course)[chapterName(targetUnit)] : undefined;
          if (parsed?.kind === 'unit' && targetUnit && targetChapter && (!parsed.tab || (parsed.tab !== 'practice' && !targetChapter.activities.some((a) => a.phase === tabPhase(parsed.tab!))))) {
            setTab(resolveUnitTab(targetChapter, p, `chapter:${chapterName(targetUnit)}`, parsed.tab));
          }
        }
        setProgressLoad(s => ({ ...s, ready: true, error: '' }));
      })
      .catch((e) => { if (active) { setProgressLoad(s => ({ ...s, error: e.message })); notify(e.message); } });
    return () => {
      active = false;
    };
  }, [api, course.id, sim, progressLoad.retry]);
  useEffect(() => {
    if (tab !== 'practice' || !focusUnitId) return;
    const row = document.getElementById(`practice-${focusUnitId}`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add('focus-pulse');
    const timer = setTimeout(() => row.classList.remove('focus-pulse'), 2000);
    return () => clearTimeout(timer);
  }, [tab, unitId, course.id, focusUnitId]);
  async function flushPendingAttempts(silent = false) {
    if (preview) return true;
    let saved = 0;
    const errors = new Map<string, number>();
    for (const a of pending(uid)) {
      if (a.courseId !== course.id) continue;
      try {
        const r = await api.call('submitAttempt', { attempt: a });
        try { dequeue(uid, a.id); } catch {}
        volatileAttemptsRef.current.delete(a.id);
        setProgress(r.progress);
        saved++;
      } catch (e) {
        const msg = (e as Error).message || '未知錯誤';
        errors.set(msg, (errors.get(msg) || 0) + 1);
      }
    }
    for (const a of [...volatileAttemptsRef.current.values()]) {
      if (a.courseId !== course.id) continue;
      try {
        const r = await api.call('submitAttempt', { attempt: a });
        volatileAttemptsRef.current.delete(a.id);
        try { dequeue(uid, a.id); } catch {}
        setProgress(r.progress);
        saved++;
      } catch (e) {
        const msg = (e as Error).message || '未知錯誤';
        errors.set(msg, (errors.get(msg) || 0) + 1);
        try {
          enqueue(uid, a);
          if (pending(uid).some((x) => x.id === a.id)) {
            volatileAttemptsRef.current.delete(a.id);
          }
        } catch {
          /* 無法寫入 localStorage，留在記憶體等待下次連線或由更新前檢查阻擋 */
        }
      }
    }
    const remaining = pending(uid);
    setQueueCount(remaining.length + volatileAttemptsRef.current.size);
    if (!silent && (saved > 0 || errors.size > 0)) {
      const failed = [...errors.values()].reduce((n, v) => n + v, 0);
      notify(failed
        ? `已保存 ${saved} 組；${failed} 組未能保存：${[...errors].map(([m, n]) => `${m}（${n} 組）`).join('；')}`
        : `待同步紀錄已保存（${saved} 組）`);
    }
    return volatileAttemptsRef.current.size === 0;
  }
  const flushPendingRef = useRef(flushPendingAttempts);
  flushPendingRef.current = flushPendingAttempts;
  useEffect(() => {
    if (preview || api.preview) return;
    return registerPendingSync(() => flushPendingRef.current(true));
  }, [preview, api, course.id, uid]);
  async function sync() {
    if (preview) return;
    setBusy(true);
    try {
      // 逐筆送出；某一筆被拒時不再中斷整批（以前第一筆失敗會卡住後面所有紀錄）。
      // 被拒的紀錄保留在本機佇列、不刪除，並顯示伺服器給的原因，方便回報。
      await flushPendingAttempts(false);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setQueueCount(pending(uid).length);
      setBusy(false);
    }
  }
  async function loadHistory(more = false) {
    setBusy(true);
    try {
      const r = await api.call('getHistory', {
        courseId: course.id,
        ...(more ? { after: next } : {}),
      });
      setHistory(more ? [...history, ...r.rows] : r.rows);
      setNext(r.next);
      setHistoryOpen(true);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function start(m: Mode, practiceCount?: number, target = unit) {
    if (!target?.bankVersion) {
      notify('此單元尚未發布題庫');
      return;
    }
    setBusy(true);
    try {
      let qs = await cachedBank(api, course.id, target.id, target.bankVersion);
      if (isReviewUnit(target)) {
        const attemptedIds = new Set(Object.keys(progress.attempted?.[target.id] || {}));
        qs = drawReviewQuestions(qs, target.review!.allocation, attemptedIds);
      } else if (practiceCount) {
        // 抽題練習：不計分、不計完成度。已考過的題目自然排到後面（仿 v1.9），不是每次重置重洗。
        qs = selectPracticeRows(qs.map(q=>({q,unit:target})),progress,'quiz',practiceCount).map(r=>r.q);
      } else if (m === 'flashcard') {
        const groups = wrongGroups(wrongEntries(progress, target.id, target.bankVersion, target));
        qs = [...shuffle(qs.filter(q => groups.today[q.id])), ...shuffle(qs.filter(q => groups.due[q.id])), ...shuffle(qs.filter(q => !groups.today[q.id] && !groups.due[q.id]))];
      } else {
        qs = shuffle(qs); // 完整測驗：出全部題目，只洗牌不減量
      }
      if (!qs.length) {
        notify('題庫沒有可用題目');
        return;
      }
      setFull(isReviewUnit(target) || !practiceCount);
      qs = qs.map((q) => ({ ...q, options: shuffle(q.options) }));
      setQuestions(qs);
      setMode(m);
      setTaking(true);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit(a: Attempt) {
    if (!preview) {
      try {
        enqueue(uid, a);
        if (!pending(uid).some((x) => x.id === a.id)) throw new Error('localStorage read-back missing');
        volatileAttemptsRef.current.delete(a.id);
      } catch {
        volatileAttemptsRef.current.set(a.id, a);
      }
    }
    try {
      const r = await api.call('submitAttempt', { attempt: a });
      if (!preview) {
        volatileAttemptsRef.current.delete(a.id);
        try { dequeue(uid, a.id); } catch {}
      }
      setProgress(r.progress);
      setQueueCount(preview ? 0 : pending(uid).length + volatileAttemptsRef.current.size);
      if (r.attempt) { a.answers = r.attempt.answers; a.score = r.attempt.score; delete a.integrity; if (r.attempt.integrity) a.integrity = r.attempt.integrity; }
      const summary = r.wrongSummary;
      const detail = summary && (summary.removed || summary.todayCorrect) ? `・移除錯題 ${summary.removed} 題・今天已答對 ${summary.todayCorrect} 題（明天以後再答對就會移除）` : '';
      return (preview ? '預覽已完成，不會寫入正式紀錄' : a.integrity === 'left-screen' ? '已保存；本次不列入最高有效分數與達標' : '已保存，完成度已更新') + detail;
    } catch (e) {
      setQueueCount(preview ? 0 : pending(uid).length + volatileAttemptsRef.current.size);
      throw e;
    }
  }
  async function saveActivity(position: number, completed: boolean) {
    if (!unit || !chapter || !activity) return;
    const key = chapterActivityKey(selectedChapterName, activity.id);
    const old = pRef.current.activities[key];
    const done = completed || old?.completed || false;
    try {
      if (activity.tracking !== 'interactive') await api.call('saveActivity', {
        courseId: course.id,
        unitId: unit.id,
        chapterName: selectedChapterName,
        activityId: activity.id,
        position,
        completed: done,
      });
      setProgress((p) => ({
        ...p,
        activities: {
          ...p.activities,
          [key]: { position, completed: done, updatedAt: Date.now() },
        },
      }));
    } catch (e) {
      notify('參與紀錄未同步：' + (e as Error).message);
    }
  }
  async function saveResearch(events: ExplanationResearchEvent[]) {
    if (preview || !unit || unit.research?.enabled === false || !events.length) return;
    await researchQueue.current?.enqueue(events);
  }
  if (activityId.startsWith('__mixed_')) return <><StudentSettings /><MixedPractice key={activityId} api={api} course={course} progress={progress} uid={uid} selectedIds={mixedIds} mode={activityId.split('_')[3] as any} count={Number(activityId.split('_')[4])} onProgress={setProgress} onBack={() => route()} /></>;
  if (unit && activityId === '__wrongcards') return <><StudentSettings /><UnitWrongPractice api={api} course={course} unit={unit} progress={progress} onProgress={setProgress} onBack={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=practice`)} /></>;
  if (closedAssignment && unit)
    return <><StudentSettings /><main className="assignment-page"><header className="sectionhead"><div><span className="eyebrow">作業上傳</span><h1>{closedAssignment.title}</h1></div></header><p role="status">老師目前沒有開放作業上傳</p><button onClick={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=${phaseTab(closedAssignment.phase)}`)}>返回單元</button></main></>;
  // 等待雲端進度，避免直接重整活動路由時播放器先用 0 秒建立。
  if (activity && unit && chapter && !progressLoad.ready)
    return <><StudentSettings /><main><p role={progressLoad.error ? 'alert' : 'status'}>{progressLoad.error ? '無法載入學習紀錄，請重試。' : '正在載入學習紀錄…'}</p>{progressLoad.error && <button onClick={() => setProgressLoad(s => ({ ...s, retry: s.retry + 1 }))}>重新載入</button>}<button onClick={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=${phaseTab(activity.phase)}`)}>返回單元</button></main></>;
  if (activity?.type === 'reflection' && unit && chapter)
    return <><StudentSettings /><ReflectionPage key={course.id + selectedChapterName + activity.id} course={course} chapterId={selectedChapterName} dueAt={chapter.dueAt} activity={activity} api={preview ? { ...api, preview: true } : api} uid={uid} onProgress={setProgress} onBack={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=${phaseTab(activity.phase)}`)} /></>;
  if (activity?.type === 'assignment' && unit && chapter)
    return <><StudentSettings /><AssignmentPage key={course.id + selectedChapterName + activity.id} course={course} chapterId={selectedChapterName} activity={activity} api={preview ? { ...api, preview: true } : api} uid={uid} uploader={storageUploader} onProgress={setProgress} onBack={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=${phaseTab(activity.phase)}`)} /></>;
  if (activity && unit && chapter)
    return <><StudentSettings /><ReadingPage course={course} unit={unit} chapterName={selectedChapterName} activity={activity} api={api} uid={uid} progress={progress} onSave={saveActivity} onBack={() => route(`/unit/${encodeURIComponent(unit.id)}?tab=${phaseTab(activity.phase)}`)} /></>;
  if (taking && unit && mode === 'flashcard') return <><StudentSettings /><Flashcards api={api} courseId={course.id} rows={questions.map(q => ({q,unit}))} onBack={() => {setTaking(false);route(`/unit/${encodeURIComponent(unit.id)}?tab=practice`);}} onPractice={() => {setTaking(false);route(`/unit/${encodeURIComponent(unit.id)}/quiz?mode=draw&n=10`);void start('quiz',10,unit);}} /></>;
  if (taking && unit)
    return (<><StudentSettings /><Quiz key={quizRun}
        questions={questions}
        full={full}
        mode={mode}
        course={course}
        unit={unit}
        onSubmit={submit} onRetry={async () => { await start(mode, full ? undefined : questions.length, unit); setQuizRun(n => n + 1); }}
        researchEnabled={unit.research?.enabled !== false}
        onResearch={saveResearch}
        forceLeave={exitRequested}
        onClose={() => { setTaking(false); setExitRequested(false); if (/\/(quiz|flashcard)(?:\?|$)/.test(location.hash)) route(`/unit/${encodeURIComponent(unit.id)}?tab=practice`); else setTimeout(() => dispatchEvent(new HashChangeEvent('hashchange')), 0); }}
      /></>);
  return (
    <div className="student">
      {!preview && !unit && !activityId && course.enrollmentClassId && featureEnabled(course, 'zuvioExams') &&
        <><MakeupInbox courseId={course.id} />
        <QuizEntry api={api} courseId={course.id} classId={course.enrollmentClassId} moodEnabled={featureEnabled(course, 'zuvioMood')} prescriptionEnabled={featureEnabled(course, 'prescription')} />
        {featureEnabled(course, 'prescription') && <RxHomeCard key={JSON.stringify([uid, course.id])} api={api} courseId={course.id} />}</>}
      {!unit && <><div className="prefs-bar student-guide-prefs"><ThemePicker /><FontSizePicker /><a className="button" href="./guide/index.html" target="_blank" rel="noopener">？使用說明</a></div>{!preview && !examOnly && <FirstUseTips courseId={course.id} uid={uid} />}</>}
      <div className="student-top">
        <span className="eyebrow">LEARNING SPACE</span>
        <span>
          {course.term} / {classLabel}
        </span>
      </div>
      <header className="pageheading">
        <div>
          <h1>{chapter ? chapter.title : course.title}</h1>
          <p>{chapter ? chapter.description : course.description}</p>
        </div>
        <div className="actions">
          <button onClick={() => loadHistory()} disabled={busy}>
            <Clock size={17} />
            學習紀錄
          </button>
          <StudentSettings inline />
        </div>
      </header>
      {queueCount > 0 && (
        <div className="notice warning">
          {queueCount} 組作答待同步，尚未列入雲端完成度。
          <button disabled={busy} onClick={sync}>
            重新同步
          </button>
        </div>
      )}
      {!unit && featureEnabled(course, 'assessments') && <StudentAssessments api={api} course={course} />}
      {course.studentNotice && <div className="notice">{course.studentNotice}</div>}
      {!unit ? (
        <>
          {!examOnly && <section className="todo-strip" aria-label="學習待辦">
            {!!overdueItems.length && <button className="todo-overdue" onClick={() => setOutstandingAll(true)}>已逾期 {overdueItems.length} 項</button>}
            {!!soonItems.length && <button className="todo-soon" onClick={() => setOutstandingAll(true)}>7 天內到期 {soonItems.length} 項</button>}
            <span>必做單元完成 {requiredProgress.filter((x) => x.summary.state === 'done').length} / {requiredProgress.filter((x) => x.summary.state !== 'locked').length}</span>
            <button onClick={() => setOutstandingAll((x) => !x)}>查看全部待辦</button>
          </section>}
          {outstandingAll && <section className="panel todo-list"><h2>待辦</h2>{todoItems.length ? <ul>{todoItems.map((item) => <li key={`${item.chapter.name}_${item.kind}_${item.id}`}><button onClick={() => route(itemRoute(item.chapter.units[0].id, item))}>{item.chapter.chapter.title}｜{item.kind === 'category' ? '還沒達標：' : '還沒完成：'}{item.title}</button></li>)}</ul> : <p>目前沒有待辦</p>}</section>}
          {currentUnits.some((u) => Object.keys(wrongEntries(progress, u.id, u.bankVersion, u)).length) && <section className="panel"><h2>建議複習｜錯題</h2>{currentUnits.filter((u) => Object.keys(wrongEntries(progress, u.id, u.bankVersion, u)).length).map((u) => <button key={u.id} onClick={() => route(`/unit/${encodeURIComponent(u.id)}/wrongcards`)}>{u.title}　{Object.keys(wrongEntries(progress, u.id, u.bankVersion, u)).length} 題</button>)}</section>}
          {currentUnits.some((u) => !isReviewUnit(u)) && <MixedScopeCard key={`${course.id}:${uid}`} course={course} progress={progress} uid={uid} onStart={(m,n,ids)=>{setMixedIds(ids);route(`/mixed?n=${n}&mode=${m}`);}} />}
          {requiredProgress.length ? <section><h2>必做單元</h2><div className="progress-unit-list">{requiredProgress.map((row, i) => <ProgressUnitCard key={row.name} index={i + 1} row={row} progress={progress} route={route} studentName={preview ? '預覽學生' : course.studentName || ''} />)}</div></section> : null}
          {optionalProgress.length ? <section><h2>選看單元・不計完成度</h2><div className="progress-unit-list optional-units">{optionalProgress.map((row, i) => <ProgressUnitCard key={row.name} index={i + 1} row={row} progress={progress} route={route} studentName={preview ? '預覽學生' : course.studentName || ''} />)}</div></section> : null}
          {!currentChapters.length && <section className="panel empty"><h2>{examOnly ? '這個班級只有考試，沒有教材' : '老師尚未開放新的單元'}</h2>{examOnly && <p style={{ fontSize: 'calc(18px * max(1, var(--font-scale, 1)))' }}>考試會出現在這一頁最上方。</p>}</section>}
          {!!archivedChapters.length && <details className="panel" open={archiveOpen} onToggle={(e) => setArchiveOpen((e.target as HTMLDetailsElement).open)}><summary>已考完的單元（{archivedChapters.length}）</summary><div className="unitgrid">{archivedChapters.map(({ name, chapter, units }, i) => { const state = chapterCompletion(course, name, progress); return <button className="unitcard" key={name} onClick={() => route(itemRoute(units[0].id))}><span className="unitnumber">{String(i + 1).padStart(2, '0')}</span><div><span className={'badge ' + (state.done ? 'green' : '')}>{state.done ? '已完成' : '尚未完成'}</span><h3>{chapter.title}</h3><p>{units[0]?.archiveLabel || '其他'}</p></div></button>; })}</div></details>}
        </>
      ) : chapter ? (() => {
        const activeTab = resolveUnitTab(chapter, progress, `chapter:${selectedChapterName}`, tab);
        const postLabel = studentPhaseLabel('after', chapter.activities);
        const tabs = [
          ['pre', '課前', 'before'],
          ['class', '課堂', 'during'],
          ['post', postLabel, 'after'],
          ['practice', '練習', 'practice'],
        ] as const;
        return (
        <>
          <button
            className="back"
            onClick={() => {
              route();
            }}
          >
            <ArrowLeft size={16} />
            返回課程
          </button>
          <div className="unit-meta"><span>達標門檻 {chapter.threshold} 分</span>
            {chapter.dueAt && (
              <span>
                期限 {new Date(chapter.dueAt).toLocaleDateString()}
                {parseCourseTime(chapter.dueAt) < Date.now() ? ' · 已逾期，仍可練習' : ''}
              </span>
            )}
          </div>
          <div className="unit-tabs" role="tablist" aria-label="學習階段">
            {tabs.map(([id, label, phase]) => {
              const rows = phase === 'practice' ? [] : chapter.activities.filter((a) => a.phase === phase);
              if (phase !== 'practice' && !rows.length) return null;
              const required = rows.filter((a) => isRequiredActivity(a));
              const undone = required.filter((a) => !progress.activities[chapterActivityKey(selectedChapterName, a.id)]?.completed).length;
              const requiredCategories = chapterUnits.filter((u) => !!u.bankVersion);
              const practiceDone = requiredCategories.filter((u) => (progress.units[u.id]?.best ?? -1) >= chapter.threshold).length;
              return <button key={id} role="tab" aria-selected={activeTab === id} className={activeTab === id ? 'active' : ''} onClick={() => { setTab(id); setFocusUnitId(''); route(`/unit/${encodeURIComponent(unit.id)}?tab=${id}`); }}>{label} <small>{id === 'practice' ? `分類 ${practiceDone} / ${requiredCategories.length} 達標` : undone ? `${undone} 項待完成` : required.length ? `✓ ${required.length} / ${required.length}` : `${rows.length} 項`}</small></button>;
            })}
          </div>
          <section className={activeTab === 'practice' ? 'practice-list' : 'activitycards'} role="tabpanel">
            {activeTab === 'practice' ? <PracticePanel units={chapterUnits} threshold={chapter.threshold} progress={progress} busy={busy} start={start} route={route} focusId={focusUnitId} /> : chapter.activities.filter((a) => a.phase === tabPhase(activeTab)).map((a) => <ActivityCard key={a.id} ownerKey={`chapter:${selectedChapterName}`} activity={a} progress={progress} onOpen={() => route(`/unit/${encodeURIComponent(unit.id)}/activity/${encodeURIComponent(a.id)}`)} />)}
            {activeTab !== 'practice' && !chapter.activities.some((a) => a.phase === tabPhase(activeTab)) && <p className="empty">本單元暫無{studentPhaseLabel(activeTab, chapter.activities)}內容。</p>}
          </section>
        </>
        );
      })() : null}
      {historyOpen && (
        <div className="modalshade">
          <section className="modal wide">
            <div className="sectionhead">
              <h2>我的學習紀錄</h2>
              <button onClick={() => setHistoryOpen(false)}>關閉</button>
            </div>
            <p className="muted">每次載入 20 組；錯題閃卡不會建立作答紀錄。</p>
            {history.length === 0 ? (
              <p className="empty">尚無作答紀錄</p>
            ) : (
              history.map((a) => (
                <details key={a.id}>
                  <summary>
                    {new Date(a.receivedAt || a.clientAt).toLocaleString()} · {modes[a.mode]} ·{' '}
                    {a.score} 分
                  </summary>
                  <p>
                    單元：{course.units.find((u) => u.id === a.unitId)?.title || a.unitId} ·{' '}
                    {a.full ? '完整作答' : '練習'} · {a.answers.length} 題
                    {a.integrity === 'left-screen' && <span className="badge integrity-excluded">離開畫面超限・不列入成績</span>}
                  </p>
                  {a.answers.map((r) => (
                    <p key={r.questionId}>
                      {r.questionId}：{r.selected || '未作答'} · {r.correct ? '答對' : '答錯'}
                    </p>
                  ))}
                </details>
              ))
            )}
            {next && (
              <button onClick={() => loadHistory(true)} disabled={busy}>
                載入更多
              </button>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
function StudentSettings({ inline = false }: { inline?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { const close = () => setOpen(false); addEventListener('popstate', close); return () => removeEventListener('popstate', close); }, []);
  const show = () => { history.pushState({ studentSettings: true }, ''); setOpen(true); };
  const close = () => { if (open) history.back(); else setOpen(false); };
  return <><button className={inline ? 'student-settings-button inline' : 'student-settings-button'} aria-label="顯示設定" onClick={show}><Settings2 size={20} /></button>{open && <div className="settings-shade" onClick={close}><section className="settings-sheet" aria-label="顯示設定" onClick={(e) => e.stopPropagation()}><header><strong>顯示設定</strong><button aria-label="關閉顯示設定" onClick={close}><X size={20} /></button></header><ThemePicker /><FontSizePicker /></section></div>}</>;
}
function phaseTab(phase: string) { return phase === 'before' ? 'pre' : phase === 'during' ? 'class' : 'post'; }
function tabPhase(tab: string) { return tab === 'pre' ? 'before' : tab === 'class' ? 'during' : 'after'; }
function itemRoute(unitId: string, item?: { kind?: string; id?: string; phase?: string }) {
  const base = `/unit/${encodeURIComponent(unitId)}`;
  if (!item) return base;
  if (item.kind === 'category' && item.id) return `${base}?tab=practice&focus=${encodeURIComponent(item.id)}`;
  if (item.kind === 'activity' && item.id) return `${base}/activity/${encodeURIComponent(item.id)}`;
  return `${base}?tab=${phaseTab(item.phase || 'during')}`;
}
export function defaultTab(unit: Pick<Unit | Chapter, 'activities'>, progress: Progress, ownerId = (unit as Unit).id || ''): 'pre' | 'class' | 'post' | 'practice' {
  const stages = [['before', 'pre'], ['during', 'class'], ['after', 'post']] as const;
  const activityKey = (id: string) => ownerId.startsWith('chapter:') ? `${ownerId}_${id}` : `${ownerId}_${id}`;
  const unfinished = stages.find(([phase]) => unit.activities.some((a) => a.phase === phase && isRequiredActivity(a) && !progress.activities[activityKey(a.id)]?.completed));
  if (unfinished) return unfinished[1];
  const populated = stages.find(([phase]) => unit.activities.some((a) => a.phase === phase));
  return populated ? populated[1] : 'practice';
}
export function resolveUnitTab(
  unit: Pick<Unit | Chapter, 'activities'>,
  progress: Progress,
  ownerId: string,
  requestedTab?: 'pre' | 'class' | 'post' | 'practice',
): 'pre' | 'class' | 'post' | 'practice' {
  if (requestedTab === 'practice') return 'practice';
  if (requestedTab && unit.activities.some((a) => a.phase === tabPhase(requestedTab))) return requestedTab;
  return defaultTab(unit, progress, ownerId);
}
function ActivityCard({ ownerKey, activity, progress, onOpen }: { ownerKey: string; activity: any; progress: Progress; onOpen: () => void }) {
  const done = !!progress.activities[`${ownerKey}_${activity.id}`]?.completed;
  const label = activity.type === 'youtube' ? (isRequiredActivity(activity) ? '必做' : '選看') : activity.type === 'reflection' || activity.type === 'assignment' ? (isRequiredActivity(activity) ? '必做' : '選做') : isRequiredActivity(activity) ? '必做' : activity.type === 'quiz' ? '計入成績' : '活動';
  const state = done ? '已完成' : activity.type === 'youtube' ? (progress.activities[`${ownerKey}_${activity.id}`]?.position ? '看過部分' : '未看') : '未開始';
  const contentTypes = {
    youtube: { label: 'YouTube 影片', Icon: YoutubeIcon },
    html: { label: '互動資訊圖表', Icon: ImageIcon },
    link: { label: '外部連結', Icon: ExternalLink },
    quiz: { label: '小測驗', Icon: ListChecks },
  } as const;
  // 一般閱讀的 HTML 沒有闖關與診斷，不能標成互動資訊圖表，否則學生點開會落差。
  const contentType = activity.type === 'html' && activity.tracking !== 'interactive'
    ? { label: '閱讀教材', Icon: BookOpen }
    : activity.type === 'reflection' ? { label: '反思', Icon: BookOpen } : activity.type === 'assignment' ? { label: '作業上傳', Icon: Upload } : contentTypes[activity.type as keyof typeof contentTypes] || contentTypes.link;
  return <button className="activitycard" onClick={onOpen} aria-label={`${activity.title}，${contentType.label}，${label}，${state}`}><div className="activitycard-tags"><span className="activity-type"><contentType.Icon size={15} aria-hidden="true" />{contentType.label}</span><span className="badge">{label}</span></div><h3>{activity.title}</h3>{activity.description && activity.description !== activity.title && <p>{activity.description}</p>}<footer>{done ? <><CheckCircle2 size={16} /> 已完成</> : <><BookOpen size={16} /> {state}</>}</footer></button>;
}
export function ProgressUnitCard({ index, row, progress, route, studentName = '' }: { index: number; row: { name: string; chapter: Chapter; units: Unit[]; summary: UnitProgressSummary }; progress: Progress; route: (path?: string) => void; studentName?: string }) {
  const { chapter, units, summary } = row;
  const [expanded, setExpanded] = useState(() => { try { return localStorage.getItem(`progress-unit:${row.name}`) === 'open'; } catch { return false; } });
  const open = () => { const value = !expanded; setExpanded(value); try { localStorage.setItem(`progress-unit:${row.name}`, value ? 'open' : 'closed'); } catch {} };
  const statusLabel = summary.state === 'done' ? '已完成' : summary.state === 'overdue' ? '已逾期' : summary.state === 'inProgress' ? '進行中' : summary.state === 'locked' ? '尚未開放' : '還沒開始';
  // 選看單元的必做集合為空，summary.done 不代表已看完；只判斷顯示，不改完成度。
  const completed = summary.state === 'done' && (summary.required
    || (summary.optionalItems.length > 0 && summary.optionalItems.every((item) => item.status === 'done')));
  const completionName = completed ? studentName.trim() : '';
  const categories = [...summary.requiredItems, ...summary.optionalItems].filter((item) => item.kind === 'category');
  const activities = summary.requiredItems.filter((item) => item.kind === 'activity');
  const optionalActivities = summary.optionalItems.filter((item) => item.kind === 'activity');
  const review = isReviewUnit(units[0]);
  const go = (item?: any) => {
    if (item?.status === 'locked') return;
    route(itemRoute(units[0].id, item));
  };
  if (summary.required && summary.state === 'locked') return <article className="progress-unit locked"><Lock size={20} aria-hidden="true" /><span className="unitnumber">{String(index).padStart(2, '0')}</span><div><span className="badge">鎖定・{chapter.opensAt ? new Date(chapter.opensAt).toLocaleDateString() : ''} 開放</span><h3>{chapter.title}</h3><p>題目分類 {units.filter((u) => !!u.bankVersion).length}・活動 {chapter.activities.length}・開放後才計入待辦</p></div></article>;
  return <article className={`progress-unit ${summary.required ? '' : 'optional'} ${summary.state}`}>
    <header><span className="unitnumber">{String(index).padStart(2, '0')}</span><span className="badge">{review ? '作業・複習考' : summary.required ? '必做單元' : '選看單元'}</span>{(summary.required || completed) && <div className="progress-status-stack"><span className={`status status-${summary.state}`}>{summary.state === 'overdue' && <AlertCircle size={15} aria-hidden="true" />}{review && completed && isOverdue(chapter, progress.units[units[0].id]) ? '已完成（逾期）' : statusLabel}</span>{completionName && <span className="status completion-student-name" title={completionName} aria-label={`學生姓名：${completionName}`}>{completionName}</span>}</div>}<button className="expand" aria-expanded={expanded} aria-label={`${expanded ? '收合' : '展開'}${chapter.title}`} onClick={open}>{expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button></header>
    <button className="progress-unit-title" onClick={() => go()}><h3>{chapter.title}</h3><strong>{summary.required ? `完成 ${summary.doneCount} / ${summary.totalCount} 項` : `看過 ${[...categories, ...optionalActivities].filter((item) => item.status !== 'todo').length} / ${categories.length + optionalActivities.length} 項`}</strong></button>
    {review && <p>每次 {units[0].review!.drawCount} 題・需達 {chapter.threshold} 分</p>}{summary.dueAt && summary.required && summary.state !== 'done' && <p className={summary.state === 'overdue' ? 'due overdue' : 'due'}>期限 {new Date(summary.dueAt).toLocaleDateString()}・{summary.daysLeft! < 0 ? `已過 ${Math.abs(summary.daysLeft!)} 天` : `還有 ${summary.daysLeft} 天`}</p>}
    {summary.required && <><div className="progress-dots" aria-label={`必做項目完成 ${summary.doneCount} / ${summary.totalCount}`}>{summary.requiredItems.map((item) => <i key={`${item.kind}-${item.id}`} className={`dot ${item.status} ${summary.state === 'overdue' && item.status !== 'done' ? 'late' : ''}`} />)}</div><p>{[categories.length ? `題目分類 ${categories.filter((item) => item.status === 'done').length} / ${categories.length} 達標` : '', activities.length ? `活動 ${activities.filter((item) => item.status === 'done').length} / ${activities.length} 完成` : ''].filter(Boolean).join('・')}</p></>}
    {summary.required && summary.next && summary.state !== 'done' && <button className={`next-step ${summary.state === 'overdue' ? 'late' : ''}`} onClick={() => go(summary.next)}>{review ? `開始作答（${units[0].review!.drawCount} 題）` : <>{summary.next.required ? (summary.next.kind === 'category' ? '還沒達標：' : '還沒完成：') : '選做：'}{summary.next.title}{summary.next.kind === 'category' && (summary.next.best ?? -1) >= 0 ? `（最高 ${summary.next.best} / ${chapter.threshold} 分）` : ''}<span>{summary.next.kind === 'category' ? '去練習' : '前往'}</span></>}</button>}
    {expanded && <ProgressDetails categories={categories} activities={activities} optionalActivities={optionalActivities} chapterActivities={chapter.activities} threshold={chapter.threshold} onOpenItem={go} />}
  </article>;
}
function PartialCircle() {
  return <svg className="partial-circle" width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="6.5" stroke="currentColor" /><path d="M9 2.5a6.5 6.5 0 0 0 0 13Z" fill="currentColor" /></svg>;
}
function StatusIcon({ status, optional = false }: { status: string; optional?: boolean }) {
  if (optional && status !== 'todo') return <Eye size={18} aria-hidden="true" />;
  if (status === 'done') return <CheckCircle2 size={18} aria-hidden="true" />;
  if (status === 'partial') return <PartialCircle />;
  if (status === 'locked') return <Lock size={18} aria-hidden="true" />;
  return optional ? <CircleDashed size={18} aria-hidden="true" /> : <Circle size={18} aria-hidden="true" />;
}
function ProgressItem({ item, optional = false, onOpen }: { item: any; optional?: boolean; onOpen?: (item: any) => void }) {
  let text = item.status === 'done' ? (optional ? '看過' : '已完成') : item.status === 'partial' ? '看過部分' : optional ? '還沒看過' : '還沒開始';
  if (item.kind === 'category') {
    if (item.best >= 0) text = item.status === 'done' ? `最高 ${item.best}・已達標・錯題 ${item.wrongCount || 0}` : `最高 ${item.best}・還差 ${Math.max(0, item.threshold - item.best)} 分・錯題 ${item.wrongCount || 0}`;
    else if (item.attempted || item.wrongCount) text = '只做過練習，還沒完整測驗';
    else text = '還沒開始';
  }
  const statusText = `${text}${item.detail ? `・${item.detail}` : ''}`;
  const showIcon = item.status !== 'todo';
  const locked = item.status === 'locked' || !onOpen;
  const actionLabel = item.kind === 'category' ? (item.status === 'done' ? '再練習' : '去練習') : '開啟';
  const cls = `progress-item ${item.status}${showIcon ? ' has-icon' : ''}`;
  const body = (
    <>
      {showIcon && <span className="progress-item-icon"><StatusIcon status={item.status} optional={optional} /></span>}
      <span className="progress-item-text">
        <strong>{item.title}</strong>
        <small>{statusText}</small>
      </span>
      {!locked && <span className="progress-item-action" aria-hidden="true">{actionLabel} ›</span>}
    </>
  );
  if (locked) return <div className={cls}>{body}</div>;
  return <button type="button" className={`${cls} progress-item-button`} onClick={() => onOpen(item)} aria-label={`${item.title}，${statusText}，${actionLabel}`}>{body}</button>;
}
function ProgressDetails({ categories, activities, optionalActivities, chapterActivities = [], threshold, onOpenItem }: { categories: any[]; activities: any[]; optionalActivities: any[]; chapterActivities?: any[]; threshold: number; onOpenItem?: (item: any) => void }) {
  const doneCategories = categories.filter((item) => item.status === 'done'), openCategories = categories.filter((item) => item.status !== 'done');
  const phases = [
    ['pre', studentPhaseLabel('before', chapterActivities)],
    ['class', studentPhaseLabel('during', chapterActivities)],
    ['post', studentPhaseLabel('after', chapterActivities)],
  ] as const;
  return <div className="progress-details">
    <h4>題目分類 <small>門檻 {threshold} 分・只有完整測驗計分</small></h4>
    {openCategories.map((item) => <ProgressItem key={item.id} item={item} onOpen={onOpenItem} />)}
    {!!doneCategories.length && <details className="completed-items"><summary>已達標 {doneCategories.length} 個：{doneCategories.map((item) => `${item.title} ${item.best}`).join('、')} <ChevronDown size={16} aria-hidden="true" /></summary>{doneCategories.map((item) => <ProgressItem key={item.id} item={item} onOpen={onOpenItem} />)}</details>}
    <h4>學習活動</h4>
    {phases.map(([phase, label]) => {
      const items = activities.filter((item) => item.phase === phase);
      if (!items.length) return null;
      const done = items.filter((item) => item.status === 'done').length;
      if (done === items.length) return <details className="completed-items activity-phase" key={phase}><summary>{label}・{items.length} 項都完成 <ChevronDown size={16} aria-hidden="true" /></summary>{items.map((item) => <ProgressItem key={item.id} item={item} onOpen={onOpenItem} />)}</details>;
      const complete = items.filter((item) => item.status === 'done'), pending = items.filter((item) => item.status !== 'done');
      return <section className="activity-phase" key={phase}><h5>{label}・{done} / {items.length} 完成</h5>{pending.map((item) => <ProgressItem key={item.id} item={item} onOpen={onOpenItem} />)}{!!complete.length && <details className="completed-items"><summary>已完成 {complete.length} 項 <ChevronDown size={16} aria-hidden="true" /></summary>{complete.map((item) => <ProgressItem key={item.id} item={item} onOpen={onOpenItem} />)}</details>}</section>;
    })}
    {!!optionalActivities.length && <details className="optional-activities"><summary>選做（不計完成度）・{optionalActivities.length} 項活動，看過 {optionalActivities.filter((item) => item.status !== 'todo').length} 項</summary>{optionalActivities.map((item) => <ProgressItem key={item.id} item={item} optional onOpen={onOpenItem} />)}</details>}
  </div>;
}
function PracticePanel({ units, threshold, progress, busy, start, route, focusId = '' }: { units: Unit[]; threshold: number; progress: Progress; busy: boolean; start: (m: Mode, n?: number, target?: Unit) => Promise<void>; route: (path: string) => void; focusId?: string }) {
  const published = units.filter((unit) => !!unit.bankVersion);
  const state = (unit: Unit) => itemStatusForCategory({ ...unit, threshold }, progress).status;
  const incomplete = published.filter((unit) => state(unit) !== 'done').sort((a, b) => (state(a) === 'partial' ? 0 : 1) - (state(b) === 'partial' ? 0 : 1));
  const complete = published.filter((unit) => state(unit) === 'done');
  const optionalChapter = published.length > 0 && published.every((unit) => !unit.required);
  const [openMenu, setOpenMenu] = useState('');
  useEffect(() => { setOpenMenu(focusId || ''); }, [focusId]);
  const focusedUnit = focusId ? published.find((unit) => unit.id === focusId) : undefined;
  const otherUnits = focusedUnit ? [...incomplete, ...complete].filter((unit) => unit.id !== focusedUnit.id) : [];
  return <><div className="practice-summary"><strong>分類達標 {complete.length} / {published.length}</strong><strong>達標門檻 {threshold} 分</strong></div><p className="muted practice-note"><b>計分：</b>只有完整測驗計入最高分。<br /><b>練習：</b>閃卡、抽題、錯題都不影響完成度，想用哪種就用哪種。</p>{focusedUnit ? <><PracticeRow key={focusedUnit.id} unit={focusedUnit} threshold={threshold} progress={progress} busy={busy} start={start} route={route} menuOpen={openMenu === focusedUnit.id} setMenuOpen={(value) => setOpenMenu(value ? focusedUnit.id : '')} muted={optionalChapter} />{otherUnits.length > 0 && <PracticeSection key={`other:${focusedUnit.id}`} title="其他主題" units={otherUnits} threshold={threshold} progress={progress} busy={busy} start={start} route={route} openMenu={openMenu} setOpenMenu={setOpenMenu} defaultCollapsed muted={optionalChapter} />}</> : <>{incomplete.length > 0 && <PracticeSection title="還沒達標" units={incomplete} threshold={threshold} progress={progress} busy={busy} start={start} route={route} openMenu={openMenu} setOpenMenu={setOpenMenu} muted={optionalChapter} />}{complete.length > 0 && <PracticeSection title="已達標" units={complete} threshold={threshold} progress={progress} busy={busy} start={start} route={route} openMenu={openMenu} setOpenMenu={setOpenMenu} collapseOnMobile muted={optionalChapter} />}</>}</>;
}
function PracticeSection({ title, units, threshold, progress, busy, start, route, muted = false, collapseOnMobile = false, defaultCollapsed = false, openMenu, setOpenMenu }: { title: string; units: Unit[]; threshold: number; progress: Progress; busy: boolean; start: (m: Mode, n?: number, target?: Unit) => Promise<void>; route: (path: string) => void; muted?: boolean; collapseOnMobile?: boolean; defaultCollapsed?: boolean; openMenu: string; setOpenMenu: (id: string) => void }) {
  const [open, setOpen] = useState(() => !defaultCollapsed && !(collapseOnMobile && typeof matchMedia !== 'undefined' && matchMedia('(max-width: 600px)').matches));
  return <section className={`practice-section ${muted ? 'optional-chapter' : ''}`}><button className="practice-section-heading" aria-expanded={open} aria-label={`${open ? '收合' : '展開'}${title}（${units.length}）`} onClick={() => setOpen(!open)}><h3>{title}（{units.length}）</h3>{open ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button>{open && units.map((unit) => <PracticeRow key={unit.id} unit={unit} threshold={threshold} progress={progress} busy={busy} start={start} route={route} menuOpen={openMenu === unit.id} setMenuOpen={(value) => setOpenMenu(value ? unit.id : '')} muted={muted} />)}</section>;
}
function PracticeRow({ unit, threshold, progress, busy, start, route, menuOpen, setMenuOpen, muted = false }: { unit: Unit; threshold: number; progress: Progress; busy: boolean; start: (m: Mode, n?: number, target?: Unit) => Promise<void>; route: (path: string) => void; menuOpen: boolean; setMenuOpen: (value: boolean) => void; muted?: boolean }) {
  const go = (mode: Mode, suffix: string, n?: number) => { route(`/unit/${encodeURIComponent(unit.id)}${suffix}`); void start(mode, n, unit); };
  const entries = wrongEntries(progress, unit.id, unit.bankVersion, unit);
  const wrong = Object.keys(entries).length;
  const groups = wrongGroups(entries);
  const due = Object.keys(groups.due).length, today = Object.keys(groups.today).length;
  const best = progress.units[unit.id]?.best ?? -1;
  const passed = best >= threshold;
  const attempted = Object.keys(progress.attempted?.[unit.id] || {}).length;
  const fullAttempts = progress.units[unit.id]?.fullAttempts || 0;
  const onlyPractice = best < 0 && (attempted > 0 || wrong > 0);
  // best = -1 表示還沒有完整作答（抽題、錯題、綜合練習不計分），不能直接把哨兵值顯示給學生。
  const bestLabel = best < 0 ? '尚未完整作答' : `${best}`;
  if (isReviewUnit(unit)) return <div className="practice-row" id={`practice-${unit.id}`}><div className="practice-row-title"><strong>{unit.title}</strong><span className="muted">作業・複習考｜每次 {unit.review!.drawCount} 題</span></div><div className="practice-row-score"><span>最高分 {bestLabel} / 門檻 {threshold}</span>{passed && <span className="badge green">{isOverdue(unit, progress.units[unit.id]) ? '逾期完成' : '已達標'}</span>}</div><button className="practice-full" disabled={busy} onClick={() => go('quiz', '/quiz?mode=full')}>開始作答（{unit.review!.drawCount} 題）</button><button className="practice-wrong" disabled={busy} onClick={() => route(`/unit/${encodeURIComponent(unit.id)}/wrongcards`)}>錯題複習（{due} 題）</button>{today > 0 && <small>另有 {today} 題今天剛錯，明天起可重做</small>}</div>;
  const scoreHint = passed ? '已達標' : best >= 0 ? `還差 ${threshold - best} 分` : onlyPractice ? '只做過練習' : '還沒開始';
  return <div className={`practice-row ${muted ? 'optional-chapter' : ''} status-${passed ? 'done' : onlyPractice || best >= 0 ? 'partial' : 'todo'}`} id={`practice-${unit.id}`}>
    <StatusIcon status={passed ? 'done' : onlyPractice || best >= 0 ? 'partial' : 'todo'} />
    <div className="practice-row-title"><strong>{unit.title}</strong><span className="muted">{unit.questionCount || '—'} 題・看過 {attempted} 題・錯題 {wrong}{fullAttempts ? `・完整測驗 ${fullAttempts} 次` : ''}</span></div>
    <div className="practice-row-score"><span>{best < 0 ? '還沒完整測驗' : `最高 ${best} / ${threshold}`}</span><small>{scoreHint}</small><i className="scorebar" style={{ '--score': `${Math.max(0, best)}%`, '--threshold': `${threshold}%` } as any} />{passed && <span className="badge green">已達標</span>}</div>
    <div className="practice-score-action"><small>計分</small><button className="practice-full primary" disabled={busy} onClick={() => go('quiz', '/quiz?mode=full')}>完整測驗</button></div>
    <button className="practice-menu-toggle" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>練習 {menuOpen ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</button>
    <div className={`practice-action-group ${menuOpen ? 'mobile-open' : ''}`}><small>練習・不計分</small><button className="practice-flash" title="翻卡看答案，不計分" data-mobile-label={`（整份 ${unit.questionCount || '—'} 張）`} aria-label={`閃卡，整份 ${unit.questionCount || '—'} 張`} disabled={busy} onClick={() => go('flashcard', '/flashcard')}>閃卡</button>
    <div className="practice-draw" title="逐題作答、立即看解析" aria-label="抽題題數"><span>抽題</span>{[10, 20, 30].map((n) => <button key={n} disabled={busy} onClick={() => go('quiz', `/quiz?mode=draw&n=${n}`, n)}>{n} 題</button>)}</div>
    <button title="只做昨天以前的錯題，答對就移除" className={`practice-wrong ${wrong === 0 ? 'empty' : ''}`} disabled={busy} onClick={() => route(`/unit/${encodeURIComponent(unit.id)}/wrongcards`)}>錯題複習（{due} 題）</button>{today > 0 && <small>另有 {today} 題今天剛錯，明天起可重做</small>}</div>
  </div>;
}
function ReadingPage({ course, unit, chapterName, activity, api, uid, progress, onSave, onBack }: { course: Course; unit: Unit; chapterName: string; activity: any; api: API; uid: string; progress: Progress; onSave: (position: number, completed: boolean) => Promise<void>; onBack: () => void }) {
  const root = useRef<HTMLElement>(null); const [canFullscreen, setCanFullscreen] = useState(false);
  useEffect(() => setCanFullscreen(!!document.fullscreenEnabled && !!root.current?.requestFullscreen), []);
  const key = chapterActivityKey(chapterName, activity.id);
  return <main className="reading-page" ref={root as any}><header><button aria-label="離開閱讀" onClick={onBack}><ArrowLeft size={18} /></button><strong>{activity.title}</strong>{canFullscreen && <button aria-label="全螢幕閱讀" onClick={() => root.current?.requestFullscreen()}>全螢幕</button>}</header><section className="reading-body">{activity.type === 'html' ? <HtmlMaterial course={course} activity={activity} onSave={onSave} api={api} courseId={course.id} unitId={unit.id} chapterName={chapterName} uid={uid} /> : activity.type === 'youtube' ? <Youtube activity={activity} position={progress.activities[key]?.position || 0} onSave={onSave} /> : <><h1>{activity.title}</h1><p>{activity.description}</p><a className="button primary" href={activity.url} target="_blank" rel="noreferrer" onClick={() => onSave(0, false)}>開啟連結 ↗</a><button onClick={() => onSave(0, true)}>確認已閱讀</button></>}</section></main>;
}
// 抽題、錯題閃卡、綜合練習都不寫入最高分；學生常以為做了練習就會有成績，所以在練習畫面直接說明計分方式。
function PracticeHint({ unit }: { unit?: Unit }) {
  const total = unit?.questionCount ? `全部 ${unit.questionCount} 題` : '全部題目';
  return <p className="notice practice-hint"><strong>這是練習，不計入最高分與達標。</strong>要取得成績，請回到單元的「練習」分頁，按「完整測驗」並做完{total}。</p>;
}
function QuizSubmitDialog({ count, onBack, onConfirm, onCancel }: {
  count: number;
  onBack: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="modal quiz-submit-dialog" aria-labelledby="quiz-submit-title" onCancel={(e) => { e.preventDefault(); onCancel(); }}>
      <h2 id="quiz-submit-title">還有 {count} 題未作答，確定交卷？</h2>
      <div className="actions">
        <button autoFocus onClick={onBack}>回到第一題未作答</button>
        <button className="primary" onClick={onConfirm}>確定交卷</button>
      </div>
    </dialog>
  );
}

export function Quiz({
  questions,
  full,
  mode,
  course,
  unit,
  onSubmit,
  onRetry,
  researchEnabled,
  onResearch,
  onClose,
  forceLeave = false,
}: {
  questions: Question[];
  full: boolean;
  mode: Mode;
  course: Course;
  unit: Unit;
  onSubmit: (a: Attempt) => Promise<string>;
  onRetry: () => Promise<void>;
  researchEnabled: boolean;
  onResearch: (events: ExplanationResearchEvent[]) => Promise<void>;
  onClose: () => void;
  forceLeave?: boolean;
}) {
  const [i, setI] = useState(0),
    [selections, setSelections] = useState<Record<string, string>>({}),
    [times, setTimes] = useState<Record<string, number>>({}),
    [locked, setLocked] = useState<Record<string, boolean>>({}),
    [result, setResult] = useState<Attempt | null>(null),
    [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false),
    [remaining, setRemaining] = useState(questions.length * 60),
    [leave, setLeave] = useState(false),
    [confirmSubmit, setConfirmSubmit] = useState(false),
    [timedOut, setTimedOut] = useState(false);
  const firstOption = useRef<HTMLButtonElement>(null);
  const start = useRef(Date.now()),
    qStart = useRef(Date.now()),
    attemptId = useRef(crypto.randomUUID()),
    submitted = useRef(false);
  const q = questions[i];
  useUpdateProtection(!result || busy);
  const leaving = useLeaveTracking(!result);
  const currentQuestionId = useRef(q.id); currentQuestionId.current = q.id;
  const accumulatedTimes = useRef<Record<string,number>>({});
  function flushTime() { const now = Date.now(); accumulatedTimes.current[currentQuestionId.current] = (accumulatedTimes.current[currentQuestionId.current] || 0) + Math.max(0, now - qStart.current) / 1000; qStart.current = now; const next=Object.fromEntries(Object.entries(accumulatedTimes.current).map(([id,n])=>[id,Math.round(n)])); setTimes(next); return next; }
  // 抽題練習：quiz 模式但非完整作答（複習考一律 full，不會出現）。
  const allowIncomplete = mode === 'quiz' && full;
  const practice = mode === 'quiz' && !full;
  useEffect(() => {
    if (forceLeave && !result) {
      setConfirmSubmit(false);
      setLeave(true);
    }
  }, [forceLeave, result]);
  function research(questionId: string, value: Omit<ExplanationResearchEvent, 'id' | 'questionId' | 'attemptId' | 'clientAt'>) {
    if (!researchEnabled) return;
    void onResearch([{ ...value, id: crypto.randomUUID(), questionId, attemptId: attemptId.current, clientAt: Date.now() }]);
  }
  const latest = useRef({ selections, times });
  latest.current = { selections, times };
  async function finish(trigger: 'manual' | 'timeout') {
    if (submitted.current) return;
    submitted.current = true;
    setTimedOut(trigger === 'timeout');
    const answers = grade(questions, latest.current.selections, flushTime());
    const leaveMetrics = leaving.stop();
    const a: Attempt = {
      id: attemptId.current,
      courseId: course.id,
      unitId: unit.id,
      version: unit.bankVersion,
      mode,
      answers,
      score: Math.round((answers.filter((x) => x.correct).length / answers.length) * 100),
      full,
      clientAt: start.current,
      duration: Math.round((Date.now() - start.current) / 1000),
      ...leaveMetrics,
    };
    Object.assign(a, classifyAttemptIntegrity(a, unit));
    setResult(a);
    setBusy(true);
    try {
      setStatus(await onSubmit(a));
      setResult({ ...a });
    } catch (e) {
      setStatus('尚未保存，請稍後同步。' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (mode !== 'quiz') return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let finished = false;
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const update = () => {
      const left = Math.max(
        0,
        questions.length * 60 - Math.floor((Date.now() - start.current) / 1000),
      );
      setRemaining(left);
      if (left === 0 && !finished) {
        finished = true;
        stop();
        void finish('timeout');
      }
    };
    const startLoop = () => {
      stop();
      if (finished || (typeof document !== 'undefined' && document.hidden)) return;
      timer = setInterval(update, 1000);
    };
    startLoop();
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) stop();
      else {
        update();
        startLoop();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, []);
  function choose(value: string) {
    if (result || locked[q.id]) return;
    setSelections((s) => ({ ...s, [q.id]: value }));
    flushTime();
    // 2026-09-15（第二次調整）：quiz 模式（完整測驗／抽題練習）恢復成交卷後才揭曉正解與解析，
    // 作答中不鎖定、可以改答案——不然跟閃卡沒有差別。閃卡／複習模式維持選了就立刻鎖定並顯示。
    if (!allowIncomplete) setLocked((l) => ({ ...l, [q.id]: true }));
  }
  function move(n: number) {
    flushTime();
    setI(n);
    qStart.current = Date.now();
  }
  const unanswered = questions.filter((question) => !selections[question.id]);
  function requestSubmit() {
    if (allowIncomplete && unanswered.length) setConfirmSubmit(true);
    else void finish('manual');
  }
  function returnToUnanswered() {
    const index = questions.indexOf(unanswered[0]);
    setConfirmSubmit(false);
    if (index >= 0) {
      move(index);
      requestAnimationFrame(() => firstOption.current?.focus());
    }
  }
  if (result) {
    const skipped = result.answers.filter((answer) => !answer.selected).length;
    const correct = result.answers.filter((answer) => answer.selected && answer.correct).length;
    const wrong = result.answers.length - correct - skipped;
    return (
      <section className="panel quizresult">
        <CheckCircle2 size={48} />
        <small className="eyebrow">{modes[mode]}完成</small>
        <h1>
          {result.score}
          <small> 分</small>
        </h1>
        <p className="result-counts">
          <span>答對：<b className="count-ok">{correct}</b> 題</span>
          <span>答錯：<b className="count-bad">{wrong}</b> 題</span>
          <span>未作答：<b>{skipped}</b> 題</span>
        </p>
        {timedOut && <p className="notice quiz-timeout">時間到，已自動交卷{skipped > 0 && `，未作答 ${skipped} 題`}</p>}
        {isReviewUnit(unit) && <p className="muted">{Object.entries(questions.reduce((out, q, index) => { const source = q.source || '其他'; const row = out[source] || (out[source] = [0, 0]); row[1]++; if (result.answers[index].correct) row[0]++; return out; }, {} as Record<string, [number, number]>)).map(([source, [ok, total]]) => `${source} ${ok}/${total}`).join(' ・ ')}</p>}
        <p className="notice">{busy ? '正在保存…' : status}</p>
        {result.integrity === 'left-screen' && <div className="notice integrity-invalid" role="note"><strong>本次不列入成績</strong><p>離開作答畫面 {result.leaveCount} 次（共 {result.leaveSeconds} 秒），已超過 {ANSWER_INTEGRITY.maxLeaves} 次或 {ANSWER_INTEGRITY.maxLeaveSeconds} 秒的上限。不更新最高有效分數與達標，仍可查看本次分數與解析；練習次數照計。</p><button disabled={busy} onClick={async()=>{setBusy(true);try{await onRetry();}finally{setBusy(false);}}}>再作答一次</button></div>}
        {practice && <PracticeHint unit={unit} />}
        <button className="primary" disabled={busy} onClick={onClose}>
          返回單元
        </button>
        <div className="reviewanswers">
          {questions.map((q, j) => (
            <AnswerReviewCard key={q.id} question={q} number={j + 1} answer={result.answers[j]} onResearch={(v) => research(q.id, v)} />
          ))}
        </div>
      </section>
    );
  }
  return (
    <section className="quiz">
      <div className="sectionhead quiz-topbar">
        <button aria-label="離開測驗" onClick={() => setLeave(true)}>
          <X size={20} />
          離開
        </button>
        <span>
          {modes[mode]} · {unit.title}
        </span>
        <span aria-label={`第 ${i + 1} 題，共 ${questions.length} 題`}>{i + 1} / {questions.length}</span>
        <span className="badge">
          {mode === 'quiz'
            ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`
            : '逐題即時回饋'}
        </span>
      </div>
      <div className="progressline">
        <div style={{ width: `${((i + 1) / questions.length) * 100}%` }} />
      </div>
      {practice && i === 0 && <PracticeHint unit={unit} />}
      <span className="eyebrow">
        QUESTION {String(i + 1).padStart(2, '0')} / {questions.length}
      </span>
      <h2>{q.text}</h2>
      <QuestionImage key={q.image} url={q.image} />
      <div className="options">
        {q.options.map((o, j) => (
          <button
            key={o.id}
            ref={j === 0 ? firstOption : undefined}
            role="radio"
            aria-checked={selections[q.id] === o.id}
            className={
              (selections[q.id] === o.id ? 'chosen ' : '') +
              (locked[q.id]
                ? q.answer === o.id
                  ? 'correct'
                  : selections[q.id] === o.id
                    ? 'incorrect'
                    : ''
                : '')
            }
            disabled={!!locked[q.id]}
            onClick={() => choose(o.id)}
          >
            {o.text}
          </button>
        ))}
      </div>
      {locked[q.id] && (
        <div className="feedback">
          <h3>{selections[q.id] === q.answer ? '答對了' : '再理解一次'}</h3>
          <YourAnswerLine options={q.options} selected={selections[q.id]} />
          <p>正確答案：{q.options.find((o) => o.id === q.answer)?.text}</p>
          <Explanations q={q} outcome={selections[q.id] === q.answer ? 'correct' : 'wrong'} />
        </div>
      )}
      <div className="sectionhead quiz-bottom">
        <button disabled={i === 0} onClick={() => move(i - 1)}>
          上一題
        </button>
        <span>{Object.keys(selections).length} 題已作答</span>
        {i < questions.length - 1 ? (
          <button
            className="primary"
            disabled={!allowIncomplete && !locked[q.id]}
            onClick={() => move(i + 1)}
          >
            下一題
          </button>
        ) : (
          <button
            className="primary"
            disabled={!allowIncomplete && Object.keys(locked).length < questions.length}
            onClick={requestSubmit}
          >
            完成並提交
          </button>
        )}
      </div>
      <LeaveTrackingNotice notice={leaving.notice} dismiss={leaving.dismiss} applies={integrityApplies({mode,full},unit)} />
      {confirmSubmit && (
        <QuizSubmitDialog count={unanswered.length} onBack={returnToUnanswered}
          onCancel={() => setConfirmSubmit(false)} onConfirm={() => void finish('manual')} />
      )}
      {leave && (
        <div className="modalshade">
          <section className="modal">
            <h2>離開這次作答？</h2>
            <p>本次尚未提交，不會計入成績或完成度。</p>
            <div className="actions">
              <button onClick={() => setLeave(false)}>繼續作答</button>
              <button onClick={onClose}>離開</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

// 依「單元」大分類分組顯示；沒有任何次單元設了 group 時回傳單一未分組區塊，維持原本平鋪外觀。
function groupUnits(units: Unit[]): [string, [Unit, number][]][] {
  const indexed = units.map((u, i) => [u, i] as [Unit, number]);
  if (!units.some((u) => u.group)) return [['', indexed]];
  const order: string[] = [];
  const map = new Map<string, [Unit, number][]>();
  for (const [u, i] of indexed) {
    const key = u.group || '未分類';
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key)!.push([u, i]);
  }
  return order.map((key) => [key, map.get(key)!]);
}
function Socratic({ q }: { q: Question }) {
  return (
    <>
      {q.socratic && (
        <details>
          <summary>思考引導</summary>
          {Object.entries(q.socratic)
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <p className="preserve-lines" key={k}><ExplanationText value={v!} /></p>
            ))}
        </details>
      )}
      {q.remedialUrl?.startsWith('https://') && (
        <a href={q.remedialUrl} target="_blank" rel="noreferrer">
          查看補強教材 ↗
        </a>
      )}
    </>
  );
}

export function FirstUseTips({ courseId, uid }: { courseId: string; uid: string }) {
  const key = `course-guide-seen:${courseId}:${uid}`;
  const [step, setStep] = useState(() => { try { return localStorage.getItem(key) ? -1 : 0; } catch { return 0; } });
  const cards = [ ['待辦在哪裡', '首頁「待辦」列出還沒達標的分類與未完成的必做活動，點一下就能前往。'], ['單元頁的分頁', '依有內容的分頁（課前、課堂、資訊圖表／課後與練習）查看活動卡上的必做／選做標示。'], ['完成度怎麼算', '每個題目分類的完整測驗最高分達門檻，加上全部必做活動完成，單元才算完成；閃卡與練習不計分。'] ];
  const dismiss = () => { try { localStorage.setItem(key, '1'); } catch {} setStep(-1); };
  if (step < 0) return null;
  return <section className="panel first-use-tips" aria-label="首次使用提示"><span>{step + 1} / 3</span><h2>{cards[step][0]}</h2><p>{cards[step][1]}</p><div className="actions"><button onClick={dismiss}>略過提示</button><button className="primary" onClick={() => step === 2 ? dismiss() : setStep(step + 1)}>{step === 2 ? '開始使用' : '下一張'}</button></div></section>;
}
