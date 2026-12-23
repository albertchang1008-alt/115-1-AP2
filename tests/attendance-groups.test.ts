import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../shared/attendanceGroups';

const people = (n: number) => Array.from({ length: n }, (_, i) => `s${i}@example.edu`);
const seeded = (seed = 7) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const members = (groups: G.AttendanceGroup[]) => groups.flatMap((g) => g.emails).sort();

test('抽點：一輪內不重複，剩下不足時只抽剩下的，不改動原名單', () => {
  const all = people(5);
  let drawn: string[] = [];
  for (const expected of [2, 2, 1, 0]) {
    const got = G.draw(all, 2, drawn);
    assert.equal(got.length, expected);
    drawn = [...drawn, ...got];
  }
  assert.deepEqual([...drawn].sort(), all);
  assert.deepEqual(all, people(5));
});
test('抽點：每個人被抽到的機會相近', () => {
  const hits = new Map(people(4).map((e) => [e, 0]));
  const random = seeded();
  for (let i = 0; i < 8000; i++) {
    const [e] = G.draw(people(4), 1, [], random);
    hits.set(e, hits.get(e)! + 1);
  }
  for (const n of hits.values()) assert(Math.abs(n - 2000) < 200, JSON.stringify([...hits]));
});
test('隨機分組：每人剛好一組、各組最多差 1 人、不超過每組上限', () => {
  for (const n of [1, 3, 4, 5, 13, 35, 52])
    for (const [mode, value] of [['size', 4], ['count', 6], ['size', 1], ['count', 1]] as const) {
      const groups = G.randomGroups(people(n), mode, value);
      const sizes = groups.map((g) => g.emails.length);
      assert.deepEqual(members(groups), people(n).sort());
      assert(Math.max(...sizes) - Math.min(...sizes) <= 1 && Math.min(...sizes) >= 1);
      if (mode === 'size') assert(Math.max(...sizes) <= value);
      else assert.equal(groups.length, Math.min(value, n));
    }
  // 教師核可方案的例子：35 人、每組 4 人＝8 組 4 人＋1 組 3 人
  const sizes = G.randomGroups(people(35), 'size', 4).map((g) => g.emails.length);
  assert.deepEqual(sizes, [4, 4, 4, 4, 4, 4, 4, 4, 3]);
  assert.deepEqual(G.randomGroups([], 'size', 4), []);
  for (const bad of [0, -1, 1.5, NaN]) assert.deepEqual(G.randomGroups(['a'], 'size', bad), []);
});
test('換組、移到未分組、補進人數最少的組', () => {
  const [a, b, c, d, e] = people(5);
  const groups = [{ name: '甲', emails: [a, b] }, { name: '乙', emails: [c] }];
  assert.deepEqual(G.moveToGroup(groups, [a, d], 1).map((g) => g.emails), [[b], [c, a, d]]);
  assert.deepEqual(G.moveToGroup(groups, [a], 0).map((g) => g.emails), [[b, a], [c]]);
  assert.deepEqual(G.moveToGroup(groups, [a], -1).map((g) => g.emails), [[b], [c]]);
  const filled = G.fillSmallest(groups, [a, d, e]);
  assert.deepEqual(filled.map((g) => g.emails.length), [3, 2]);
  assert.deepEqual(filled[0].emails.slice(0, 2), [a, b], '已分好的人不動');
  assert.deepEqual(G.fillSmallest([], [a]), []);
  assert.equal(G.nextGroupName([{ name: '第 2 組', emails: [] }]), '第 3 組');
});
test('儲存檢查：名稱、重複學生、不在名單、組數上限', () => {
  const [a, b] = people(2);
  const known = new Set([a, b]);
  const ok = G.validateGroups(' 實驗課 ', [{ name: '第 1 組', emails: [a] }], known);
  assert.deepEqual(ok, { name: '實驗課', groups: [{ name: '第 1 組', emails: [a] }] });
  assert.deepEqual(G.validateGroups('空', [], known).groups, [], '全部解散後可以儲存');
  for (const [name, groups] of [
    ['', []],
    ['x'.repeat(41), []],
    ['x', 'no'],
    ['x', [{ name: '', emails: [] }]],
    ['x', [{ name: '1', emails: [a, a] }]],
    ['x', [{ name: '1', emails: [a] }, { name: '2', emails: [a] }]],
    ['x', [{ name: '1', emails: ['other@example.edu'] }]],
    ['x', [{ name: '1', emails: [a], extra: 1 }]],
    ['x', Array.from({ length: 101 }, () => ({ name: '1', emails: [] }))],
  ] as const)
    assert.throws(() => G.validateGroups(name, groups, known), JSON.stringify(name));
});
