import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, ClipboardCheck } from 'lucide-react';
import { inAppBrowserName } from '../shared/attendance';
import { formatCountdown, formatOpensAt, quizHash, type QuizQuestion, type QuizSignal, type QuizStudentView } from '../shared/platformQuiz';
import { PRESENCE_STUDENT_MESSAGES } from '../shared/quizPresence';
import { MOOD_STUDENT_STATES, type MoodCode } from '../shared/zuvioExt';
import { sceneLabel, splitScene } from '../shared/scene';
import type { API } from './service';
import { createLeaveTracker } from './leaveTracker';
import { quizLive, quizStudent, type QuizLive } from './platformQuizApi';
import { MoodLineIcon } from './ZuvioMoodCard';
import { SceneBox, cachedImages, type SceneImageLoader } from './SceneBox';
import FontSizePicker from './FontSizePicker';
import { useUpdateProtection } from './updateActivity';
import { useVisibleInterval } from './useVisibleInterval';
import { useWindowContext } from './singleWindow';
import { RX_WAITING_TEXT, RxQuizSlot } from './Prescription';

type Answers = Record<string, string>;
export const quizDuration = (seconds: number) => [Math.floor(seconds / 60), seconds % 60]
  .map((n) => String(n).padStart(2, '0')).join(':');
const errorText = (e: unknown) => e instanceof Error ? e.message : '連線失敗，請重試';
const courseHash = (courseId: string) => '#/course/' + encodeURIComponent(courseId);

export type QuizStudentScreen = 'waiting' | 'ready' | 'answering' | 'confirm' | 'submitted' | 'mood' | 'feedback' | 'released';
type StudentCardProps = {
  screen: QuizStudentScreen;
  view: QuizStudentView;
  seconds?: number;
  /** 距離預定開放的秒數（已用伺服器時間校正）。 */
  opensIn?: number;
  answers?: Answers;
  busy?: boolean;
  saving?: boolean;
  error?: string;
  feedback?: string;
  choose?: (id: string, option: string) => void;
  primary?: () => void;
  secondary?: () => void;
  mood?: (value: MoodCode) => void;
  /** 錯題處方籤入口（features.prescription）。 */
  prescription?: { courseId: string; sittingId: string };
  loadImage?: SceneImageLoader;
};

/** 題目：有情境時，情境放在淺藍框，要回答的句子另外放在框外。 */
function QuizQuestionText({ questions, index, load, as: Heading }: {
  questions: QuizQuestion[]; index: number; load?: SceneImageLoader; as: 'h2' | 'h3';
}) {
  const question = questions[index];
  const { passage, stem } = splitScene(question.text);
  if (!passage) return <Heading className="pq-question">{question.text}</Heading>;
  const trueFalse = question.options.length === 2 && question.options.every((o) => o.text === '對' || o.text === '錯');
  return <>
    <SceneBox label={sceneLabel(questions, index)} passage={passage} image={question.scene?.image} load={load} />
    <p className="pq-ask">{trueFalse ? '這句話對還是錯？' : '題目'}</p>
    <Heading className="pq-question">{stem}</Heading>
  </>;
}

export function QuizStudentCard({
  screen, view, seconds = 0, opensIn = 0, answers = {}, busy, saving, error, feedback, choose, primary, secondary, mood, prescription, loadImage,
}: StudentCardProps) {
  const [index, setIndex] = useState(0);
  const [selectedMood, setSelectedMood] = useState<MoodCode>();
  const question = view.questions?.[index];
  const answered = Object.values(answers).filter(Boolean).length;
  const taking = screen === 'answering' || screen === 'confirm';
  return <section className="pq-student" data-quiz-screen={screen} data-ui>
    <header className="pq-student-header">
      <h1>{view.title}</h1>
      {taking && <span className="pq-time" aria-label="剩餘時間"><Clock aria-hidden="true" size={18} />{quizDuration(seconds)}</span>}
    </header>
    {error && <p className="pq-error" role="alert">{error}</p>}
    {screen === 'waiting' && <>
      {view.opensAt ? <>
        <h2>{formatOpensAt(view.opensAt)} 開放作答</h2>
        {opensIn > 0
          ? <p className="pq-countdown">還有 <strong role="timer" aria-label="距離開放時間">{formatCountdown(opensIn)}</strong></p>
          : <p role="status">時間已到，正在開放…</p>}
        <p>時間一到，這裡會自動出現「開始作答」，不必重新整理。</p>
      </> : <>
        <h2>等待老師開放</h2>
        <p>老師開放後，這裡會出現開始作答按鈕。</p>
      </>}
      <div className="pq-actions">
        <button disabled>等待開放</button>
        <button type="button" onClick={secondary}>重新檢查</button>
      </div>
    </>}
    {screen === 'ready' && <>
      <p>共 {view.count} 題。全班使用同一個截止時間，目前剩 {quizDuration(seconds)}。</p>
      <p>離開作答畫面會被記錄。</p>
      <div className="pq-actions">
        <button className="primary" type="button" onClick={primary} disabled={busy || !view.canStart || seconds === 0}>開始作答</button>
        <button type="button" onClick={secondary}>重新檢查</button>
      </div>
    </>}
    {screen === 'answering' && question && <>
      <p className="pq-progress">第 {index + 1} 題，共 {view.count} 題</p>
      <QuizQuestionText questions={view.questions!} index={index} load={loadImage} as="h2" />
      <div className="pq-options" role="group" aria-label="作答選項">
        {question.options.map((option, i) => <button
          key={option.id} type="button" aria-pressed={answers[question.id] === option.id}
          disabled={busy || seconds === 0} onClick={() => choose?.(question.id, option.id)}
        ><span aria-hidden="true">{String.fromCharCode(65 + i)}</span>{option.text}</button>)}
      </div>
      <p>離開作答畫面會被記錄。</p>
      <p role="status">{saving ? '儲存中…' : error ? '請重新儲存或交卷' : '作答已儲存'}</p>
      <div className="pq-actions">
        <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一題</button>
        <button type="button" disabled={index + 1 >= view.count} onClick={() => setIndex(index + 1)}>下一題</button>
        <button className="primary" type="button" disabled={busy || seconds === 0} onClick={primary}>交卷</button>
      </div>
    </>}
    {screen === 'confirm' && <>
      <h2>確認交卷</h2>
      <p>已作答 {answered}／{view.count} 題。交卷後答案就會鎖定。</p>
      <div className="pq-actions">
        <button type="button" disabled={busy} onClick={secondary}>回到作答</button>
        <button className="primary" type="button" disabled={busy || seconds === 0} onClick={primary}>確認交卷</button>
      </div>
    </>}
    {screen === 'mood' && <>
      <h2>剛寫完小考，你現在的內在狀態最像哪一種？</h2>
      <p>這題不計分，只有老師會看到。</p>
      <div className="pq-options" role="group" aria-label="情緒選項">
        {MOOD_STUDENT_STATES.map((state) => <button key={state.code} type="button" aria-pressed={selectedMood === state.code}
          onClick={() => setSelectedMood(state.code)} disabled={busy}>
          <MoodLineIcon code={state.code} color={state.color} />{state.label}
        </button>)}
      </div>
      <button className="primary" type="button" disabled={!selectedMood || busy} onClick={() => { if (selectedMood) mood?.(selectedMood); }}>送出</button>
    </>}
    {screen === 'feedback' && <>
      <h2>情緒簽到已送出</h2>
      <p>{feedback}</p>
      <button className="primary" type="button" onClick={primary}>繼續</button>
    </>}
    {screen === 'submitted' && (() => {
      const block = view.presenceBlock;
      const blockMsg = block ? (view.presenceMessage || PRESENCE_STUDENT_MESSAGES[block]) : '';
      const heading = !view.session ? '小考已結束'
        : block === 'absent' ? '未到場考試'
        : block === 'computing' ? '成績整理中'
        : block === 'signed_waiting_close' ? '已簽到'
        : block === 'pending' || block === 'waiting_signin' ? '等待簽到'
        : '已交卷';
      return <>
        <h2><ClipboardCheck aria-hidden="true" size={20} /> {heading}</h2>
        {block ? (
          <p className={block === 'absent' ? 'pq-error' : 'pq-presence-msg'} role={block === 'absent' ? 'alert' : 'status'}>{blockMsg}</p>
        ) : (
          <p>{view.session ? '老師結束小考後，系統批改完成就會公布成績。' : '本次作答時間已結束。'}</p>
        )}
        {view.postExamSigninHint && (!block || block === 'waiting_signin' || block === 'pending') && (
          <p className="pq-signin-hint">請先留在座位，老師收卷後會開放簽到；還沒簽到的人要掃碼。</p>
        )}
        {view.session && prescription && !block && <p>{RX_WAITING_TEXT}</p>}
        <div className="pq-actions">
          <button type="button" onClick={secondary}>重新檢查</button>
          {primary && <button type="button" onClick={primary}>回到課程</button>}
        </div>
      </>;
    })()}
    {screen === 'released' && view.result && <>
      <h2>小考成績</h2>
      <p className="pq-score">{view.result.score}／{view.result.max} 分</p>
      <p>答對 {view.result.correct}／{view.count} 題{view.result.makeup ? '・補考' : ''}
        {view.result.extendedSeconds ? '・個別延長 ' + view.result.extendedSeconds / 60 + ' 分鐘' : ''}</p>
      {prescription && <RxQuizSlot courseId={prescription.courseId} sittingId={prescription.sittingId} correct={view.result.correct} count={view.count} />}
      <ol className="pq-review">
        {view.result.questions.map((question, i, all) => <li key={question.id}>
          <QuizQuestionText questions={all} index={i} load={loadImage} as="h3" />
          <p>你的答案：{question.options.find((option) => option.id === question.selected)?.text || '未作答'}</p>
          <p>正確答案：{question.options.find((option) => option.id === question.answer)?.text}</p>
          {question.explanation && <p>{question.explanation}</p>}
        </li>)}
      </ol>
      {primary && <button type="button" onClick={primary}>回到課程</button>}
    </>}
  </section>;
}

function QuizErrorAction({ error, recheck, home, onSwitchAccount }: {
  error: string; recheck: () => void; home: () => void; onSwitchAccount?: () => void;
}) {
  const mismatch = /不符|未列入|權限/.test(error);
  const heading = /撤回/.test(error) ? '公告已撤回'
    : /尚未公告/.test(error) ? '小考尚未公告'
    : mismatch ? '帳號或班級不符'
    : '無法進入小考';
  return <section className="pq-student" data-quiz-screen="error" data-ui>
    <h1>{heading}</h1>
    <p className="pq-error" role="alert">{error}</p>
    <div className="pq-actions">
      <button type="button" onClick={recheck}>重新檢查</button>
      {mismatch && onSwitchAccount && <button type="button" onClick={onSwitchAccount}>切換帳號</button>}
      <button type="button" onClick={home}>回到課程</button>
    </div>
  </section>;
}

export function QuizEntry({ api, courseId, classId, sittingId, moodEnabled = false, prescriptionEnabled = false, live = quizLive, onSwitchAccount }: {
  api: API; courseId: string; classId: string; sittingId?: string; moodEnabled?: boolean; prescriptionEnabled?: boolean; live?: QuizLive; onSwitchAccount?: () => void;
}) {
  const [signal, setSignal] = useState<QuizSignal | null>(null);
  const [hidden, setHidden] = useState(document.hidden);
  const [pendingMood, setPendingMood] = useState<string>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const terminal = useRef(false);
  const clearPendingMood = useCallback(() => setPendingMood(undefined), []);
  useEffect(() => {
    if (sittingId || !moodEnabled) return;
    let active = true;
    void api.call<{ sittingId: string | null }>('quizRecentMood', { courseId }).then((row) => {
      if (active && row.sittingId) setPendingMood(row.sittingId);
    }).catch(() => {}); // The live signal still covers the current sitting when this lookup fails.
    return () => { active = false; };
  }, [api, courseId, sittingId, moodEnabled]);
  useEffect(() => {
    const visibility = () => {
      setHidden(document.hidden);
      if (!document.hidden) terminal.current = false;
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  useEffect(() => {
    if (hidden || terminal.current) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const update = (next: QuizSignal | null) => {
      if (disposed) return;
      setSignal(next);
      setError('');
      if (next?.state === 'released' && (!sittingId || next.sittingId === sittingId)) {
        terminal.current = true;
        stop?.();
      }
    };
    try {
      stop = live.signal(courseId, classId)(update, (e) => { if (!disposed) setError(errorText(e)); });
      if (terminal.current) stop();
    } catch (e) {
      setError(errorText(e));
    }
    return () => { disposed = true; stop?.(); };
  }, [live, courseId, classId, sittingId, hidden, retry]);
  const recheck = useCallback(() => {
    terminal.current = false;
    void live.recheck(courseId, classId).then((next) => {
      setSignal(next);
      setError('');
    }).catch((e) => setError(errorText(e)));
    setRetry((n) => n + 1);
  }, [live, courseId, classId]);
  const activeId = sittingId || pendingMood || signal?.sittingId;
  if (!activeId) return error ? <section className="pq-student" data-ui>
    <h1>小考</h1><p role="alert">{error}</p><button type="button" onClick={recheck}>重新檢查</button>
  </section> : null;
  return <QuizRun key={activeId} api={api} courseId={courseId} sittingId={activeId}
    deep={!!sittingId} signal={signal?.sittingId === activeId ? signal : null} retry={retry} recheck={recheck}
    closePending={pendingMood === activeId ? clearPendingMood : undefined} onSwitchAccount={onSwitchAccount} prescriptionEnabled={prescriptionEnabled} />;
}

function QuizRun({ api, courseId, sittingId, deep, signal, retry, recheck, closePending, onSwitchAccount, prescriptionEnabled = false }: {
  api: API; courseId: string; sittingId: string; deep: boolean; signal: QuizSignal | null; retry: number; recheck: () => void; closePending?: () => void; onSwitchAccount?: () => void; prescriptionEnabled?: boolean;
}) {
  const transport = useMemo(() => quizStudent(api, courseId, sittingId), [api, courseId, sittingId]);
  const loadImage = useMemo(() => cachedImages(transport.image), [transport]);
  useWindowContext({ kind: 'quiz', sittingId });
  const [view, setView] = useState<QuizStudentView>();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [display, setDisplay] = useState<Answers>({});
  const [now, setNow] = useState(Date.now);
  const skew = useRef(0);
  const seq = useRef(0);
  const answers = useRef<Answers>({});
  const reading = useRef(0);
  const lastAutomatic = useRef(0);
  const writing = useRef<Promise<unknown>>(Promise.resolve());
  const ingest = useCallback((next: QuizStudentView) => {
    skew.current = next.serverAt - Date.now();
    const currentSeq = next.session?.seq ?? 0;
    if (currentSeq >= seq.current && next.session) {
      seq.current = currentSeq;
      answers.current = next.session.answers;
      setDisplay(answers.current);
    }
    setView(next);
  }, []);
  const refresh = useCallback(async () => {
    const request = ++reading.current;
    try {
      const next = await transport.get();
      if (request === reading.current) {
        if (closePending && !next.moodRequired) closePending();
        ingest(next);
        setError('');
      }
    } catch (e) {
      if (request === reading.current) {
        if (closePending) closePending();
        else {
          const message = errorText(e);
          if (deep && /撤回|尚未公告|不符|未開放/.test(message)) setView(undefined);
          setError(message);
        }
      }
    }
  }, [transport, ingest, closePending]);
  useEffect(() => {
    void refresh();
    return () => { reading.current++; };
  }, [refresh, signal?.state, signal?.deadline, signal?.opensAt, retry]);
  useVisibleInterval(() => setNow(Date.now()), 250, Boolean(view && (view.state === 'open' || view.canStart || view.opensAt)));
  const scheduled = view?.state === 'announced' && view.opensAt ? view.opensAt : 0;
  const opensIn = scheduled ? Math.max(0, Math.ceil((scheduled - (now + skew.current)) / 1000)) : 0;
  const opening = scheduled > 0 && opensIn === 0;
  // 時間一到自動向伺服器確認。各裝置錯開 1.5 秒內，避免全班同時連線；還沒開就每 3 秒再試。
  useEffect(() => {
    if (!opening) return;
    let alive = true;
    let timer = setTimeout(async function check() {
      if (!document.hidden) await refresh();
      if (alive) timer = setTimeout(check, 3000);
    }, Math.random() * 1500);
    return () => { alive = false; clearTimeout(timer); };
  }, [opening, scheduled, refresh]);
  // 候考中切回畫面時重新對時（手機時鐘可能在離開期間被改動）。
  useEffect(() => {
    if (!scheduled) return;
    const resync = () => { if (!document.hidden) void refresh(); };
    document.addEventListener('visibilitychange', resync);
    return () => document.removeEventListener('visibilitychange', resync);
  }, [scheduled, refresh]);
  // 收卷後「成績整理中」最多 30 秒：逾時自動重查一次，不永久卡住，也不做輪詢。
  const computing = view?.presenceBlock === 'computing';
  useEffect(() => {
    if (!computing) return;
    const timer = setTimeout(() => { if (!document.hidden) void refresh(); }, 31_000);
    return () => clearTimeout(timer);
  }, [computing, refresh]);
  const taking = deep && view?.session?.state === 'active';
  // 開始作答後先把情境圖片依序抓好，換題時不必等；抓不到就留給該題顯示重試。
  const taskQuestions = taking ? view?.questions : undefined;
  useEffect(() => {
    let active = true;
    void (async () => {
      for (const q of taskQuestions || []) {
        if (!active) return;
        if (q.scene?.image) await loadImage(q.scene.image).catch(() => {});
      }
    })();
    return () => { active = false; };
  }, [taskQuestions, loadImage]);
  useEffect(() => {
    if (!taking || !view) return;
    const round = view.round;
    const visit = crypto.randomUUID();
    let lastSeconds = 0;
    const send = (kind: 'leave' | 'return', episode: number, seconds?: number) =>
      transport.leave(round, visit, episode, kind, seconds);
    const leaves = new Map<number, Promise<boolean>>();
    const tracker = createLeaveTracker(document, window, (metrics) => {
      const seconds = Math.max(0, metrics.leaveSeconds - lastSeconds);
      lastSeconds = metrics.leaveSeconds;
      void (leaves.get(metrics.leaveCount) || Promise.resolve(false)).then(async (saved) => {
        if (!saved) await send('leave', metrics.leaveCount);
        await send('return', metrics.leaveCount, seconds);
      }).catch(() => {});
    }, undefined, (episode) => {
      leaves.set(episode, send('leave', episode).then(() => true, () => false));
    });
    return () => { tracker.stop(); };
  }, [taking, view?.round, transport]);

  const seconds = Math.max(0, Math.ceil(((view?.deadline || 0) - (now + skew.current)) / 1000));
  const mutate = async (kind: 'start' | 'submit' | 'automatic') => {
    if (!view || busy) return;
    setBusy(true);
    setError('');
    reading.current++;
    try {
      if (kind === 'start') ingest(await transport.start(view.round));
      else {
        await writing.current;
        const snapshot = answers.current;
        const next = await transport.save(view.round, ++seq.current, snapshot, true, kind === 'automatic');
        if (next.session?.state !== 'active') ingest(next);
        else {
          skew.current = next.serverAt - Date.now();
          setView((old) => old && { ...old, deadline: next.deadline });
        }
        setConfirming(false);
      }
    } catch (e) {
      const message = errorText(e);
      if (kind !== 'start') await refresh();
      setError(message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (deep && view?.session?.state === 'active' && view.deadline && !seconds && lastAutomatic.current !== view.deadline && !busy) {
      lastAutomatic.current = view.deadline;
      void mutate('automatic');
    }
  }, [seconds, deep, view?.session?.state, view?.deadline, busy]);

  const choose = (id: string, option: string) => {
    if (!view || busy || seconds === 0) return;
    const snapshot = { ...answers.current, [id]: option };
    answers.current = snapshot;
    setDisplay(snapshot);
    const request = ++seq.current;
    setSaving(true);
    setError('');
    writing.current = writing.current.then(async () => {
      const response = await transport.save(view.round, request, snapshot);
      skew.current = response.serverAt - Date.now();
      if (response.session?.state === 'active') {
        setView((old) => old && { ...old, deadline: response.deadline });
        if (response.savedSeq > seq.current) {
          ingest({ ...response, questions: view.questions });
          setError('答案已在另一個畫面更新');
        }
      } else {
        await refresh();
      }
    }).catch((e) => { if (request === seq.current) setError(errorText(e)); })
      .finally(() => { if (request === seq.current) setSaving(false); });
  };

  const home = () => { location.hash = courseHash(courseId); };
  const open = () => { location.hash = quizHash(courseId, sittingId); };
  const screen: QuizStudentScreen = !view ? 'waiting' :
    view.moodRequired && feedback ? 'feedback' :
    feedback ? 'feedback' : view.moodRequired ? 'mood' : view.result ? 'released' :
    taking ? (confirming ? 'confirm' : 'answering') :
    view.session?.state === 'active' ? 'ready' :
    view.session || ['closing', 'released'].includes(view.state) || (view.opensAt && view.state === 'open' && !seconds) ? 'submitted' : view.canStart ? 'ready' : 'waiting';
  useUpdateProtection(Boolean(busy || saving || confirming || taking || (view && screen === 'mood')));
  if (!view) return deep ? (error
    ? <QuizErrorAction error={error} recheck={recheck} home={home} onSwitchAccount={onSwitchAccount} />
    : <section className="pq-student" data-ui><h1>平台小考</h1><p role="status">正在確認小考…</p></section>
  ) : null;
  if (!deep && ['released', 'submitted'].includes(screen)) {
    if (!view.session) return null;
    const blockMsg = view.presenceBlock ? (view.presenceMessage || PRESENCE_STUDENT_MESSAGES[view.presenceBlock]) : '';
    return <section className="pq-student" data-ui>
      <h1>{view.title}</h1>
      <p>{view.moodRequired ? '請完成交卷後的情緒簽到。' : view.result ? '小考成績已公布。' : blockMsg || '已交卷。'}</p>
      <button type="button" className="primary" onClick={open}>{view.moodRequired ? '情緒簽到' : view.result ? '查看成績' : '查看小考'}</button>
    </section>;
  }
  const studentCard = <QuizStudentCard screen={screen} view={!deep && view.session?.state === 'active' ? { ...view, canStart: true } : view}
    seconds={seconds} opensIn={opensIn} answers={display} busy={busy} saving={saving} error={error} feedback={feedback}
    choose={choose} loadImage={loadImage} prescription={prescriptionEnabled && !api.preview ? { courseId, sittingId } : undefined}
    primary={screen === 'ready' ? (deep ? () => void mutate('start')
      : view.session?.state === 'active' ? open : () => {
        setBusy(true);
        void transport.start(view.round).then(open).catch((e) => setError(errorText(e))).finally(() => setBusy(false));
      })
      : screen === 'answering' ? () => setConfirming(true)
      : screen === 'confirm' ? () => void mutate('submit')
      : screen === 'feedback' ? () => { setFeedback(''); if (closePending) closePending(); else void refresh(); }
      : deep && ['released', 'submitted'].includes(screen) ? home : undefined}
    secondary={screen === 'confirm' ? () => setConfirming(false) : recheck}
    mood={(value) => {
      setBusy(true);
      void transport.mood(value).then((res) => { setFeedback(res.feedback); setError(''); })
        .catch((e) => setError(errorText(e))).finally(() => setBusy(false));
    }} />;
  return !deep && (screen === 'mood' || screen === 'feedback') ? <div className="pq-mood-overlay" role="dialog"
    aria-modal="true" aria-label="交卷後情緒簽到">{studentCard}</div> : studentCard;
}

export function QuizLinkPage({ api, courseId, classId, sittingId, signedIn, loading, error, accountEmail, login, onSwitchAccount, prescriptionEnabled = false }: {
  api: API; courseId: string; classId?: string; sittingId: string; prescriptionEnabled?: boolean;
  signedIn: boolean; loading: boolean; error: string; accountEmail?: string; login: () => void; onSwitchAccount?: () => void;
}) {
  const embedded = inAppBrowserName(navigator.userAgent);
  return <main className="pq-link-page">
    <FontSizePicker />
    {!signedIn ? <section className="pq-student" data-ui>
      <h1>進入小考</h1>
      {error && <p className="pq-error" role="alert">{error}</p>}
      {loading ? <p role="status">正在確認登入身分…</p> : embedded ? <>
        <p>請在 Safari 或 Chrome 開啟連結，再用學校 Google 帳號登入。</p>
        <button type="button" onClick={() => void navigator.clipboard.writeText(location.href)}>複製小考連結</button>
      </> : <button className="primary" type="button" onClick={login}>使用學校 Google 帳號登入</button>}
    </section> : loading && !classId ? <section className="pq-student" data-ui><h1>正在確認課程</h1></section>
      : classId ? <QuizEntry api={api} courseId={courseId} classId={classId} sittingId={sittingId} onSwitchAccount={onSwitchAccount} prescriptionEnabled={prescriptionEnabled} />
      : <section className="pq-student" data-quiz-screen="error" data-ui>
        <h1>帳號或班級不符</h1>
        <p className="pq-error" role="alert">{accountEmail ? `目前登入帳號（${accountEmail}）未列入此課程名冊，或此課程尚未開放小考。` : '請確認課程與登入帳號。'}</p>
        <div className="pq-actions">
          {onSwitchAccount && <button type="button" onClick={onSwitchAccount}>切換帳號</button>}
          <button type="button" onClick={() => { location.hash = ''; }}>回到首頁</button>
        </div>
      </section>}
  </main>;
}
