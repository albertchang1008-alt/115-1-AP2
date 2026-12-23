// 排程點名（教師端）：設定時間一到自動開啟點名。日期計算與後端共用 shared/attendanceSchedule.ts。
import { useEffect, useState } from 'react';
import type { API } from './service';
import {
  attendanceLimits,
  taipeiDate,
  taipeiDateTime,
  weekdayLabel,
} from '../shared/attendance';
import {
  upcomingOccurrences,
  weekdayOf,
  type AttendanceSchedule,
} from '../shared/attendanceSchedule';

type Schedule = Omit<AttendanceSchedule, 'courseId' | 'createdBy'>;
type Discarded = { id: string; deletedReason?: string };
type Form = {
  repeat: 'once' | 'weekly';
  startDate: string;
  endDate: string;
  weekday: number;
  time: string;
  minutes: string;
  codeSec: number;
  qrSec: number;
};
const WEEKDAYS = '日一二三四五六';
const SHOWN = 4;
const shortDate = (date: string) =>
  `${Number(date.slice(5, 7))}/${Number(date.slice(8))}（${weekdayLabel(date)}）`;
const blankForm = (): Form => {
  const today = taipeiDate(Date.now());
  return {
    repeat: 'weekly',
    startDate: today,
    endDate: '',
    weekday: weekdayOf(today),
    time: '',
    minutes: '3',
    codeSec: attendanceLimits.codeSec.default,
    qrSec: attendanceLimits.qrSec.default,
  };
};
const formOf = (s: Schedule): Form => ({
  repeat: s.repeat,
  startDate: s.startDate,
  endDate: s.repeat === 'weekly' ? s.endDate : '',
  weekday: s.weekday,
  time: s.time,
  minutes: String(s.durationSec / 60),
  codeSec: s.codeSec,
  qrSec: s.qrSec,
});
const ruleOf = ({ repeat, startDate, endDate, weekday, time, durationSec, codeSec, qrSec }: Schedule) => ({
  repeat, startDate, endDate, weekday, time, durationSec, codeSec, qrSec,
});

function ScheduleForm({
  editing,
  busy,
  onSubmit,
  onCancel,
}: {
  editing?: Schedule;
  busy: boolean;
  onSubmit: (rule: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(() => (editing ? formOf(editing) : blankForm()));
  const set = (patch: Partial<Form>) => setForm((old) => ({ ...old, ...patch }));
  const weekly = form.repeat === 'weekly';
  return (
    <form
      className="panel att-record-form att-schedule-form"
      aria-label={editing ? '修改排程' : '新增排程'}
      onSubmit={(e) => {
        e.preventDefault();
        const { minutes, endDate, ...rest } = form;
        onSubmit({
          ...rest,
          endDate: weekly ? endDate : form.startDate,
          durationSec: Math.round(Number(minutes) * 60),
        });
      }}
    >
      <h3>{editing ? '修改排程' : '新增排程'}</h3>
      <fieldset disabled={busy}>
        <div className="att-schedule-repeat" role="radiogroup" aria-label="重複方式">
          {(['weekly', 'once'] as const).map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="att-schedule-repeat"
                checked={form.repeat === value}
                onChange={() => set({ repeat: value })}
              />
              {value === 'weekly' ? '每週' : '只有一次'}
            </label>
          ))}
        </div>
        <div className="att-schedule-fields">
          <label>
            {weekly ? '開始日期' : '日期'}
            <input
              type="date"
              required
              value={form.startDate}
              onChange={(e) => set({ startDate: e.target.value })}
            />
          </label>
          {weekly && (
            <>
              <label>
                結束日期
                <input
                  type="date"
                  required
                  min={form.startDate}
                  value={form.endDate}
                  onChange={(e) => set({ endDate: e.target.value })}
                />
              </label>
              <label>
                星期幾
                <select
                  value={form.weekday}
                  onChange={(e) => set({ weekday: Number(e.target.value) })}
                >
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                    <option key={day} value={day}>
                      星期{WEEKDAYS[day]}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            時間（台灣時間）
            <input
              type="time"
              required
              value={form.time}
              onChange={(e) => set({ time: e.target.value })}
            />
          </label>
          <label>
            開放幾分鐘
            <input
              type="number"
              min={0.5}
              max={30}
              step={0.5}
              required
              value={form.minutes}
              onChange={(e) => set({ minutes: e.target.value })}
            />
          </label>
        </div>
        <details>
          <summary>進階</summary>
          <label>
            數字碼更換（秒）
            <input
              type="number"
              {...{ min: attendanceLimits.codeSec.min, max: attendanceLimits.codeSec.max }}
              required
              value={form.codeSec}
              onChange={(e) => set({ codeSec: Number(e.target.value) })}
            />
          </label>
          <label>
            QR 更換（秒）
            <input
              type="number"
              {...{ min: attendanceLimits.qrSec.min, max: attendanceLimits.qrSec.max }}
              required
              value={form.qrSec}
              onChange={(e) => set({ qrSec: Number(e.target.value) })}
            />
          </label>
        </details>
        <div className="att-actions">
          <button className="primary" type="submit">
            {editing ? '儲存修改' : '建立排程'}
          </button>
          <button type="button" onClick={onCancel}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function LastResult({ schedule, discarded }: { schedule: Schedule; discarded: Discarded[] }) {
  const last = schedule.lastResult;
  if (!last) return null;
  const when = taipeiDateTime(last.scheduledAt);
  if (last.outcome === 'skipped')
    return (
      <p className="att-pending-text">
        上次 {when}：沒有開啟。{last.reason}。
      </p>
    );
  const removed = discarded.find((s) => s.id === last.sessionId);
  return (
    <p className="muted">
      上次 {when}：已開啟{removed ? `，紀錄已移到「已刪除」（${removed.deletedReason || '教師刪除'}）` : ''}。
    </p>
  );
}

export default function AttendanceSchedules({
  api,
  courseId,
  classId,
  notify,
  onChanged,
}: {
  api: API;
  courseId: string;
  classId: string;
  notify: (s: string) => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<{ now: number; schedules: Schedule[]; discarded: Discarded[] }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [form, setForm] = useState<{ editing?: Schedule }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const payload = { courseId, classId };
    Promise.all([
      api.call<{ now: number; schedules: Schedule[] }>('attendanceSchedules', payload),
      api.call<{ deleted: Discarded[] }>('attendanceSessions', payload),
    ])
      .then(([r, sessions]) => {
        if (!alive) return;
        setData({ ...r, discarded: sessions.deleted });
        setError('');
      })
      .catch((e: Error) => {
        if (alive) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [api, courseId, classId, revision]);
  const run = async (method: string, payload: Record<string, unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.call(method, { courseId, classId, ...payload });
      notify(done);
      setForm(undefined);
      onChanged();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
      setRevision((n) => n + 1);
    }
  };
  const toggleSkip = (s: Schedule, date: string, skipped: boolean) =>
    run(
      'attendanceScheduleSave',
      {
        ...ruleOf(s),
        scheduleId: s.id,
        rev: s.rev,
        skipDates: skipped ? s.skipDates.filter((x) => x !== date) : [...s.skipDates, date],
      },
      skipped ? `已恢復 ${shortDate(date)}` : `已略過 ${shortDate(date)}`,
    );
  const occurrence = (s: Schedule, x: ReturnType<typeof upcomingOccurrences>[number]) => (
    <li key={x.date}>
      <span className={x.skipped ? 'att-schedule-skipped' : ''}>
        {taipeiDateTime(x.at).slice(0, 10)}（{weekdayLabel(x.date)}）{s.time}
      </span>
      {x.skipped && <strong>已略過</strong>}
      <button
        type="button"
        disabled={busy}
        aria-label={`${x.skipped ? '恢復' : '略過'} ${x.date}`}
        onClick={() => void toggleSkip(s, x.date, x.skipped)}
      >
        {x.skipped ? '恢復' : '略過這天'}
      </button>
    </li>
  );
  return (
    <div className="att-admin-col">
      <div className="att-notice-bar">
        時間到時，請把點名頁開在投影電腦上，學生才看得到簽到碼。頁面開著就會自動進入投影畫面。
      </div>
      {!form && (
        <div className="att-actions">
          <button className="primary" type="button" onClick={() => setForm({})}>
            新增排程
          </button>
        </div>
      )}
      {form && (
        <ScheduleForm
          key={form.editing?.id || 'new'}
          editing={form.editing}
          busy={busy}
          onCancel={() => setForm(undefined)}
          onSubmit={(rule) =>
            void run(
              'attendanceScheduleSave',
              form.editing
                ? {
                    ...rule,
                    scheduleId: form.editing.id,
                    rev: form.editing.rev,
                    skipDates: form.editing.skipDates,
                  }
                : rule,
              form.editing ? '已修改排程' : '已建立排程',
            )
          }
        />
      )}
      <section className="panel">
        <h2>已排的點名</h2>
        {error && (
          <p role="alert">
            {error}{' '}
            <button type="button" onClick={() => setRevision((n) => n + 1)}>
              重新讀取
            </button>
          </p>
        )}
        {!data ? (
          !error && <p role="status">讀取排程…</p>
        ) : !data.schedules.length ? (
          <p className="muted">還沒有排程。</p>
        ) : (
          <ul className="att-schedule-list">
            {data.schedules.map((s) => {
              const upcoming = upcomingOccurrences(s, data.now);
              const rest = upcoming.slice(SHOWN);
              return (
                <li key={s.id}>
                  <div className="att-row-head">
                    <div>
                      <h3>
                        {s.repeat === 'weekly' ? `每週${WEEKDAYS[s.weekday]}` : shortDate(s.startDate)}{' '}
                        {s.time}
                      </h3>
                      <p className="muted">
                        {s.repeat === 'weekly' ? `${s.startDate} 到 ${s.endDate}・` : '只有一次・'}
                        開放 {s.durationSec / 60} 分鐘
                      </p>
                    </div>
                    <div className="att-actions">
                      <button
                        type="button"
                        disabled={busy || !upcoming.length}
                        onClick={() => setForm({ editing: s })}
                      >
                        修改
                      </button>
                      <button
                        type="button"
                        className="att-danger"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm('刪除整個排程？之後不會再自動開啟，已經點過的紀錄會保留。'))
                            void run(
                              'attendanceScheduleDelete',
                              { scheduleId: s.id },
                              '已刪除排程',
                            );
                        }}
                      >
                        刪除排程
                      </button>
                    </div>
                  </div>
                  <LastResult schedule={s} discarded={data.discarded} />
                  {!!s.nextAt && s.nextAt <= data.now && (
                    <p className="att-pending-text">
                      {taipeiDateTime(s.nextAt)} 的時間已到，正在等目前的點名結束；超過 10 分鐘會略過。
                    </p>
                  )}
                  {upcoming.length ? (
                    <>
                      <ul className="att-schedule-dates">
                        {upcoming.slice(0, SHOWN).map((x) => occurrence(s, x))}
                      </ul>
                      {!!rest.length && (
                        <details>
                          <summary>之後還有 {rest.length} 次</summary>
                          <ul className="att-schedule-dates">{rest.map((x) => occurrence(s, x))}</ul>
                        </details>
                      )}
                    </>
                  ) : (
                    <p className="muted">排程已結束，沒有接下來的時間。</p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <p className="muted">
        沒有任何人簽到時，系統會當作沒有點名，不會把全班記成未到；需要時可在「已刪除」復原。
      </p>
    </div>
  );
}
