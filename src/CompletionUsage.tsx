// 完成度看板：近 7 天使用、主要設備比例、一位學生的逐日使用紀錄。
import { useEffect, useRef, useState } from 'react';
import type { API } from './service';
import type { CompletionStudent } from '../shared/completionBoard';
import { taipeiDay } from '../shared/usageStats';
import {
  USAGE_WINDOW_DAYS,
  commonDevices,
  deviceShares,
  mainDevice,
  mainDeviceLabels,
  recentDays,
  type ClassUsage,
  type UsageDetail,
} from '../shared/studentUsage';
import { recentTime } from './CompletionBoard';

export type UsageState = { data?: ClassUsage; error?: string; loading?: boolean };
const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`,
  weekdayOf = (date: string) => '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()];
export const usageOf = (usage: ClassUsage | undefined, s: CompletionStudent) => (s.uid ? usage?.students[s.uid] : undefined);
/** 起算日落在近七天之內時，次數還不滿七天，不能當成整週沒來。 */
const startsWithin = (usage: ClassUsage) =>
  usage.startedAt !== null && taipeiDay(usage.startedAt) > recentDays(usage.now)[0];
export const usageStartText = (usage: ClassUsage) =>
  usage.startedAt === null ? '尚未開始記錄' : `${shortDate(taipeiDay(usage.startedAt))} 起算`;

export function UsageHeading({ usage }: { usage: UsageState }) {
  const note = usage.data && (usage.data.startedAt === null || startsWithin(usage.data)) ? usageStartText(usage.data) : '';
  return (
    <>
      近 7 天使用
      {note && <small className="block">{note}</small>}
    </>
  );
}
export function UsageTotal({ usage, students }: { usage: UsageState; students: CompletionStudent[] }) {
  if (!usage.data) return <>{usage.loading ? '讀取中' : '—'}</>;
  if (usage.data.startedAt === null) return <>—</>;
  return <>{students.filter((s) => usageOf(usage.data, s)?.days).length} 人來過</>;
}
function lastText(at: number | undefined, now: number) {
  if (!at) return '沒有紀錄';
  const days = Math.round((Date.parse(taipeiDay(now)) - Date.parse(taipeiDay(at))) / 86400000);
  return days < USAGE_WINDOW_DAYS ? recentTime(at, now) : `${days} 天前`;
}
export function UsageCell({ usage, student, name, open }: { usage: UsageState; student: CompletionStudent; name: string; open: () => void }) {
  if (!usage.data) return <>{usage.loading ? '…' : '—'}</>;
  if (usage.data.startedAt === null) {
    return student.uid
      ? <button className="completion-link completion-usage" aria-label={`${name}：尚未開始記錄，查看使用紀錄`} onClick={open}><small>尚未開始記錄</small></button>
      : <small className="muted">尚未開始記錄</small>;
  }
  const own = usageOf(usage.data, student),
    days = own?.days || 0,
    away = !days && !startsWithin(usage.data);
  const text = (
    <>
      <strong className={away ? 'completion-away' : undefined}>{days} 天</strong>
      <small>{lastText(own?.lastAt, usage.data.now)}</small>
    </>
  );
  return student.uid
    ? <button className="completion-link completion-usage" aria-label={`${name}：近 7 天使用 ${days} 天，查看使用紀錄`} onClick={open}>{text}</button>
    : <span className="completion-usage">{text}</span>;
}
export const usageColumns = (usage: ClassUsage | undefined) => Object.keys(usageCsv(usage, {} as CompletionStudent));
/** 近 7 天使用欄的匯出文字；沒有資料時不寫 0。 */
export function usageCsv(usage: ClassUsage | undefined, s: CompletionStudent): Record<string, string | number> {
  const known = usage && usage.startedAt !== null,
    own = usageOf(usage, s),
    main = own && mainDevice(own.devices);
  const none = usage ? '尚未開始記錄' : '無法取得';
  return {
    [`近7天使用天數${known && startsWithin(usage) ? `（${usageStartText(usage)}）` : ''}`]: known ? own?.days || 0 : none,
    最後一次使用: known ? (own ? new Date(own.lastAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '沒有紀錄') : none,
    近7天主要設備: known ? (main ? mainDeviceLabels[main] : '無紀錄') : none,
  };
}

export function UsageShares({ usage, students, test, retry }: { usage: UsageState; students: CompletionStudent[]; test: boolean; retry: () => void }) {
  if (usage.error)
    return (
      <p role="alert" className="notice warning">
        近 7 天使用讀取失敗：{usage.error} <button onClick={retry}>重新讀取使用紀錄</button>
      </p>
    );
  if (!usage.data || test) return null;
  if (usage.data.startedAt === null) return <p className="muted">使用紀錄尚未開始，等學生第一次打開新版平台後才有資料。</p>;
  const shares = deviceShares(students.map((s) => usageOf(usage.data, s)));
  return (
    <section className="completion-shares" aria-label="近七天主要設備人數比例">
      <h3>近七天主要設備人數比例</h3>
      {shares.people ? (
        <ul>
          {shares.rows.map((r) => (
            <li key={r.type}>
              {r.label} <strong>{r.percent}%</strong>（{r.people} 人）
            </li>
          ))}
        </ul>
      ) : (
        <p>近 7 天沒有開啟紀錄。</p>
      )}
      <p className="muted">
        有紀錄 {shares.people} 人／全班 {shares.total} 人，百分比只算有紀錄的學生，每人以開啟最多次的設備計。設備由瀏覽器推估，僅供參考。
        {usageStartText(usage.data)}。
      </p>
    </section>
  );
}

export function StudentUsagePanel({ api, courseId, classId, uid }: { api: API; courseId: string; classId: string; uid: string }) {
  const [detail, setDetail] = useState<UsageDetail | null>(null),
    [page, setPage] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const ticket = useRef(0);
  async function load(until?: string) {
    const mine = ++ticket.current;
    setBusy(true);
    setError('');
    try {
      const next = await api.call<UsageDetail>('getStudentPlatformUsage', { courseId, classId, uid, ...(until ? { until } : {}) });
      if (mine !== ticket.current) return;
      // 往前看的資料接在前面；設備只看近七天，以第一次讀到的為準。
      setDetail((old) => (until && old ? { ...next, days: [...next.days, ...old.days], devices: old.devices, truncated: old.truncated || next.truncated } : next));
      setPage((n) => (until ? n + 1 : 0));
    } catch (e) {
      if (mine === ticket.current) setError((e as Error).message);
    } finally {
      if (mine === ticket.current) setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      ticket.current++;
    };
  }, [courseId, classId, uid]);
  const end = detail ? detail.days.length - page * USAGE_WINDOW_DAYS : 0,
    week = detail?.days.slice(Math.max(0, end - USAGE_WINDOW_DAYS), end) || [],
    loadedEarlier = end - USAGE_WINDOW_DAYS > 0;
  return (
    <>
      {error && (
        <p role="alert" className="notice warning">
          讀取失敗：{error} <button onClick={() => void load(detail?.earlier || undefined)}>重試</button>
        </p>
      )}
      {!detail && busy && <p role="status">讀取使用紀錄…</p>}
      {detail && (
        <>
          <ol className="completion-usage-days">
            {week.map((d) => (
              <li key={d.date}>
                <strong>
                  {shortDate(d.date)} {weekdayOf(d.date)}
                </strong>
                <span>{d.opens === null ? '尚未開始記錄' : d.opens ? `${d.opens} 次` : '—'}</span>
                <small>{d.answered ? `作答 ${d.answered} 題` : d.opens ? '只開啟' : ''}</small>
              </li>
            ))}
          </ol>
          <div className="toolbar completion-toolbar">
            <button
              disabled={busy || (!loadedEarlier && !detail.earlier)}
              onClick={() => (loadedEarlier ? setPage(page + 1) : void load(detail.earlier!))}
            >
              {busy ? '讀取中…' : '往前一週'}
            </button>
            <button disabled={busy || !page} onClick={() => setPage(page - 1)}>
              往後一週
            </button>
          </div>
          <p>常用設備（近 7 天）：{commonDevices(detail.devices).join('、') || '無紀錄'}</p>
          <p className="muted">
            {detail.startedAt === null
              ? '尚未開始記錄打開次數，目前只看得到作答。'
              : `打開次數從 ${taipeiDay(detail.startedAt).replaceAll('-', '/')} 起算，之前只看得到作答。`}
            離開滿 30 分鐘再回來才算另一次。「只開啟」指當天沒有交出題目，仍可能看了教材。
            {detail.truncated && ' 這段期間的作答太多，較早的題數沒有全部列入。'}
          </p>
        </>
      )}
    </>
  );
}
