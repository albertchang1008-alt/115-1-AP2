import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, RefreshCw } from 'lucide-react';
import Papa from 'papaparse';
import {
  Activity,
  Course,
  Unit,
  completion,
  normalizeProgress,
  forClass,
  parseCourseTime,
} from '../shared/model';
import {
  CompletionStudent,
  ChapterCellStatus,
  ChapterRate,
  boardStatuses,
  boardStudents,
  chapterCellLabel,
  chapterCellState,
  chapterDetailItems,
  chapterStateLabels,
  currentClassCourse,
  detailItemVisible,
  markFirstPass,
  maskStudentId,
  matrixCsv,
  recordedMaterial,
  projectionName,
  readBoardPreferences,
  saveBoardPreferences,
  statusMatrix,
  uniqueColumns,
} from '../shared/completionBoard';
import { rowsSummary, unpackBoard, type BoardPayload, type BoardResponse, type BoardSummary } from '../shared/completionBase';
import { answerReminders, reminderText, type Reminder } from '../shared/completionDetail';
import { integrityReasonText } from '../shared/answerIntegrity';
import { CompletionActivity } from './CompletionActivity';
import { StudentUsagePanel, UsageCell, UsageHeading, UsageShares, UsageTotal, usageColumns, usageCsv, type UsageState } from './CompletionUsage';
import type { ClassUsage } from '../shared/studentUsage';
import type { API } from './service';

interface ClassCache {
  course: Course;
  rows: CompletionStudent[];
  loadedAt: number;
}
/** 載入期間課程或名冊改變時整次作廢，不把兩版名冊拼成一班。 */
class RosterChanged extends Error {}
export async function loadCompletionClass(
  api: API,
  courseId: string,
  classId: string,
  onPage: (n: number) => void,
): Promise<ClassCache> {
  try {
    return await loadPages(api, courseId, classId, onPage);
  } catch (e) {
    if (!(e instanceof RosterChanged)) throw e;
    return loadPages(api, courseId, classId, onPage); // 自動重新載入一次
  }
}
async function loadPages(
  api: API,
  courseId: string,
  classId: string,
  onPage: (n: number) => void,
): Promise<ClassCache> {
  const rows: CompletionStudent[] = [],
    cursors = new Set<string>();
  let after = '',
    published: Course | undefined,
    rosterKey: string | undefined;
  do {
    const page = await api.call<{
      course: Course;
      rows: CompletionStudent[];
      next: string | null;
      rosterKey?: string;
    }>('getCompletion', { courseId, classId, after });
    if (!page.course) throw Error('完成度回應缺少學生端課程，請重新更新。');
    if (published && JSON.stringify(page.course) !== JSON.stringify(published))
      throw Error('載入期間課程已重新更新到學生端，請重新更新。');
    if (published && page.rosterKey !== rosterKey)
      throw new RosterChanged('載入期間名冊有變動，請重新載入。');
    published = page.course;
    rosterKey = page.rosterKey;
    rows.push(
      ...page.rows.map((r) => ({ ...r, classId, progress: normalizeProgress(r.progress) })),
    );
    onPage(rows.length);
    after = page.next || '';
    if (after && cursors.has(after)) throw Error('完成度分頁游標重複，請重新更新。');
    cursors.add(after);
  } while (after);
  return { course: published!, rows, loadedAt: Date.now() };
}
export function downloadCsv(filename: string, rows: Record<string, unknown>[]) {
  const url = URL.createObjectURL(
    new Blob(['\ufeff' + Papa.unparse(rows)], { type: 'text/csv;charset=utf-8' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
export const symbols = { notOpen: '⊘', done: '●', inProgress: '◐', notStarted: '○' };
const shortDue = (date: string) =>
  date
    ? new Date(parseCourseTime(date)).toLocaleDateString('zh-TW', {
        timeZone: 'Asia/Taipei',
        month: 'numeric',
        day: 'numeric',
      })
    : '無期限';
const fullTime = (time: number) =>
  new Date(time).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' });
function rateText(rate?: ChapterRate) {
  return rate?.percent == null ? '—' : `${Math.round(rate.percent)}%`;
}
function rateStyle(rate?: ChapterRate) {
  return rate?.percent == null || !rate.required
    ? undefined
    : { backgroundColor: `hsl(200 55% ${97 - rate.percent * 0.28}%)`, color: '#17384c' };
}

const weekday = '日一二三四五六',
  pad = (n: number) => String(n).padStart(2, '0');
/** 11/5（四）20:31（台北時間）。 */
export function shortTime(time: number) {
  const d = new Date(time + 8 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${weekday[d.getUTCDay()]}）${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
const clock = (time: number) => shortTime(time).replace(/^.*）/, ''),
  rowTime = (time: number) => shortTime(time).replace(/（.）/, ' ');
/** 今天 07:58／昨天 21:15／12/21 20:14（台北時間）。 */
export function recentTime(time: number, now: number) {
  const day = (t: number) => Math.floor((t + 8 * 3600000) / 86400000),
    ago = day(now) - day(time);
  return ago === 0 ? `今天 ${clock(time)}` : ago === 1 ? `昨天 ${clock(time)}` : rowTime(time);
}
function Summary({ parts }: { parts: (string | false | undefined | null)[] }) {
  const shown = parts.filter(Boolean) as string[];
  return shown.length ? (
    <p className="history-summary">
      {shown.map((x, i) => (
        <span key={i}>
          {i > 0 && <span className="history-sep">｜</span>}
          {x}
        </span>
      ))}
    </p>
  ) : null;
}
/** 點「▼ 細目」才呼叫後端；同一次開啟明細只讀一次。 */
function useDetail<T>(load: () => Promise<T>) {
  const [open, setOpen] = useState(false),
    [data, setData] = useState<T | null>(null),
    [error, setError] = useState('');
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !data) {
      setError('');
      load().then(setData, (e) => setError((e as Error).message || '讀取失敗'));
    }
  };
  return { open, data, error, toggle };
}
function DetailToggle({ open, toggle, label }: { open: boolean; toggle: () => void; label: string }) {
  return (
    <button type="button" className="history-toggle" aria-expanded={open} aria-label={`${open ? '收起' : '展開'}${label}細目`} onClick={toggle}>
      {open ? '▲ 收起' : '▼ 細目'}
    </button>
  );
}
interface AttemptRow { clientAt: number; score: number; mode: string; full: boolean; leftScreen?: boolean }
const attemptKind = (r: AttemptRow) =>
  r.mode === 'quiz' ? (r.full ? (r.leftScreen ? '離開畫面' : '完整') : '部分') : r.mode === 'flashcard' ? '閃卡' : '複習';
export function CategoryHistory({ api, courseId, uid, unit, entry }: {
  api: API; courseId: string; uid?: string | null; unit: Unit;
  entry?: { best: number; attempts: number; updatedAt: number; passedAt?: number };
}) {
  const passed = !!unit.bankVersion && (entry?.best ?? -1) >= unit.threshold;
  const detail = useDetail(() =>
    api.call<{ rows: AttemptRow[]; total: number; truncated: boolean }>('getStudentUnitAttempts', { courseId, uid, unitId: unit.id }),
  );
  const rows = detail.data ? markFirstPass(detail.data.rows, unit.threshold) : [];
  const offset = detail.data ? detail.data.total - detail.data.rows.length : 0;
  return (
    <section>
      <div className="history-head">
        <h4>{unit.title}</h4>
        {!!uid && !!entry?.attempts && <DetailToggle open={detail.open} toggle={detail.toggle} label={unit.title} />}
      </div>
      <p>
        <span className={`history-pill ${passed ? 'is-done' : 'is-todo'}`}>{passed ? '已達標' : '未達標'}</span>
      </p>
      {entry?.attempts ? (
        <Summary
          parts={[
            !!entry.passedAt && `首次達標：${shortTime(entry.passedAt)}`,
            `作答 ${entry.attempts} 次`,
            `最高 ${entry.best < 0 ? '—' : entry.best} 分${passed ? '' : `（門檻 ${unit.threshold}）`}`,
            !!entry.updatedAt && `最近 ${shortTime(entry.updatedAt)}`,
          ]}
        />
      ) : (
        <p className="muted">尚未作答（門檻 {unit.threshold}）</p>
      )}
      {!unit.bankVersion && <p className="muted">題庫未更新到學生端，不列入測驗完成條件。</p>}
      {detail.open && (
        <div className="history-detail">
          {detail.error ? <p className="muted">讀取失敗：{detail.error}</p> : !detail.data ? <p className="muted">讀取中…</p> : !rows.length ? <p className="muted">沒有作答紀錄。</p> : (
            <table>
              <thead><tr><th>次</th><th>時間</th><th>分數</th><th>方式</th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>{offset + i + 1}</td>
                    <td>{rowTime(r.clientAt)}</td>
                    <td className={r.firstPass ? 'history-ok' : undefined}>{r.score}{r.firstPass && ' ✓ 達標'}</td>
                    <td>{attemptKind(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {detail.data?.truncated && <p className="muted">只列最近 {detail.data.rows.length} 次。</p>}
        </div>
      )}
    </section>
  );
}
interface SessionRow { startedAt: number; lastAt: number; completedAt?: number; maxLevel?: number; estimated?: true }
export function ActivityHistory({ api, courseId, uid, chapterName, activity, done, updatedAt, position, history, legacyUnitId }: {
  api: API; courseId: string; uid?: string | null; chapterName: string; activity: Activity; done: boolean; updatedAt?: number; position: number;
  history?: { opens: number; completions: number; firstCompletedAt?: number; lastAt?: number; estimated?: true };
  legacyUnitId?: string;
}) {
  const interactive = activity.type === 'html' && activity.tracking === 'interactive';
  const recorded = interactive && recordedMaterial(activity.materialVersion);
  const detail = useDetail(() =>
    api.call<{ found: boolean; sessions: SessionRow[]; nodeTotal?: number }>('getActivitySessions', {
      courseId, uid, chapterName, activityId: activity.id, ...(legacyUnitId ? { unitId: legacyUnitId } : {}),
    }),
  );
  const pill = <span className={`history-pill ${done ? 'is-done' : 'is-todo'}`}>{done ? '已完成' : '未完成'}</span>;
  const progressText = !done && activity.type === 'html' && position > 0 ? `節點 ${position}${activity.nodeTotal ? `／${activity.nodeTotal}` : ''}` : '';
  return (
    <section>
      <div className="history-head">
        <h4>
          {activity.title || activity.id}
          {activity.type === 'youtube' && <small className="muted">（YouTube）</small>}
        </h4>
        {recorded && !!uid && !!history?.opens && <DetailToggle open={detail.open} toggle={detail.toggle} label={activity.title || activity.id} />}
      </div>
      {!interactive ? (
        <p>
          {done ? '已完成' : '未完成'}
          {done && !!updatedAt && `｜紀錄時間：${fullTime(updatedAt)}`}
        </p>
      ) : !recorded ? (
        <>
          <p>{pill}</p>
          <p className="muted">次數與時間：上線前未記錄{progressText && `｜進度：${progressText}`}</p>
        </>
      ) : (
        <>
          <p>{pill}</p>
          {history?.opens ? (
            <Summary
              parts={[
                !!history.firstCompletedAt && `首次完成：${shortTime(history.firstCompletedAt)}`,
                `開啟 ${history.opens} 次${history.estimated ? '（含推估）' : ''}`,
                `走完 ${history.completions} 次`,
                !!history.lastAt && `最近 ${shortTime(history.lastAt)}`,
                progressText,
              ]}
            />
          ) : (
            <p className="muted">{done || position > 0 ? '次數尚未補登' : '尚未開啟'}{progressText && `｜進度：${progressText}`}</p>
          )}
        </>
      )}
      {detail.open && (
        <div className="history-detail">
          {detail.error ? <p className="muted">讀取失敗：{detail.error}</p> : !detail.data ? <p className="muted">讀取中…</p> : !detail.data.sessions.length ? <p className="muted">上線前未記錄。</p> : (
            <table>
              <thead><tr><th>次</th><th>開始</th><th>結果</th></tr></thead>
              <tbody>
                {detail.data.sessions.map((r, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{rowTime(r.startedAt)}{r.estimated && <small className="history-est">推估</small>}</td>
                    <td className={r.completedAt ? 'history-ok' : undefined}>
                      {r.completedAt ? `走完 ${clock(r.completedAt)}` : r.maxLevel ? `停在第 ${r.maxLevel} 關` : '已開始'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!!detail.data?.sessions.length && detail.data.sessions.length >= 50 && <p className="muted">只保留最近 50 次。</p>}
        </div>
      )}
    </section>
  );
}

function BoardDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const origin = document.activeElement as HTMLElement;
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
      if (e.key === 'Tab') {
        const controls = [
          ...(panel.current?.querySelectorAll<HTMLElement>(
            'button,a,input,select,[tabindex="0"]',
          ) || []),
        ];
        if (!controls.length) return;
        const first = controls[0],
          last = controls.at(-1)!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      origin?.focus();
    };
  }, []);
  return (
    <div
      className="modalshade completion-shade"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        ref={panel}
        className="modal completion-popover"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="sectionhead">
          <h2>{title}</h2>
          <button onClick={close}>關閉</button>
        </div>
        {children}
      </section>
    </div>
  );
}
const averageText = (s: BoardSummary | null | undefined) =>
  s?.averageDone == null
    ? '—'
    : `${s.averageDone.toFixed(1)}／${Number(s.requiredTotal?.toFixed(1))}`;
const allDoneText = (s: BoardSummary | null | undefined) => (s?.requiredTotal ? String(s.allDone) : '—');

export default function CompletionBoard({
  course,
  api,
  notify,
  renderStudentDetail,
  onNavigate,
}: {
  course: Course;
  api: API;
  notify: (s: string) => void;
  renderStudentDetail: (course: Course, student: CompletionStudent, close: () => void) => ReactNode;
  onNavigate?: (tab: string) => void;
}) {
  const [board, setBoard] = useState<BoardResponse | null>(null),
    [boardBusy, setBoardBusy] = useState(false),
    [boardError, setBoardError] = useState('');
  const [cache, setCache] = useState<Record<string, ClassCache>>({}),
    [cl, setCl] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(''),
    [error, setError] = useState('');
  // 使用紀錄與成績進度分開讀取，讀不到時不影響明細。
  const [usages, setUsages] = useState<Record<string, UsageState>>({}),
    usageRequest = useRef({ n: 0, latest: {} as Record<string, number> });
  const [view, setView] = useState<'units' | 'activity'>('units'),
    [search, setSearch] = useState(''),
    [sort, setSort] = useState('studentId'),
    [onlyOverdue, setOnlyOverdue] = useState(false),
    [onlyReminder, setOnlyReminder] = useState(false);
  const [student, setStudent] = useState<CompletionStudent | null>(null),
    [cell, setCell] = useState<{ student: CompletionStudent; name: string } | null>(null),
    [reminderOf, setReminderOf] = useState<CompletionStudent | null>(null),
    [usageFor, setUsageFor] = useState<CompletionStudent | null>(null),
    [dueOf, setDueOf] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<ChapterCellStatus[]>(
      () => readBoardPreferences(() => window.localStorage).statuses,
    ),
    // 遮名預設開啟且不記憶：重新整理或下次開啟一律回到遮名。
    [showNames, setShowNames] = useState(false);
  const displayName = (name: string) => (showNames ? name : projectionName(name)),
    displayId = (id: string) => (showNames ? id : maskStudentId(id));
  const className = (id: string) => course.classNames?.[id] || id;
  const allStatuses = boardStatuses.every((s) => statuses.includes(s)),
    statusText = statuses.map((s) => chapterStateLabels[s]).join('、');
  function toggleStatus(status: ChapterCellStatus, on: boolean) {
    const next = boardStatuses.filter((s) => (s === status ? on : statuses.includes(s)));
    if (!next.length) return;
    setStatuses(next);
    saveBoardPreferences(() => window.localStorage, { statuses: next });
  }

  // 換課程、換班或離開後，較晚回來的舊回應一律丟棄。
  const boardRequest = useRef(0),
    classRequest = useRef(0);
  /** 權限被收回或登入失效：畫面上和記憶體裡的學生資料全部清掉。其他錯誤保留上次結果。 */
  function denied(e: unknown) {
    if (!/permission-denied|unauthenticated/.test(String((e as { code?: string })?.code))) return false;
    boardRequest.current++;
    classRequest.current++;
    usageRequest.current.latest = {};
    setBoard(null);
    setCache({});
    setUsages({});
    setCl(null);
    setCell(null);
    setStudent(null);
    setReminderOf(null);
    setUsageFor(null);
    setDueOf(null);
    setBusy(false);
    setBoardBusy(false);
    setLoading('');
    setBoardError((e as Error).message);
    return true;
  }
  async function loadBoard() {
    const ticket = ++boardRequest.current;
    setBoardBusy(true);
    setBoardError('');
    try {
      const result = unpackBoard(await api.call<BoardPayload>('getCompletionBoard', { courseId: course.id }));
      if (ticket === boardRequest.current) setBoard(result);
    } catch (e) {
      if (ticket === boardRequest.current && !denied(e)) setBoardError((e as Error).message);
    } finally {
      if (ticket === boardRequest.current) setBoardBusy(false);
    }
  }
  async function loadUsage(classId: string) {
    // 各班分開記號：切到別班時，原班的結果回來仍可存下；換課程才全部作廢。
    const requests = usageRequest.current,
      ticket = ++requests.n,
      current = () => requests.latest[classId] === ticket;
    requests.latest[classId] = ticket;
    setUsages((old) => ({ ...old, [classId]: { data: old[classId]?.data, loading: true } }));
    try {
      const data = await api.call<ClassUsage>('getClassPlatformUsage', { courseId: course.id, classId });
      if (current()) setUsages((old) => ({ ...old, [classId]: { data } }));
    } catch (e) {
      if (current() && !denied(e)) setUsages((old) => ({ ...old, [classId]: { error: (e as Error).message } }));
    }
  }
  async function loadClass(classId: string, rebuild = false) {
    const ticket = ++classRequest.current,
      current = () => ticket === classRequest.current;
    setBusy(true);
    setError('');
    setCell(null);
    setStudent(null);
    setReminderOf(null);
    setUsageFor(null);
    void loadUsage(classId);
    try {
      if (rebuild) {
        setLoading('重算本班完成度…');
        const r = await api.call<BoardPayload>('getCompletionBoard', {
          courseId: course.id,
          classId,
          rebuild: true,
        });
        if (!current()) return;
        if (r.incomplete) notify('本班重算沒有完成，各班比較仍是上次結果。');
      }
      setLoading('讀取學生進度…');
      const result = await loadCompletionClass(api, course.id, classId, (n) => {
        if (current()) setLoading(`讀取學生進度：${n} 人`);
      });
      if (current()) setCache((old) => ({ ...old, [classId]: result }));
    } catch (e) {
      if (current() && !denied(e)) setError((e as Error).message);
    } finally {
      if (current()) {
        setBusy(false);
        setLoading('');
      }
    }
  }
  useEffect(() => {
    setBoard(null);
    setCache({});
    setUsages({});
    setUsageFor(null);
    setCl(null);
    setBusy(false);
    setLoading('');
    setError('');
    setCell(null);
    setStudent(null);
    setReminderOf(null);
    setDueOf(null);
    setShowNames(false);
    void loadBoard();
    return () => {
      boardRequest.current++;
      classRequest.current++;
      usageRequest.current.latest = {};
    };
  }, [course.id]);

  function enter(classId: string) {
    classRequest.current++;
    setBusy(false);
    setLoading('');
    setError('');
    setCl(classId);
    setSearch('');
    setSort('studentId');
    setOnlyOverdue(false);
    setOnlyReminder(false);
    setCell(null);
    setStudent(null);
    setReminderOf(null);
    setUsageFor(null);
// 完成率相同不代表名單相同，每次進入都重新讀取，也不先顯示舊名單。
    setCache({});
    void loadClass(classId);
  }
  function back() {
    classRequest.current++;
    setBusy(false);
    setLoading('');
    setCl(null);
    setCell(null);
    setStudent(null);
    setReminderOf(null);
    void loadBoard();
  }

  // ---- 各班比較 ----
  const summaries = (board?.classes || []).flatMap((x) => (x.summary ? [x.summary] : []));
  const columns = (board?.chapters || []).filter(({ name }) => summaries.some((s) => !!s.rates[name]));
  const columnRate = (name: string) =>
    board?.total?.rates[name] || summaries.find((s) => s.rates[name])?.rates[name];
  const optional = (name: string) => !columnRate(name)?.required;
  const latestAt = Math.max(0, ...(board?.classes || []).filter((x) => x.status === 'ok').map((x) => x.updatedAt));
  const classNote = (x: BoardResponse['classes'][number]) =>
    x.status === 'stale'
      ? `未更新，上次結果 ${shortTime(x.updatedAt)}`
      : x.duplicateAccounts > 0
        ? `名冊有 ${x.duplicateAccounts} 筆重複帳號`
        : '';
  const comparisonCsv = () => {
    const names = uniqueColumns(
      columns.map(({ name, title }) => ({ name, label: title + (optional(name) ? '（選看）' : '') })),
      ['班級', '人數', '全部完成', '平均完成', '資料時間'],
    );
    const row = (label: string, s: BoardSummary | null, at: string) => ({
      班級: label,
      人數: s?.count ?? '無法取得',
      全部完成: allDoneText(s),
      平均完成: averageText(s),
      ...Object.fromEntries(
        columns.map(({ name }) => [names.get(name)!, rateText(s?.rates[name]) + (!optional(name) && s?.rates[name]?.required === false ? '（選看）' : '')]),
      ),
      資料時間: at,
    });
    return [
      ...(board!.total ? [row('全部班級', board!.total, board!.incomplete ? '不完整' : fullTime(latestAt))] : []),
      ...board!.classes.map((x) =>
        row(
          className(x.classId),
          x.summary,
          x.status === 'ok' ? fullTime(x.updatedAt) : x.status === 'stale' ? `上次結果 ${fullTime(x.updatedAt)}` : '無法取得',
        ),
      ),
    ];
  };
  const rows = [
    ...(board?.total
      ? [{ id: '', label: '全部班級', summary: board.total as BoardSummary | null, note: board.incomplete ? '不完整' : '' }]
      : []),
    ...(board?.classes || []).map((x) => ({
      id: x.classId,
      label: className(x.classId),
      summary: x.summary,
      note: classNote(x),
    })),
  ];

  // ---- 班級明細 ----
  const now = Date.now(),
    selected = cl ? cache[cl] : undefined;
  const detail = useMemo(() => {
    if (!cl || !selected) return null;
    const students = boardStudents(selected.rows),
      boardCourse = currentClassCourse(selected.course, cl);
    return {
      students,
      boardCourse,
      visible: forClass(selected.course, cl),
      summary: rowsSummary(selected.course, cl, students),
      reminders: answerReminders(boardCourse, cl, students),
    };
  }, [cl, selected]);
  const reminder = (s: CompletionStudent): Reminder | undefined =>
    s.uid ? detail?.reminders.byStudent.get(s.uid) : undefined;
  const wanted = search.trim().toLocaleLowerCase();
  const searched = (detail?.students || []).filter(
    (r) =>
      `${r.name} ${r.studentId}`.toLocaleLowerCase().includes(wanted) && (!onlyReminder || !!reminder(r)),
  );
  const matrix = detail
      ? statusMatrix(detail.boardCourse, searched, statuses, now, onlyOverdue)
      : { rows: [], chapters: [] },
    chapters = matrix.chapters;
  // 「完成 x／y」固定為應完成的單元數，不隨狀態篩選改變。
  const fraction = (s: CompletionStudent) => completion(detail!.boardCourse, s.progress);
  const filtered = [...matrix.rows].sort((a, b) => {
    const byId = a.student.studentId.localeCompare(b.student.studentId, 'zh-TW', { numeric: true });
    return sort === 'done'
      ? fraction(a.student).done - fraction(b.student).done || byId
      : sort === 'overdue'
        ? b.overdue - a.overdue || byId
        : byId;
  });
  const usage: UsageState = (cl && usages[cl]) || {};
  const classIds = [...(board?.classes.map((x) => x.classId) || []), ...(board?.testClasses || [])];

  function cellDetail(student: CompletionStudent, name: string) {
    const boardCourse = detail!.boardCourse,
      chapter = chapters.find((c) => c.name === name)?.chapter,
      { categories, activities } = chapterDetailItems(boardCourse, name, student.progress),
      shownCategories = categories.filter((x) => detailItemVisible(x.done, statuses)),
      shownActivities = activities.filter((x) => detailItemVisible(x.done, statuses)),
      passed = categories.filter((x) => x.done).length,
      completed = activities.filter((x) => x.done).length,
      allDone = categories.every((x) => x.done || !x.unit.bankVersion) && completed === activities.length;
    const hiddenNote = (n: number, what: string) =>
      n > 0 && <p className="muted">依篩選隱藏 {n} 項{what}。</p>;
    return (
      <>
        <p>狀態：{chapterCellLabel(chapterCellState(boardCourse, name, student.progress, now))}</p>
        <p>期限：{chapter?.dueAt ? fullTime(parseCourseTime(chapter.dueAt)) : '無期限'}</p>
        {!allStatuses && allDone && !statuses.includes('done') && <p>本章已全部完成。</p>}
        <h3>
          題目分類（已達標 {passed}／{categories.length}）
        </h3>
        <div className="completion-category-list">
          {shownCategories.map(({ unit: u, entry: p }) => (
            <CategoryHistory key={u.id} api={api} courseId={course.id} uid={student.uid} unit={u} entry={p} />
          ))}
        </div>
        {hiddenNote(categories.length - shownCategories.length, '題目分類')}
        <h3>
          必做活動（已完成 {completed}／{activities.length}）
        </h3>
        {!activities.length ? (
          <p className="muted">本章沒有必做活動。</p>
        ) : (
          <div className="completion-category-list">
            {shownActivities.map(({ activity, done, updatedAt, position, history, legacyUnitId }) => (
              <ActivityHistory key={activity.id} api={api} courseId={course.id} uid={student.uid} chapterName={name}
                activity={activity} done={done} updatedAt={updatedAt} position={position} history={history} legacyUnitId={legacyUnitId} />
            ))}
          </div>
        )}
        {hiddenNote(activities.length - shownActivities.length, '必做活動')}
      </>
    );
  }

  const comparison = (
    <>
      <header className="pageheading">
        <div>
          <span className="eyebrow">LEARNING PROGRESS</span>
          <h1>完成度看板</h1>
          <p>點班級可看每位學生的完成情形。</p>
        </div>
      </header>
      <section className="panel">
        <div className="sectionhead completion-head">
          <h2>
            各班比較{board && <small className="muted"> 目前單元（{columns.length} 個）</small>}
          </h2>
          <button
            disabled={!board || !board.classes.length}
            onClick={() => downloadCsv('各班比較.csv', comparisonCsv())}
          >
            <Download size={16} />
            匯出 CSV
          </button>
        </div>
        <div className="completion-status-row">
          {boardBusy ? (
            <p role="status" className="completion-chip is-busy">
              {board ? '更新中…' : '正在計算各班完成度…'}
            </p>
          ) : boardError ? (
            <p role="alert" className="completion-chip is-warning">
              沒有更新：{boardError}
              {board && '。下方是上次讀到的結果。'}
            </p>
          ) : (
            board && (
              <p role="status" className={'completion-chip' + (board.incomplete ? ' is-warning' : '')}>
                {board.incomplete
                  ? '部分班級沒有更新，全部班級的數字不完整'
                  : latestAt
                    ? `● 已更新到最新進度・${clock(latestAt)}`
                    : '沒有可顯示的班級'}
              </p>
            )
          )}
          {!boardBusy && (
            <button className="completion-link" onClick={() => void loadBoard()}>
              <RefreshCw size={16} />
              重新整理
            </button>
          )}
        </div>
        {board && (
          <>
            <div className="tablewrap completion-tablewrap completion-compare">
              <table aria-label="各班完成度比較">
                <thead>
                  <tr>
                    <th className="completion-identity">班級</th>
                    <th>人數</th>
                    <th>全部完成</th>
                    <th>平均完成</th>
                    {columns.map(({ name, title }) => {
                      const due = columnRate(name)?.dueAt || '';
                      return (
                        <th key={name}>
                          {title}
                          {optional(name) && <small className="block">選看</small>}
                          {due === '各班不同' ? (
                            <button className="completion-link" onClick={() => setDueOf(name)}>
                              各班期限不同
                            </button>
                          ) : (
                            <small className="block" title={due ? fullTime(parseCourseTime(due)) : undefined}>
                              {shortDue(due)}
                            </small>
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ id, label, summary, note }) => (
                    <tr
                      key={id || 'total'}
                      className={id ? 'completion-classrow' : 'completion-total'}
                      onClick={id ? () => enter(id) : undefined}
                    >
                      <th scope="row" className="completion-identity">
                        {id ? (
                          <button
                            className="completion-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              enter(id);
                            }}
                          >
                            {label} ›
                          </button>
                        ) : (
                          label
                        )}
                        {note && <small className="block completion-note">{note}</small>}
                      </th>
                      {!summary ? (
                        <td colSpan={3 + columns.length}>無法取得，請稍後重新整理</td>
                      ) : (
                        <>
                          <td>{summary.count}</td>
                          <td>{allDoneText(summary)}</td>
                          <td>{averageText(summary)}</td>
                          {columns.map(({ name }) => (
                            <td key={name} style={id ? rateStyle(summary.rates[name]) : undefined}>
                              {rateText(summary.rates[name])}
                              {!optional(name) && summary.rates[name]?.required === false && (
                                <small className="block">選看</small>
                              )}
                            </td>
                          ))}
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="completion-cards" aria-label="各班完成度比較卡片">
              {rows.map(({ id, label, summary, note }) => (
                <li key={id || 'total'} className={id ? '' : 'completion-total'}>
                  <h3>
                    {id ? (
                      <button className="completion-link" onClick={() => enter(id)}>
                        {label}
                      </button>
                    ) : (
                      label
                    )}
                    {summary && <small className="muted"> {summary.count} 人</small>}
                  </h3>
                  {note && <p className="completion-note">{note}</p>}
                  {!summary ? (
                    <p>無法取得，請稍後重新整理</p>
                  ) : (
                    <dl>
                      <dt>全部完成</dt>
                      <dd>{summary.requiredTotal ? `${summary.allDone} 人` : '—'}</dd>
                      <dt>平均完成</dt>
                      <dd>{averageText(summary)}</dd>
                      {columns.map(({ name, title }) => (
                        <div key={name} className="completion-card-row">
                          <dt>
                            {title}
                            {(optional(name) || summary.rates[name]?.required === false) && (
                              <small className="muted">（選看）</small>
                            )}
                          </dt>
                          <dd>{rateText(summary.rates[name])}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </li>
              ))}
            </ul>
            {!board.classes.length && <p>課程尚無班級。</p>}
            {board.testClasses.length > 0 && (
              <p className="muted">
                test 班不列入加總。
                {board.testClasses.map((id) => (
                  <button key={id} className="completion-link" onClick={() => enter(id)}>
                    查看 {className(id)} 班
                  </button>
                ))}
              </p>
            )}
          </>
        )}
      </section>
    </>
  );

  const nameToggle = (
    <label className="completion-filter">
      <input type="checkbox" checked={showNames} onChange={(e) => setShowNames(e.target.checked)} />
      顯示姓名
    </label>
  );
  const unitsView = detail && cl && (
    <section className="panel">
      <div className="toolbar completion-toolbar">
        <input
          aria-label="搜尋學生"
          placeholder="搜尋姓名／學號"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label>
          排序：
          <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="studentId">學號</option>
            <option value="done">完成數少→多</option>
            <option value="overdue">逾期數多→少</option>
          </select>
        </label>
        <label className="completion-filter">
          <input type="checkbox" checked={onlyOverdue} onChange={(e) => setOnlyOverdue(e.target.checked)} />
          只看有逾期
        </label>
        <label className="completion-filter">
          <input type="checkbox" checked={onlyReminder} onChange={(e) => setOnlyReminder(e.target.checked)} />
          只看有提醒
        </label>
        {nameToggle}
        <span className="completion-actions">
          <button disabled={busy} onClick={() => void loadClass(cl, true)}>
            <RefreshCw size={16} />
            立即重算本班
          </button>
          <button
            // 匯出全班目前單元，不受搜尋、排序與狀態篩選影響。
            title="匯出包含完整姓名及學號"
            disabled={busy}
            onClick={() =>
              downloadCsv(`${className(cl)}完成度.csv`, matrixCsv(detail.boardCourse, cl, detail.students, now, usageColumns(usage.data)).map((r, i) => ({
                ...r,
                ...usageCsv(usage.data, detail.students[i]),
              })))
            }
          >
            <Download size={16} />
            匯出 CSV
          </button>
        </span>
      </div>
      <div className="toolbar completion-toolbar completion-status-filter">
        <fieldset>
          <legend>顯示狀態</legend>
          {boardStatuses.map((status) => (
            <label key={status} className="completion-filter">
              <input
                type="checkbox"
                checked={statuses.includes(status)}
                disabled={statuses.length === 1 && statuses.includes(status)}
                onChange={(e) => toggleStatus(status, e.target.checked)}
              />
              {symbols[status]} {chapterStateLabels[status]}
            </label>
          ))}
        </fieldset>
      </div>
      <p className="completion-legend">
        <span className="completion-overdue-label">逾：逾期未完成</span>
        <span className="muted">● 逾：逾期完成</span>
        {!allStatuses && <span>空白：依篩選隱藏</span>}
      </p>
      <div className="tablewrap completion-tablewrap completion-detail">
        <table aria-label={`${cl}學生單元矩陣`}>
          <thead>
            <tr>
              <th className="completion-identity">姓名／學號</th>
              <th>完成</th>
              {chapters.map(({ name, chapter }) => (
                <th key={name}>
                  {chapter.title || name}
                  {!chapter.required && <small className="block">選看</small>}
                  <small className="block" title={chapter.dueAt}>
                    {shortDue(chapter.dueAt)}
                  </small>
                </th>
              ))}
              <th>
                <UsageHeading usage={usage} />
              </th>
              <th>作答提醒</th>
              <th>紀錄</th>
            </tr>
          </thead>
          <tbody>
            <tr className="completion-total">
              <th className="completion-identity">全班完成率</th>
              <td>{averageText(detail.summary)}</td>
              {chapters.map(({ name }) => (
                <td key={name}>{rateText(detail.summary.rates[name])}</td>
              ))}
              <td>
                <UsageTotal usage={usage} students={detail.students} />
              </td>
              <td>{detail.reminders.people ? `${detail.reminders.people} 人` : '—'}</td>
              <td>—</td>
            </tr>
            {filtered.map((row) => {
              const r = row.student,
                n = fraction(r),
                texts = reminderText(reminder(r));
              return (
                <tr key={r.email || r.studentId}>
                  <th scope="row" className="completion-identity">
                    <span className="completion-board-name">{displayName(r.name)}</span>
                    <small className="block">
                      {displayId(r.studentId)}
                      {!r.uid && '・尚無帳號'}
                    </small>
                  </th>
                  <td className="completion-fraction">
                    {n.done}／{n.total}
                  </td>
                  {chapters.map(({ name, chapter }) => {
                    const state = row.cells.get(name);
                    if (!state) return <td key={name} className="completion-hidden-cell" />;
                    const label = chapterCellLabel(state);
                    return (
                      <td key={name}>
                        <button
                          className={`completion-cell state-${state.state}${state.overdue ? ' is-overdue' : ''}${!chapter.required ? ' completion-optional' : ''}`}
                          aria-label={`${displayName(r.name)} ${chapter.title || name}：${label}`}
                          title={label}
                          onClick={() => setCell({ student: r, name })}
                        >
                          <span aria-hidden="true">{symbols[state.state]}</span>
                          {state.overdue && <small>逾</small>}
                          {state.lateDone && <small className="muted">逾</small>}
                        </button>
                      </td>
                    );
                  })}
                  <td>
                    <UsageCell usage={usage} student={r} name={displayName(r.name)} open={() => setUsageFor(r)} />
                  </td>
                  <td>
                    {texts.length ? (
                      <button className="completion-link completion-reminder" onClick={() => setReminderOf(r)}>
                        {texts.map((t) => (
                          <span key={t}>{t}</span>
                        ))}
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <button className="completion-view" onClick={() => setStudent(r)}>
                      查看
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!filtered.length && (
        <p>{detail.students.length ? '沒有符合篩選條件的學生。' : '此班名冊沒有學生。'}</p>
      )}
      <UsageShares
        usage={usage}
        students={detail.students}
        test={(board?.testClasses || []).includes(cl)}
        retry={() => void loadUsage(cl)}
      />
      <p className="muted">
        讀取時間：{fullTime(selected!.loadedAt)}。顯示 {filtered.length}／{detail.students.length} 人
        {!allStatuses && `，狀態篩選：${statusText}`}。完成與全班完成率以全班目前單元計算，不隨搜尋或篩選改變。
      </p>
      <p className="muted">
        {(board?.testClasses || []).includes(cl)
          ? 'test 班不納入作答提醒。'
          : '作答提醒只供查看，不代表作弊。點提醒可看是哪個分類、每題幾秒、離開幾次。'}
        {detail.reminders.missing > 0 &&
          `另有 ${detail.reminders.missing} 位學生的歷史時間尚待補算，可到「平台設定」補算作答時間。`}
      </p>
    </section>
  );

  const classDetail = cl && (
    <>
      <div className="toolbar completion-toolbar completion-classhead">
        <button onClick={back}>
          <ArrowLeft size={16} />
          各班比較
        </button>
        <h1>
          {className(cl)}
          {detail && `（${detail.students.length} 人）`}
        </h1>
        <label>
          切換班級：
          <select aria-label="切換班級" value={cl} onChange={(e) => enter(e.target.value)}>
            {classIds.map((id) => (
              <option key={id} value={id}>
                {className(id)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="toolbar completion-tabs" role="group" aria-label="班級明細檢視">
        <button className={view === 'units' ? 'primary' : ''} aria-pressed={view === 'units'} onClick={() => setView('units')}>
          單元總覽
        </button>
        <button className={view === 'activity' ? 'primary' : ''} aria-pressed={view === 'activity'} onClick={() => setView('activity')}>
          單一活動
        </button>
      </div>
      {loading && <p role="status">{loading}</p>}
      {error && (
        <p role="alert" className="notice warning">
          讀取失敗：{error}
          {detail && ' 下方是上次讀到的資料。'}{' '}
          <button disabled={busy} onClick={() => void loadClass(cl)}>
            重新讀取
          </button>
        </p>
      )}
      {view === 'units'
        ? unitsView
        : detail && (
            <CompletionActivity
              key={cl}
              course={detail.boardCourse}
              className={className(cl)}
              students={detail.students}
              displayName={displayName}
              displayId={displayId}
              nameToggle={nameToggle}
              openStudent={setStudent}
              onNavigate={onNavigate}
            />
          )}
    </>
  );

  const reminderDetail = reminderOf && reminder(reminderOf);
  return (
    <div className="completion-board">
      {cl ? classDetail : comparison}
      {cell && detail && (
        <BoardDialog
          title={`${displayName(cell.student.name)} · ${chapters.find((c) => c.name === cell.name)?.chapter.title || cell.name}`}
          close={() => setCell(null)}
        >
          {cellDetail(cell.student, cell.name)}
        </BoardDialog>
      )}
      {reminderOf && reminderDetail && (
        <BoardDialog title={`${displayName(reminderOf.name)} 的作答提醒`} close={() => setReminderOf(null)}>
          <p>
            <strong>只供查看，不代表作弊。</strong>
          </p>
          <div className="completion-category-list">
            {reminderDetail.items.map(({ unitId, title, medianSeconds, row }) => (
              <section key={unitId}>
                <h4>{title}</h4>
                <Summary
                  parts={[
                    row.reasons.includes('fast') && '偏快',
                    row.reasons.includes('uniform') && '每題時間平均',
                    row.invalidCount > 0 && `未列成績 ${row.invalidCount} 次`,
                  ]}
                />
                <Summary
                  parts={[
                    `第一次平均每題 ${secondsText(row.firstAverage)}`,
                    `平均每題 ${secondsText(row.average)}`,
                    `全班中位數 ${secondsText(medianSeconds)}`,
                  ]}
                />
                <p>
                  離開畫面 {row.leaveCount} 次（共 {Number(row.leaveSeconds.toFixed(1))} 秒）
                </p>
                {row.reasons.length > 0 && (
                  <p className="muted">{integrityReasonText(row).replace('僅供查看，不代表作弊。', '')}</p>
                )}
              </section>
            ))}
          </div>
        </BoardDialog>
      )}
      {usageFor?.uid && cl && (
        <BoardDialog title={`${displayName(usageFor.name)} 的使用紀錄`} close={() => setUsageFor(null)}>
          <StudentUsagePanel api={api} courseId={course.id} classId={cl} uid={usageFor.uid} />
        </BoardDialog>
      )}
      {dueOf && board && (
        <BoardDialog
          title={`${columns.find((c) => c.name === dueOf)?.title || dueOf}期限`}
          close={() => setDueOf(null)}
        >
          <ul>
            {board.classes.map(({ classId, summary }) => {
              const rate = summary?.rates[dueOf];
              return (
                <li key={classId}>
                  {className(classId)}：
                  {!rate ? '不適用此單元' : rate.dueAt ? fullTime(parseCourseTime(rate.dueAt)) : '無期限'}
                </li>
              );
            })}
          </ul>
        </BoardDialog>
      )}
      {student &&
        detail &&
        // 個人視窗跟著遮名設定；帳號仍保留供查詢。
        renderStudentDetail(
          detail.visible,
          { ...student, name: displayName(student.name), studentId: displayId(student.studentId) },
          () => setStudent(null),
        )}
    </div>
  );
}
const secondsText = (n: number | null) => (n === null ? '—' : `${Number(n.toFixed(1))} 秒`);
