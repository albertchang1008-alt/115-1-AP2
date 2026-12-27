import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recordedMaterial,
  chapterCellState,
  classCompletionSummary,
  allClassCompletionSummary,
  matrixCsv,
  uniqueColumns,
  chapterCellLabel,
} from '../shared/completionBoard';
import {
  chapterCompletion,
  completion,
  forClass,
  parseCourseTime,
  emptyProgress,
  orderedChapters,
} from '../shared/model';
import {
  fixtureCourse as c,
  fixtureRows as rows,
  fixtureNow as now,
} from './fixtures/completion-board-data';
import { loadCompletionClass } from '../src/CompletionBoard';
import type { API } from '../src/service';
const visible = forClass(c, '護二甲');
test('chapterCellState：未開放仍計分，已完成優先，未開始／作答／活動／逾期與缺passedAt', () => {
  const before = JSON.stringify(c);
  const empty = emptyProgress();
  assert.equal(chapterCellState(visible, '呼吸系統', empty, now).state, 'notOpen');
  assert.equal(completion(visible, empty).total, 3);
  assert.equal(chapterCellState(visible, '呼吸系統', rows.護二甲[0].progress, now).state, 'done');
  assert.equal(chapterCellState(visible, '心臟', empty, now).state, 'notStarted');
  assert.equal(chapterCellState(visible, '心臟', rows.護二甲[1].progress, now).state, 'inProgress');
  assert.equal(chapterCellState(visible, '血液', rows.護二甲[3].progress, now).state, 'inProgress');
  assert.equal(chapterCellState(visible, '血液', empty, now).overdue, true);
  assert.equal(chapterCellState(visible, '血液', rows.護二甲[1].progress, now).lateDone, true);
  assert.equal(chapterCellState(visible, '血液', rows.護二甲[0].progress, now).lateDone, false);
  const p = structuredClone(rows.護二甲[1].progress);
  delete p.units.blood1.passedAt;
  delete p.units.blood2.passedAt;
  assert.equal(chapterCellState(visible, '血液', p, now).lateDone, false);
  const due = parseCourseTime(visible.chapters!.血液.dueAt);
  assert.equal(chapterCellState(visible, '血液', empty, due).overdue, false);
  assert.equal(chapterCellState(visible, '血液', empty, due + 1).overdue, true);
  assert.equal(JSON.stringify(c), before);
});
test('兩班完整名冊、可見性與覆寫：矩陣n/m和計分完成格一致，全部班級加總重算', () => {
  const summaries = c.classIds.map((cl) => classCompletionSummary(c, cl, rows[cl], now));
  for (const cl of c.classIds) {
    const visible = forClass(c, cl),
      s = classCompletionSummary(c, cl, rows[cl], now);
    for (const r of rows[cl]) {
      const cells = orderedChapters(visible).map(({ name }) =>
        chapterCellState(visible, name, r.progress, now),
      );
      assert.equal(
        completion(visible, r.progress).done,
        cells.filter((x) => x.eligible && x.state === 'done').length,
      );
      assert.equal(completion(visible, r.progress).total, cells.filter((x) => x.eligible).length);
    }
    for (const { name } of orderedChapters(visible)) {
      const done = rows[cl].filter((r) => chapterCompletion(visible, name, r.progress).done).length;
      assert.equal(s.rates[name].percent, (done / rows[cl].length) * 100);
    }
  }
  assert.equal(summaries[0].count, 8);
  assert.equal(summaries[1].count, 10);
  assert.equal(summaries[0].requiredTotal, 3);
  assert.equal(summaries[1].requiredTotal, 2);
  assert.equal(summaries[1].rates.呼吸系統, undefined);
  assert.notEqual(summaries[0].rates.血液.dueAt, summaries[1].rates.血液.dueAt);
  assert.equal(summaries[0].rates.補充.required, false);
  const total = allClassCompletionSummary(summaries);
  assert.equal(total.count, 18);
  assert.equal(total.allDone, 3);
  assert.equal(
    total.doneSum,
    summaries.reduce((s, x) => s + x.doneSum, 0),
  );
  assert.equal(
    total.overdue,
    summaries.reduce((s, x) => s + x.overdue, 0),
  );
  assert.equal(total.rates.血液.percent, (4 / 18) * 100);
  assert.notEqual(
    total.rates.血液.percent,
    (summaries[0].rates.血液.percent! + summaries[1].rates.血液.percent!) / 2,
  );
  assert.equal(total.rates.呼吸系統.total, 8, '不可見的班不計該欄分母');
  assert.equal(total.requiredTotal, 44 / 18);
  const zero = classCompletionSummary(c, '護二甲', [], now);
  assert.equal(zero.rates.血液.percent, null);
  assert.equal(zero.averageDone, null);
  const optionalOverride = structuredClone(c);
  optionalOverride.chapterOverrides!.護二乙.補充 = { required: true };
  const optionalSummary = classCompletionSummary(optionalOverride, '護二乙', rows.護二乙, now);
  assert.equal(optionalSummary.requiredTotal, 3, '班級可把同一單元覆寫為必做');
  assert.equal(optionalSummary.rates.補充.required, true);
  assert.equal(summaries[0].rates.補充.required, false, '另一班維持選看');
  assert.equal(rows.護二甲[5].uid, null);
  assert.equal(summaries[0].rates.血液.total, 8, '未登入學生仍在分母');
});
test('CSV使用同一格子狀態且只含傳入篩選名單；不把無成績改成零分', () => {
  const csv = matrixCsv(c, '護二甲', [rows.護二甲[1], rows.護二甲[5]], now);
  assert.equal(csv.length, 2);
  assert.equal(csv[0].血液, '逾期完成');
  assert.equal(csv[1].呼吸系統, '未開放');
  assert.equal(csv[0].已完成, 1);
  assert.equal(csv[0].應完成, 3);
  assert.equal(
    chapterCellLabel(chapterCellState(visible, '血液', rows.護二甲[5].progress, now)),
    '逾期未完成',
  );
  assert.equal(rows.護二甲[5].progress.units.blood1, undefined);
});
test('既有getCompletion分頁讀完53人；失敗不回傳部分名單、重複游標不無限讀取', async () => {
  const pages = [
    {
      course: c,
      rows: Array.from({ length: 50 }, (_, i) => ({ ...rows.護二甲[0], studentId: String(i) })),
      next: '49',
    },
    {
      course: c,
      rows: Array.from({ length: 3 }, (_, i) => ({ ...rows.護二甲[0], studentId: String(i + 50) })),
      next: null,
    },
  ];
  const calls: any[] = [],
    progress: number[] = [];
  const api = {
    preview: false,
    async call(name: string, data: any) {
      calls.push({ name, data });
      return pages.shift();
    },
  } as API;
  const loaded = await loadCompletionClass(api, c.id, '護二甲', (n) => progress.push(n));
  assert.equal(loaded.rows.length, 53);
  assert.deepEqual(progress, [50, 53]);
  assert.deepEqual(
    calls.map((x) => x.data.after),
    ['', '49'],
  );
  assert(calls.every((x) => x.name === 'getCompletion'));
  let n = 0;
  await assert.rejects(
    () =>
      loadCompletionClass(
        {
          preview: false,
          async call() {
            if (n++) throw Error('離線');
            return { course: c, rows: [rows.護二甲[0]], next: 'cursor' } as any;
          },
        },
        c.id,
        '護二甲',
        () => {},
      ),
    /離線/,
  );
  await assert.rejects(
    () =>
      loadCompletionClass(
        {
          preview: false,
          async call() {
            return { course: c, rows: [], next: 'cursor' } as any;
          },
        },
        c.id,
        '護二甲',
        () => {},
      ),
    /游標重複/,
  );
  n = 0;
  await assert.rejects(
    () =>
      loadCompletionClass(
        {
          preview: false,
          async call() {
            return { course: n++ ? { ...c, publishedAt: 2 } : c, rows: [], next: 'cursor' } as any;
          },
        },
        c.id,
        '護二甲',
        () => {},
      ),
    /重新更新到學生端/,
  );
  // 分頁途中名冊改變：整次作廢並自動重讀一次；仍在變動才回報，不拼出兩版名冊。
  const paged = (keys: string[]) => {
    let i = 0;
    return {
      preview: false,
      async call(_name: string, data: any) {
        const rosterKey = keys[i++];
        return { course: c, rosterKey, rows: [rows.護二甲[data.after ? 1 : 0]], next: data.after ? null : 'x' } as any;
      },
    } as API;
  };
  // 只有活動歷史、沒有作答欄位的進度也要能顯示。
  const historyOnly = { preview: false, call: async () => ({ course: c, rosterKey: 'k', next: null, rows: [{ ...rows.護二甲[0], progress: { activityHistory: {} } }] }) } as unknown as API;
  assert.deepEqual((await loadCompletionClass(historyOnly, c.id, '護二甲', () => {})).rows[0].progress, { activityHistory: {}, units: {}, activities: {} });
  assert.equal((await loadCompletionClass(paged(['a', 'b', 'b', 'b']), c.id, '護二甲', () => {})).rows.length, 2);
  await assert.rejects(() => loadCompletionClass(paged(['a', 'b', 'c', 'd']), c.id, '護二甲', () => {}), /名冊有變動/);
});

test('選看及不可計分單元不標逾期，也不影響逾期人數與CSV', () => {
  const optional = structuredClone(c);
  for (const chapter of Object.values(optional.chapters!)) chapter.required = false;
  delete optional.chapterOverrides;
  const course = forClass(optional, '護二甲');
  for (const r of rows.護二甲) {
    for (const { name } of orderedChapters(course)) {
      const cell = chapterCellState(course, name, r.progress, now);
      assert.equal(cell.eligible, false);
      assert.equal(cell.overdue, false);
      assert.equal(cell.lateDone, false);
    }
  }
  assert.equal(classCompletionSummary(optional, '護二甲', rows.護二甲, now).overdue, 0);
  assert(
    matrixCsv(optional, '護二甲', rows.護二甲, now).every((r) =>
      Object.values(r).every((value) => !String(value).includes('逾期')),
    ),
  );
  const unscored = structuredClone(visible);
  for (const u of Object.values(unscored.units)) u.bankVersion = '';
  for (const ch of Object.values(unscored.chapters!)) ch.activities = [];
  assert.equal(chapterCellState(unscored, '血液', emptyProgress(), now).overdue, false);
});

test('有紀錄的 Antigravity 教材：ag1、ag2、多位數 agN 計入；v1、缺連字號與非結尾不計', () => {
  for (const version of [
    'kidney-anatomy-ag1', 'gi-wall-overview-ag2', 'stomach-ag12',
    'intestines-ag1', 'liver-biliary-ag1', 'pancreas-gi-hormones-ag1', 'nutrient-absorption-ag1',
  ]) {
    assert.equal(recordedMaterial(version), true, version);
  }
  for (const version of ['stomach-v1', 'stomachag2', 'ag2', 'stomach-ag', 'stomach-ag2-extra', '', undefined]) {
    assert.equal(recordedMaterial(version), false, String(version));
  }
});

test('CSV：同名單元或與固定欄位同名時，每個單元都保留一欄', () => {
  const same = structuredClone(c), names = Object.keys(same.chapters!);
  same.chapters![names[0]].title = '同名';
  same.chapters![names[1]].title = '同名';
  same.chapters![names[2]].title = '應完成';
  same.classNames = { 護二甲: '甲班' };
  const before = Object.keys(matrixCsv(c, '護二甲', rows.護二甲, now)[0]), row = matrixCsv(same, '護二甲', rows.護二甲, now)[0];
  assert.equal(Object.keys(row).length, before.length);
  assert.equal(row.應完成, matrixCsv(c, '護二甲', rows.護二甲, now)[0].應完成, '固定欄位不被蓋掉');
  assert.equal(row.班級, '甲班');
  assert.deepEqual([...uniqueColumns([{ name: 'a', label: '甲' }, { name: 'b', label: '甲' }, { name: 'c', label: '甲（a）' }], ['姓名']).values()], ['甲（a）', '甲（b）', '甲（a）（c）']);
});
