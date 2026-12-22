// 點名的「隨機抽點」：抽幾位學生、抽一組，或每組抽一人。結果只留在這個瀏覽器分頁，
// 不寫入點名紀錄，也不影響成績；重新整理頁面後清空。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PICK_MAX, draw, type AttendanceGroupSet } from '../shared/attendanceGroups';

export type PickPerson = { email: string; name: string; studentId: string; className?: string };
type PickMode = 'people' | 'group' | 'each';
type Saved = {
  mode: PickMode;
  setId: string;
  count: number;
  noRepeat: boolean;
  current: { label?: string; emails: string[] }[];
  drawn: string[];
  drawnGroups: string[];
};
// 關掉視窗再打開（或先看別的分頁）時，同一次點名接續原本的結果。
const saved = new Map<string, Saved>();

/** 滿版視窗：投影時不會露出後面的名冊。 */
export function FullDialog({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="att-pick"
      aria-labelledby="att-pick-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="att-pick-head">
        <div>
          <h2 id="att-pick-title">{title}</h2>
          <p>{subtitle}</p>
        </div>
        <button type="button" onClick={onClose}>
          關閉
        </button>
      </div>
      {children}
    </dialog>
  );
}

export default function AttendancePick({
  scope,
  title,
  people,
  sets,
  onClose,
}: {
  /** 同一個 scope 共用「抽過的人」，例如點名編號。 */
  scope: string;
  title: string;
  /** 可以被抽到的學生。 */
  people: PickPerson[];
  /** 這個班已儲存的分組；沒有時只能抽學生。 */
  sets: AttendanceGroupSet[];
  onClose: () => void;
}) {
  const [state, setState] = useState<Saved>(
    () =>
      saved.get(scope) || {
        mode: 'people',
        setId: '',
        count: 1,
        noRepeat: true,
        current: [],
        drawn: [],
        drawnGroups: [],
      },
  );
  const update = (patch: Partial<Saved>) => {
    const next = { ...state, ...patch };
    saved.set(scope, next);
    setState(next);
  };
  const byEmail = new Map(people.map((p) => [p.email, p]));
  const find = (emails: string[]) => emails.flatMap((e) => byEmail.get(e) || []);
  const set = sets.find((s) => s.id === state.setId) || sets[0];
  const mode = set ? state.mode : 'people';
  const drawn = state.noRepeat ? state.drawn : [];
  const drawnHere = find(state.drawn);
  // 只看可以被抽到的組員；整組都沒到的組不抽。
  const groups = (set?.groups || [])
    .map((g, i) => ({
      key: `${set.id}/${set.rev}/${i}`,
      label: g.name,
      emails: g.emails.filter((e) => byEmail.has(e)),
    }))
    .filter((g) => g.emails.length);
  const groupsLeft = groups.filter((g) => !state.noRepeat || !state.drawnGroups.includes(g.key));
  const eachLeft = groups.filter((g) => g.emails.some((e) => !drawn.includes(e)));
  const peopleLeft = people.length - find(drawn).length;
  const left = { people: peopleLeft, group: groupsLeft.length, each: eachLeft.length }[mode];
  const countOk = Number.isInteger(state.count) && state.count >= 1 && state.count <= PICK_MAX;

  const run = () => {
    if (mode === 'group') {
      const [g] = draw(groupsLeft, 1);
      update({
        current: [{ label: g.label, emails: g.emails }],
        drawnGroups: [...new Set([...state.drawnGroups, g.key])],
      });
      return;
    }
    const current =
      mode === 'each'
        ? eachLeft.map((g) => ({ label: g.label, emails: draw(g.emails, 1, drawn) }))
        : draw(
            people.map((p) => p.email),
            state.count,
            drawn,
          ).map((e) => ({ emails: [e] }));
    update({ current, drawn: [...new Set([...state.drawn, ...current.flatMap((c) => c.emails)])] });
  };
  const shown = state.current
    .map((c) => ({ label: c.label, people: find(c.emails) }))
    .filter((c) => c.people.length);
  const started = !!state.drawn.length || !!state.drawnGroups.length;
  return (
    <FullDialog title="隨機抽點" subtitle={title} onClose={onClose}>
      <div className="att-pick-bar">
        {!!set && (
          <label>
            抽法{' '}
            <select
              value={mode}
              onChange={(e) => update({ mode: e.target.value as PickMode, current: [] })}
            >
              <option value="people">抽學生</option>
              <option value="group">抽一組</option>
              <option value="each">每組抽一人</option>
            </select>
          </label>
        )}
        {mode !== 'people' && sets.length > 1 && (
          <label>
            分組{' '}
            <select
              value={set.id}
              onChange={(e) => update({ setId: e.target.value, current: [] })}
            >
              {sets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === 'people' && (
          <label>
            一次抽{' '}
            <input
              type="number"
              min={1}
              max={PICK_MAX}
              value={state.count || ''}
              aria-label="一次抽幾人"
              onChange={(e) => update({ count: Number(e.target.value) })}
            />{' '}
            人
          </label>
        )}
        <label>
          <input
            type="checkbox"
            checked={state.noRepeat}
            onChange={(e) => update({ noRepeat: e.target.checked })}
          />{' '}
          抽過的不再抽
        </label>
        <button
          type="button"
          className="primary"
          disabled={!left || (mode === 'people' && !countOk)}
          onClick={run}
        >
          {state.current.length ? '再抽一次' : '開始抽'}
        </button>
        {started && (
          <button
            type="button"
            onClick={() => update({ current: [], drawn: [], drawnGroups: [] })}
          >
            重新開始一輪
          </button>
        )}
      </div>
      <ul
        className={`att-pick-result${shown.length === 1 && shown[0].people.length === 1 ? ' att-pick-one' : ''}`}
        aria-live="polite"
      >
        {shown.map((c, i) => (
          <li key={i}>
            {c.label && <em>{c.label}</em>}
            {c.people.map((p) => (
              <div key={p.email}>
                <b>{p.name}</b>
                <span>{[p.className, p.studentId].filter(Boolean).join('・')}</span>
              </div>
            ))}
          </li>
        ))}
      </ul>
      <p className="att-pick-note" role="status">
        {mode === 'people' && !countOk
          ? `一次可以抽 1 到 ${PICK_MAX} 人。`
          : !left
            ? started
              ? '都抽過了，請按「重新開始一輪」。'
              : '沒有可以抽的學生。'
            : mode === 'group'
              ? `還有 ${left} 組可以抽。`
              : `已抽過 ${drawnHere.length} 人，還有 ${people.length - drawnHere.length} 人沒抽到。`}
      </p>
      {mode !== 'group' && !!drawnHere.length && (
        <p className="att-pick-note">已抽過：{drawnHere.map((p) => p.name).join('、')}</p>
      )}
    </FullDialog>
  );
}
