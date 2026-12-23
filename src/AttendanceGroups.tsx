// 點名頁的「分組」：隨機分組先預覽，按〔儲存〕才生效；儲存後可以換組、改名、刪組，也可以抽點與投影。
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { API } from './service';
import AttendancePick, { FullDialog } from './AttendancePick';
import { exportWorkbook } from './xlsxWorkbook';
import { sessionDateTime } from '../shared/attendance';
import {
  GROUPS_MAX,
  GROUP_NAME_MAX,
  fillSmallest,
  groupTotal,
  moveToGroup,
  nextGroupName,
  randomGroups,
  type AttendanceGroup,
  type AttendanceGroupSet,
  type GroupMode,
} from '../shared/attendanceGroups';

type Member = { email: string; studentId: string; name: string; arrived: boolean };
export type AttendanceGroupsData = {
  members: Member[];
  /** 今天最近一筆已結束的點名；沒有時不分已到、未到。 */
  session: { id: string; date: string; period: number; startedAt: number } | null;
  sets: AttendanceGroupSet[];
};
type Draft = { id: string; rev: number; name: string; groups: AttendanceGroup[] };

const blank = (sets: AttendanceGroupSet[]): Draft => {
  const used = new Set(sets.map((s) => s.name));
  let n = sets.length + 1;
  while (used.has(`分組 ${n}`)) n++;
  return { id: '', rev: 0, name: `分組 ${n}`, groups: [] };
};
/** 已離開班級的學生不再顯示；下次儲存時一併移除。 */
const toDraft = (s: AttendanceGroupSet, members: Member[]): Draft => {
  const known = new Set(members.map((m) => m.email));
  return {
    id: s.id,
    rev: s.rev,
    name: s.name,
    groups: s.groups.map((g) => ({ ...g, emails: g.emails.filter((e) => known.has(e)) })),
  };
};

function GroupsProjection({
  title,
  groups,
  nameOf,
  onClose,
}: {
  title: string;
  groups: AttendanceGroup[];
  nameOf: (email: string) => string;
  onClose: () => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  // 組數多時自動縮小字級，盡量一頁放完；縮到六成仍放不下就捲動。
  useEffect(() => {
    const fit = () => {
      const el = grid.current;
      const dialog = el?.closest('dialog');
      if (!el || !dialog) return;
      for (let k = 1.6; k >= 0.6; k -= 0.1) {
        el.style.setProperty('--fit', k.toFixed(1));
        if (dialog.scrollHeight <= dialog.clientHeight) break;
      }
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [groups]);
  return (
    <FullDialog title={title} subtitle={`共 ${groups.length} 組`} onClose={onClose}>
      <div className="att-group-show" ref={grid}>
        {groups.map((g, i) => (
          <section key={i}>
            <h3>{g.name}</h3>
            <p>
              {g.emails.map((e) => (
                <span key={e}>{nameOf(e)}</span>
              ))}
            </p>
          </section>
        ))}
      </div>
    </FullDialog>
  );
}

export default function AttendanceGroups({
  api,
  courseId,
  classId,
  className,
  notify,
  dirtyRef,
}: {
  api: API;
  courseId: string;
  classId: string;
  className: string;
  notify: (s: string) => void;
  /** 有還沒儲存的修改時為 true；離開前由上層詢問。 */
  dirtyRef: MutableRefObject<boolean>;
}) {
  const [data, setData] = useState<AttendanceGroupsData>();
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<'arrived' | 'all'>('arrived');
  const [mode, setMode] = useState<GroupMode>('size');
  const [value, setValue] = useState(4);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [moveTo, setMoveTo] = useState('0');
  const [show, setShow] = useState<'pick' | 'project'>();
  useEffect(() => {
    dirtyRef.current = dirty;
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      dirtyRef.current = false;
      window.removeEventListener('beforeunload', warn);
    };
  }, [dirty, dirtyRef]);

  const read = () => api.call<AttendanceGroupsData>('attendanceGroups', { courseId, classId });
  const load = async () => {
    try {
      const d = await read();
      setData(d);
      setDraft(d.sets[0] ? toDraft(d.sets[0], d.members) : blank([]));
      setTarget(d.session ? 'arrived' : 'all');
      setDirty(false);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void load();
  }, [api, courseId, classId]);

  if (!data || !draft)
    return error ? (
      <p role="alert">
        {error}{' '}
        <button type="button" onClick={() => void load()}>
          重新讀取
        </button>
      </p>
    ) : (
      <p role="status">讀取分組…</p>
    );

  const { members, session, sets } = data;
  const byEmail = new Map(members.map((m) => [m.email, m]));
  const nameOf = (e: string) => byEmail.get(e)?.name || '';
  const arrived = members.filter((m) => m.arrived);
  const pool = target === 'arrived' ? arrived : members;
  const total = groupTotal(pool.length, mode, value);
  const totalOk = total > 0 && total <= GROUPS_MAX;
  const grouped = new Set(draft.groups.flatMap((g) => g.emails));
  const ungrouped = members.filter((m) => !grouped.has(m.email));
  // 有今天的點名時，只補進已到的學生。
  const late = session ? ungrouped.filter((m) => m.arrived) : ungrouped;
  const targetIndex = Number(moveTo) < draft.groups.length ? Number(moveTo) : -1;

  const edit = (patch: Partial<Draft>) => {
    setDraft({ ...draft, ...patch });
    setDirty(true);
  };
  const editGroups = (groups: AttendanceGroup[]) => {
    edit({ groups });
    setPicked(new Set());
  };
  const discardOk = () =>
    !dirty || window.confirm('目前的分組還沒儲存，離開後會不見。確定要離開嗎？');
  const open = (id: string) => {
    if (!discardOk()) return;
    const s = sets.find((x) => x.id === id);
    setDraft(s ? toDraft(s, members) : blank(sets));
    setPicked(new Set());
    setDirty(false);
  };
  const toggle = (emails: string[], on: boolean) => {
    const next = new Set(picked);
    for (const e of emails) if (on) next.add(e);
      else next.delete(e);
    setPicked(next);
  };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const { set } = await api.call<{ set: AttendanceGroupSet }>('attendanceGroupsSave', {
        courseId,
        classId,
        ...(draft.id ? { setId: draft.id, rev: draft.rev } : {}),
        name: draft.name,
        groups: draft.groups,
      });
      setData({ ...data, sets: [set, ...sets.filter((s) => s.id !== set.id)] });
      setDraft(toDraft(set, members));
      setDirty(false);
      notify('分組已儲存');
    });
  const remove = () =>
    run(async () => {
      if (!window.confirm(`刪除「${draft.name}」這份分組？刪除後無法復原，不影響點名紀錄。`))
        return;
      await api.call('attendanceGroupsDelete', { courseId, classId, setId: draft.id });
      const rest = sets.filter((s) => s.id !== draft.id);
      setData({ ...data, sets: rest });
      setDraft(rest[0] ? toDraft(rest[0], members) : blank([]));
      setPicked(new Set());
      setDirty(false);
      notify('已刪除這份分組');
    });
  /** 只更新名單與已到狀態，保留還沒儲存的分組。 */
  const refreshMembers = () =>
    run(async () => {
      const d = await read();
      const known = new Set(d.members.map((m) => m.email));
      setData({ ...data, members: d.members, session: d.session });
      setDraft({
        ...draft,
        groups: draft.groups.map((g) => ({ ...g, emails: g.emails.filter((e) => known.has(e)) })),
      });
      setPicked(new Set());
      notify('已更新到課名單');
    });
  const download = () => {
    const a = document.createElement('a');
    const workbook = exportWorkbook('分組名單', [
      ['組別', '學號', '姓名'],
      ...draft.groups.flatMap((g) =>
        g.emails.map((e) => [g.name, byEmail.get(e)?.studentId || '', nameOf(e)]),
      ),
      ...ungrouped.map((m) => ['未分組', m.studentId, m.name]),
    ]);
    a.href = URL.createObjectURL(
      new Blob([workbook], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    );
    a.download = `分組_${className}_${draft.name}.xlsx`.replace(/[\\/:*?"<>|]/g, '-');
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const row = (m: Member) => (
    <li key={m.email}>
      <label>
        <input
          type="checkbox"
          checked={picked.has(m.email)}
          onChange={(e) => toggle([m.email], e.target.checked)}
        />
        <span>{m.name}</span>
        <small>{m.studentId}</small>
        {session && !m.arrived && <small className="att-group-away">未到</small>}
      </label>
    </li>
  );
  const pickPeople = session ? arrived : members;
  return (
    <div className="att-admin-col">
      <section className="panel att-group-tools">
        <div className="att-actions">
          <label>
            分組名單{' '}
            <select
              value={draft.id}
              disabled={busy}
              onChange={(e) => open(e.target.value)}
              aria-label="選擇分組名單"
            >
              {sets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
              <option value="">＋ 新的分組</option>
            </select>
          </label>
          <label>
            名稱{' '}
            <input
              value={draft.name}
              maxLength={GROUP_NAME_MAX}
              onChange={(e) => edit({ name: e.target.value })}
              aria-label="分組名稱"
            />
          </label>
          <button
            type="button"
            className="primary"
            disabled={busy || !dirty || !draft.name.trim() || draft.groups.some((g) => !g.name.trim())}
            onClick={() => void save()}
          >
            儲存
          </button>
          {!!draft.id && (
            <button type="button" className="att-danger" disabled={busy} onClick={() => void remove()}>
              刪除這份分組
            </button>
          )}
        </div>
        {dirty && <p role="status">還沒儲存，按「儲存」才會生效。</p>}
        <div className="att-actions">
          <label>
            分組對象{' '}
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value as 'arrived' | 'all')}
            >
              <option value="arrived" disabled={!session}>
                今天已到（{arrived.length} 人）
              </option>
              <option value="all">全班（{members.length} 人）</option>
            </select>
          </label>
          <label>
            分法{' '}
            <select value={mode} onChange={(e) => setMode(e.target.value as GroupMode)}>
              <option value="size">每組最多幾人</option>
              <option value="count">分成幾組</option>
            </select>
          </label>
          <label>
            <input
              type="number"
              min={1}
              max={GROUPS_MAX}
              value={value || ''}
              aria-label={mode === 'size' ? '每組最多幾人' : '分成幾組'}
              onChange={(e) => setValue(Number(e.target.value))}
            />{' '}
            {mode === 'size' ? '人' : '組'}
          </label>
          <button
            type="button"
            className={draft.groups.length ? '' : 'primary'}
            disabled={!totalOk}
            onClick={() =>
              editGroups(
                randomGroups(
                  pool.map((m) => m.email),
                  mode,
                  value,
                ),
              )
            }
          >
            {draft.groups.length ? '重新隨機分組' : '隨機分組'}
          </button>
          <span>
            {totalOk
              ? `會分成 ${total} 組`
              : pool.length
                ? `請輸入 1 以上的整數，最多 ${GROUPS_MAX} 組`
                : '沒有可以分組的學生'}
          </span>
        </div>
        <p className="muted">
          {session
            ? `已到名單以 ${sessionDateTime(session)} 的點名為準。`
            : '今天還沒有已結束的點名，所以用全班名單。'}{' '}
          <button type="button" disabled={busy} onClick={() => void refreshMembers()}>
            更新到課名單
          </button>
        </p>
      </section>
      <div className="att-actions">
        <button type="button" disabled={!pickPeople.length} onClick={() => setShow('pick')}>
          隨機抽點
        </button>
        <button type="button" disabled={!draft.groups.length} onClick={() => setShow('project')}>
          投影分組
        </button>
        <button type="button" disabled={!draft.groups.length} onClick={download}>
          下載 Excel
        </button>
        {!!late.length && !!draft.groups.length && (
          <button
            type="button"
            onClick={() =>
              editGroups(
                fillSmallest(
                  draft.groups,
                  late.map((m) => m.email),
                ),
              )
            }
          >
            把{session ? '已到但' : ''}未分組的 {late.length} 人補進人數最少的組
          </button>
        )}
      </div>
      <div className="att-group-move" role="group" aria-label="移動學生">
        <span>已選 {picked.size} 人</span>
        <label>
          移到{' '}
          <select
            value={moveTo === 'new' ? 'new' : String(targetIndex)}
            onChange={(e) => setMoveTo(e.target.value)}
          >
            {draft.groups.map((g, i) => (
              <option key={i} value={i}>
                {g.name}（{g.emails.length} 人）
              </option>
            ))}
            <option value="new" disabled={draft.groups.length >= GROUPS_MAX}>
              新的一組
            </option>
            <option value="-1">未分組</option>
          </select>
        </label>
        <button
          type="button"
          disabled={!picked.size}
          onClick={() => {
            const add = moveTo === 'new';
            const groups = add
              ? [...draft.groups, { name: nextGroupName(draft.groups), emails: [] }]
              : draft.groups;
            editGroups(moveToGroup(groups, [...picked], add ? groups.length - 1 : targetIndex));
          }}
        >
          移動
        </button>
      </div>
      <div className="att-group-board">
        <section className="panel" aria-label="未分組">
          <h3>未分組（{ungrouped.length} 人）</h3>
          {!!ungrouped.length && (
            <label className="att-group-all">
              <input
                type="checkbox"
                checked={ungrouped.every((m) => picked.has(m.email))}
                onChange={(e) =>
                  toggle(
                    ungrouped.map((m) => m.email),
                    e.target.checked,
                  )
                }
              />
              <span>全選</span>
            </label>
          )}
          <ul>{ungrouped.map(row)}</ul>
        </section>
        <div>
          <div className="att-row-head">
            <h3>
              已分組（{draft.groups.length} 組、{grouped.size} 人）
            </h3>
            {!!draft.groups.length && (
              <button type="button" className="att-danger" onClick={() => editGroups([])}>
                全部解散
              </button>
            )}
          </div>
          <div className="att-group-cards">
            {draft.groups.map((g, i) => (
              <section className="panel" key={i} aria-label={g.name || `第 ${i + 1} 組`}>
                <div className="att-group-name">
                  <input
                    value={g.name}
                    maxLength={GROUP_NAME_MAX}
                    aria-label={`第 ${i + 1} 個組的名稱`}
                    onChange={(e) =>
                      edit({
                        groups: draft.groups.map((x, j) =>
                          j === i ? { ...x, name: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <span>{g.emails.length} 人</span>
                  <button
                    type="button"
                    className="att-danger"
                    aria-label={`刪除${g.name}`}
                    onClick={() => editGroups(draft.groups.filter((_, j) => j !== i))}
                  >
                    刪除
                  </button>
                </div>
                <ul>{g.emails.flatMap((e) => byEmail.get(e) || []).map(row)}</ul>
              </section>
            ))}
          </div>
        </div>
      </div>
      {show === 'project' && (
        <GroupsProjection
          title={draft.name}
          groups={draft.groups}
          nameOf={nameOf}
          onClose={() => setShow(undefined)}
        />
      )}
      {show === 'pick' && (
        <AttendancePick
          scope={session?.id || `class:${courseId}/${classId}`}
          title={`${className}・${session ? `已到 ${arrived.length}` : `全班 ${members.length}`} 人`}
          people={pickPeople}
          sets={sets}
          onClose={() => setShow(undefined)}
        />
      )}
    </div>
  );
}
