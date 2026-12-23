// 小考時間一到自動開放：後端行為驗證。執行：npm run quiz:auto-open
import assert from 'node:assert/strict';
import { act, answers, call, close, cRef, db, enroll, examId, handlers, quizRef, seed, sitting, student, studentId, teacher, view } from './lib/quiz-auto-open-env.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (at) => { while (Date.now() < at) await wait(at - Date.now() + 1); };
const stored = async (id) => (await quizRef(id).get()).data();
const row = async (id) => (await cRef.collection('zuvioExams').doc(examId).get()).data().sittings.find((s) => s.id === id);
const signal = async (classId) => (await db.doc('quizSignals/auto-open-fixture_' + classId).get()).data();
const start = (classId, i, id) => call('quizStart', student(classId, i), { sittingId: id, round: 0 });
const get = (classId, i, id) => call('quizGet', student(classId, i), { sittingId: id });
const tick = () => handlers.quizExpireDue.run({});
const HOUR = 3600_000;
/** 把預定時間直接移到過去，模擬時間已過（不經過會檢查時間的 quizControl）。 */
const rewind = (id, opensAt) => quizRef(id).update({ opensAt });

const cases = {
  async 'before time: rejects start, leaks nothing; on time: 54 concurrent starts open once'() {
    const c = 'burst';
    const s = await sitting(c);
    const opensAt = Date.now() + 2500;
    await act(s.id, 'announce', { opensAt });
    const early = await get(c, 0, s.id);
    assert.equal(early.state, 'announced');
    assert.equal(early.canStart, false);
    assert.equal(early.opensAt, opensAt);
    assert.equal(early.questions, undefined);
    assert.ok(!JSON.stringify(early).includes('合成題目'));
    await assert.rejects(start(c, 0, s.id), /尚未到開放時間/);
    assert.equal((await quizRef(s.id).collection('sessions').get()).size, 0);
    assert.deepEqual(await signal(c), { sittingId: s.id, state: 'announced', deadline: 0, opensAt });
    const ctl = (await stored(s.id)).ctl;
    await until(opensAt);
    assert.equal((await get(c, 0, s.id)).canStart, true, '還沒有人觸發時，學生也應看到可作答');
    const began = Date.now();
    const views = await Promise.all(Array.from({ length: 54 }, (_, i) => start(c, i, s.id)));
    console.log('54 concurrent starts ms', Date.now() - began);
    assert.deepEqual([...new Set(views.map((v) => v.deadline))], [opensAt + 600_000]);
    assert.ok(views.every((v) => v.questions.length === 5 && !JSON.stringify(v).includes('合成解析')));
    const quiz = await stored(s.id);
    assert.equal(quiz.ctl, ctl + 1, '只能開放一次');
    assert.equal(quiz.openedAt, opensAt);
    const r = await row(s.id);
    assert.equal(r.platformState, 'open');
    assert.equal(r.startsAt, opensAt);
    assert.equal((await signal(c)).state, 'open');
    await tick();
    const after = await stored(s.id);
    assert.equal(after.ctl, quiz.ctl);
    assert.equal(after.followUp, undefined);
  },
  async 'scheduler opens when nobody starts; deadline still from scheduled time; repeated and concurrent triggers open once'() {
    const c = 'sched';
    const s = await sitting(c);
    await act(s.id, 'announce', { opensAt: Date.now() + HOUR });
    await tick();
    assert.equal((await stored(s.id)).state, 'announced', '時間未到不可開放');
    const opensAt = Date.now() - 40_000;
    await rewind(s.id, opensAt);
    const { ctl } = await stored(s.id);
    await Promise.all([tick(), tick(), view(s.id), start(c, 0, s.id)]);
    const quiz = await stored(s.id);
    assert.deepEqual([quiz.state, quiz.ctl, quiz.openedAt, quiz.deadline, quiz.finalDeadline],
      ['open', ctl + 1, opensAt, opensAt + 600_000, opensAt + 600_000]);
    const saved = await call('quizSave', student(c, 0), { sittingId: s.id, round: 0, seq: 1, answers, submit: true });
    assert.equal(saved.session.state, 'submitted');
    await act(s.id, 'end');
    assert.equal((await stored(s.id)).state, 'released');
  },
  async 'late scheduler past the deadline: opens and closes in one run, start is refused'() {
    const c = 'late';
    const s = await sitting(c);
    await act(s.id, 'announce', { opensAt: Date.now() + HOUR });
    await enroll(c, 2);
    await rewind(s.id, Date.now() - HOUR);
    assert.equal((await get(c, 0, s.id)).canStart, false);
    await assert.rejects(start(c, 0, s.id), /停止接受作答/);
    await tick();
    const quiz = await stored(s.id);
    assert.equal(quiz.state, 'released');
    assert.equal(quiz.followUp, undefined);
    // 補入名冊的學生之後可以開補考
    await act(s.id, 'makeup', { studentIds: [studentId(c, 2)] });
    assert.equal((await call('quizStart', student(c, 2), { sittingId: s.id, round: 1 })).session.state, 'active');
  },
  async 'reschedule, early open and withdraw'() {
    const c = 'edit';
    const s = await sitting(c);
    const now = Date.now();
    await assert.rejects(act(s.id, 'announce', { opensAt: now - 1000 }), /晚於現在/);
    await assert.rejects(act(s.id, 'announce', { opensAt: now + 61 * 24 * HOUR }), /60 天/);
    await assert.rejects(act(s.id, 'announce', { opensAt: '10:10' }), /數值/);
    assert.equal((await stored(s.id)).state, 'prepared');
    await act(s.id, 'announce', { opensAt: now + HOUR });
    await act(s.id, 'schedule', { opensAt: now + 2 * HOUR });
    await act(s.id, 'duration', { seconds: 300 });
    assert.equal((await stored(s.id)).opensAt, now + 2 * HOUR);
    assert.equal((await signal(c)).opensAt, now + 2 * HOUR);
    assert.equal((await row(s.id)).opensAt, now + 2 * HOUR);
    await assert.rejects(act(s.id, 'schedule', { opensAt: now - 1 }), /晚於現在/);
    const listed = await call('zuvioListExams', teacher, { classId: c });
    assert.equal(listed[0].sittings.find((x) => x.id === s.id).opensAt, now + 2 * HOUR);
    await act(s.id, 'withdraw');
    assert.equal((await stored(s.id)).opensAt, undefined);
    assert.equal((await row(s.id)).opensAt, undefined);
    assert.equal(await signal(c), undefined);
    await assert.rejects(get(c, 0, s.id), /撤回/);
    await rewind(s.id, Date.now() - 1000); // 即使殘留時間，未公告的場次也不可自動開放
    await tick();
    assert.equal((await stored(s.id)).state, 'prepared');
    await act(s.id, 'announce', { opensAt: Date.now() + HOUR });
    const before = Date.now();
    await act(s.id, 'open');
    const quiz = await stored(s.id);
    assert.equal(quiz.opensAt, undefined);
    assert.ok(quiz.openedAt >= before && quiz.deadline === quiz.openedAt + 300_000, '提早開放從現在起算');
    await act(s.id, 'end');
  },
  async 'after the time has come teacher cannot reschedule, withdraw or change duration; open keeps scheduled deadline'() {
    const c = 'due';
    const s = await sitting(c);
    await act(s.id, 'announce', { opensAt: Date.now() + HOUR });
    const opensAt = Date.now() - 20_000;
    await rewind(s.id, opensAt);
    for (const [action, extra] of [['schedule', { opensAt: Date.now() + HOUR }], ['withdraw', {}], ['duration', { seconds: 60 }]])
      await assert.rejects(act(s.id, action, extra), /已到/);
    await act(s.id, 'open');
    assert.equal((await stored(s.id)).deadline, opensAt + 600_000);
    await act(s.id, 'end');
  },
  async 'roster: student added after the announcement can start and is listed; removed student is refused but stays listed'() {
    const c = 'roster';
    const s = await sitting(c);
    await act(s.id, 'announce', { opensAt: Date.now() + HOUR });
    await enroll(c, 2);
    await enroll(c, 1, { enabled: false });
    await rewind(s.id, Date.now() - 1000);
    assert.equal((await start(c, 2, s.id)).questions.length, 5);
    await assert.rejects(start(c, 1, s.id), /denied/);
    await tick();
    const { ids } = (await quizRef(s.id).collection('private').doc('roster').get()).data();
    assert.deepEqual(ids.sort(), [0, 1, 2].map((i) => studentId(c, i)));
    const monitor = (await view(s.id)).monitor;
    assert.equal(monitor.students[studentId(c, 2)].name, '合成roster2');
    assert.equal(monitor.students[studentId(c, 2)].startedRound, 0, '補名冊不可蓋掉作答狀態');
    await act(s.id, 'end');
  },
  async 'one quiz per class: conflicting schedule names the other sitting'() {
    const c = 'busy';
    const [a, b] = [await sitting(c, '甲場'), await sitting(c, '乙場')];
    await act(a.id, 'announce', { opensAt: Date.now() + HOUR });
    await assert.rejects(act(b.id, 'announce', { opensAt: Date.now() + 2 * HOUR }), /這班已有另一場小考「合成小考（甲場）」/);
    await assert.rejects(act(b.id, 'announce'), /這班已有另一場小考/);
    await act(a.id, 'withdraw');
  },
  async 'manual flow unchanged: no schedule means no auto open, late roster still refused, deadline from the click'() {
    const c = 'manual';
    const s = await sitting(c);
    await act(s.id, 'announce');
    await assert.rejects(act(s.id, 'schedule', { opensAt: Date.now() + HOUR }), /已排定/);
    assert.deepEqual(await signal(c), { sittingId: s.id, state: 'announced', deadline: 0 });
    await tick();
    assert.equal((await stored(s.id)).state, 'announced');
    await assert.rejects(start(c, 0, s.id), /停止接受作答/);
    await enroll(c, 2);
    await act(s.id, 'open');
    const quiz = await stored(s.id);
    assert.equal(quiz.deadline, quiz.openedAt + 600_000);
    assert.equal(quiz.rosterLive, undefined);
    assert.equal(quiz.followUp, undefined);
    await assert.rejects(start(c, 2, s.id), /未開放給你/);
    assert.equal((await start(c, 0, s.id)).opensAt, undefined);
    await act(s.id, 'end');
  },
};

// 場次共用同一份考卷文件，但各用一班；依序跑，錯誤才容易定位。
let failed = 0;
try {
  await seed(['burst', 'sched', 'late', 'edit', 'due', 'roster', 'busy', 'manual'], (c) => c === 'burst' ? 54 : 2);
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.log('FAIL', name, '\n', error.stack); }
  }
} finally { await close(); }
if (failed) process.exitCode = 1;
