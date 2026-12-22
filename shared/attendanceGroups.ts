// 點名頁的隨機抽點與分組共用的純函式：前端、後端與測試都用這一份。
import { onlyKeys, validEmailKey } from './attendance';

export const PICK_MAX = 10;
export const GROUPS_MAX = 100;
export const GROUP_NAME_MAX = 40;
export const GROUP_SETS_MAX = 30;

export type AttendanceGroup = { name: string; emails: string[] };
/** 一份分組名單（例如「實驗課」）；同一班可以有多份。 */
export type AttendanceGroupSet = {
  id: string;
  classId: string;
  name: string;
  groups: AttendanceGroup[];
  /** 每次儲存加 1；儲存時要帶目前的版本，避免兩個分頁互相蓋掉。 */
  rev: number;
  updatedAt: number;
};
export type GroupMode = 'size' | 'count';

export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
/** 隨機抽 count 個；exclude 是這一輪已抽過的。剩下不足時只抽剩下的。 */
export function draw<T>(
  items: readonly T[],
  count: number,
  exclude: readonly T[] = [],
  random: () => number = Math.random,
) {
  const skip = new Set(exclude);
  return shuffled(items.filter((x) => !skip.has(x)), random).slice(0, Math.max(0, count));
}
/** 每組人數是上限：35 人、每組 4 人分成 9 組。組數不會多於人數。 */
export function groupTotal(people: number, mode: GroupMode, value: number) {
  if (people < 1 || !Number.isInteger(value) || value < 1) return 0;
  return mode === 'size' ? Math.ceil(people / value) : Math.min(value, people);
}
/** 隨機分組，各組人數最多差 1 人。 */
export function randomGroups(
  emails: readonly string[],
  mode: GroupMode,
  value: number,
  random: () => number = Math.random,
): AttendanceGroup[] {
  const groups: AttendanceGroup[] = Array.from(
    { length: groupTotal(emails.length, mode, value) },
    (_, i) => ({ name: `第 ${i + 1} 組`, emails: [] }),
  );
  if (groups.length)
    shuffled(emails, random).forEach((e, i) => groups[i % groups.length].emails.push(e));
  return groups;
}
/** 把學生移到第 target 組；target 為 -1 時移到未分組。 */
export function moveToGroup(
  groups: readonly AttendanceGroup[],
  emails: readonly string[],
  target: number,
): AttendanceGroup[] {
  const moving = new Set(emails);
  return groups.map((g, i) => ({
    ...g,
    emails: [...g.emails.filter((e) => !moving.has(e)), ...(i === target ? [...moving] : [])],
  }));
}
/** 逐一補進目前人數最少的組，已經分好的人不動。 */
export function fillSmallest(
  groups: readonly AttendanceGroup[],
  emails: readonly string[],
  random: () => number = Math.random,
): AttendanceGroup[] {
  const out = groups.map((g) => ({ ...g, emails: [...g.emails] }));
  if (!out.length) return out;
  const have = new Set(out.flatMap((g) => g.emails));
  for (const e of shuffled(emails, random)) {
    if (have.has(e)) continue;
    const least = Math.min(...out.map((g) => g.emails.length));
    out.find((g) => g.emails.length === least)!.emails.push(e);
    have.add(e);
  }
  return out;
}
/** 新增一組時的名稱：不和現有組名重複。 */
export function nextGroupName(groups: readonly AttendanceGroup[]) {
  const used = new Set(groups.map((g) => g.name));
  let n = groups.length + 1;
  while (used.has(`第 ${n} 組`)) n++;
  return `第 ${n} 組`;
}
function groupName(v: unknown, what: string) {
  const name = typeof v === 'string' ? v.trim() : '';
  if (!name || name.length > GROUP_NAME_MAX) throw new Error(`${what}要填 1 到 ${GROUP_NAME_MAX} 字`);
  return name;
}
/** 檢查要儲存的分組：名稱、組數、每人最多在一組、都在這個班的名單內。 */
export function validateGroups(name: unknown, groups: unknown, members: ReadonlySet<string>) {
  if (!Array.isArray(groups) || groups.length > GROUPS_MAX)
    throw new Error(`最多分成 ${GROUPS_MAX} 組`);
  const seen = new Set<string>();
  return {
    name: groupName(name, '分組名稱'),
    groups: groups.map((raw): AttendanceGroup => {
      const g = onlyKeys(raw, ['name', 'emails']);
      if (!Array.isArray(g.emails)) throw new Error('組員清單無效');
      for (const e of g.emails) {
        if (!validEmailKey(e) || !members.has(e))
          throw new Error('有學生已不在這個班的名單，請重新開啟分組');
        if (seen.has(e)) throw new Error('同一位學生不能同時在兩組');
        seen.add(e);
      }
      return { name: groupName(g.name, '組名'), emails: g.emails as string[] };
    }),
  };
}
