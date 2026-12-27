import { createRoot } from 'react-dom/client';
import { CompletionPage } from '../../src/App';
import type { API } from '../../src/service';
import type { Course, Progress } from '../../shared/model';
import { orderedChapters } from '../../shared/model';
import { boardStudents, type CompletionStudent } from '../../shared/completionBoard';
import { packBoard, rowsSummary } from '../../shared/completionBase';
import { recentDays } from '../../shared/studentUsage';
import { emptyTiming } from '../../shared/timingStats';
import { fixtureCourse, fixtureNow, fixtureRows } from './completion-board-data';

const hour = 3600000,
  course: Course = structuredClone(fixtureCourse),
  rows: Record<string, CompletionStudent[]> = structuredClone(fixtureRows);
course.classIds = [...course.classIds, '護二丙', 'test'];
course.classNames = { 護二丙: '護二丙（只考試）' };
course.classUnits = { ...course.classUnits, 護二丙: [] };
const activity = { phase: 'after' as const, url: 'https://example.edu/', description: '' };
course.chapters!.血液.activities.push(
  { ...activity, id: 'video', title: '血液影片', type: 'youtube' },
  { ...activity, id: 'link', title: '衛教網頁', type: 'link' },
  { ...activity, id: 'work', title: '課後作業', type: 'assignment' },
);
const timing = (classId: string, seconds: number, extra = {}) => ({
  ...emptyTiming(true, classId),
  attempts: 1,
  seconds: seconds * 10,
  questions: 10,
  first: { id: 'a', at: 1, score: 100, seconds: seconds * 10, questions: 10, cv: 0.8 },
  ...extra,
});
for (const classId of ['護二甲', '護二乙'])
  rows[classId].forEach((r, i) => {
    const p: Progress = r.progress;
    p.activities['chapter:血液_link'] = { position: 0, completed: i % 2 === 0, updatedAt: fixtureNow - i * 9 * hour };
    if (i === 0) p.activities['chapter:血液_video'] = { position: 60, completed: true, updatedAt: fixtureNow - hour };
    if (i === 1) p.activities['chapter:血液_video'] = { position: 30, completed: false, updatedAt: fixtureNow - 30 * hour };
    if (i === 2) p.activityHistory = { 'chapter:血液_read': { opens: 1, completions: 0, lastAt: fixtureNow - hour } };
    for (const unit of Object.values(p.units)) unit.timing = timing(classId, 30);
    if (i === 0) p.units.blood1.timing = timing(classId, 5);
    if (i === 2) p.units.blood1.timing = timing(classId, 30, { invalidCount: 2, leaveCount: 5, leaveSeconds: 90 });
    if (i === 4) p.units.blood1.timing = undefined; // 歷史時間尚未補算
  });
rows.護二丙 = [{ ...rows.護二甲[0], name: '周同學', studentId: '999030001', email: 'c@example.test', uid: 'c', classId: '護二丙', progress: { units: {}, activities: {} } }];
rows.test = [{ ...rows.護二甲[0], name: '測試帳號', studentId: 'T001', email: 't@example.test', uid: 't', classId: 'test' }];

const calls: { name: string; data: any }[] = [],
  notices: string[] = [],
  pending: (() => void)[] = [];
let started: number | null = 30,
  fail: boolean | string = false,
  paused = false,
  stale = '',
  missing = '',
  navigated = '';
const api: API = {
  preview: false,
  async call(name, data) {
    calls.push({ name, data });
    if (paused) await new Promise<void>((resolve) => pending.push(resolve));
    if (fail) throw Object.assign(Error('測試：讀取失敗'), typeof fail === 'string' ? { code: fail } : {});
    if (name === 'getCompletionBoard') {
      const ids: string[] = data.classId ? [data.classId] : course.classIds.filter((id) => id !== 'test');
      const classes = ids.map((classId) => ({
        classId,
        status: classId === missing ? ('unavailable' as const) : classId === stale ? ('stale' as const) : ('ok' as const),
        updatedAt: fixtureNow,
        duplicateAccounts: 0,
        summary: classId === missing ? null : rowsSummary(course, classId, boardStudents(rows[classId])),
      }));
      return packBoard({
        chapters: orderedChapters(course).map(({ name, chapter }) => ({ name, title: chapter.title })),
        classes,
        incomplete: classes.some((x) => x.status !== 'ok'),
        testClasses: ['test'],
      }, !data.classId) as any;
    }
    if (name === 'getCompletion') return { course, rosterKey: 'r', rows: rows[data.classId], next: null } as any;
    if (name === 'getClassPlatformUsage') {
      const now = Date.now(), day = 86400000;
      const one = (days: number, lastAt: number, devices: Record<string, number>) => ({ days, opens: days * 2, lastAt, devices });
      const samples = [
        one(5, now, { phone_ios_safari: 9 }), one(2, now - day, { phone_ios_line: 3, desktop_windows_edge: 1 }),
        one(0, now - 12 * day, {}), one(6, now, { tablet_ipados_safari: 4 }), one(1, now - 2 * day, { phone_android_chrome: 1, desktop_windows_edge: 1 }),
      ];
      const list = rows[data.classId].filter((r) => r.uid && r.enabled !== false);
      return { now, startedAt: started && now - started * day, students: started ? Object.fromEntries(samples.slice(0, list.length).map((x, i) => [list[i].uid, x])) : {} } as any;
    }
    if (name === 'getStudentPlatformUsage') {
      const last = data.until ? Date.parse(data.until + 'T00:00:00+08:00') : Date.now(), dates = recentDays(last, 28);
      const opens = [2, 0, 1, 3, 0, 1, 1], answered = [12, 0, 0, 30, 0, 0, 5];
      return { startedAt: Date.now() - 20 * 86400000, devices: { phone_ios_line: 4, desktop_windows_edge: 1 }, truncated: false,
        earlier: data.until ? null : recentDays(last, 29)[0],
        days: dates.map((date, i) => ({ date, opens: !data.until && i >= 7 ? opens[i % 7] : null, answered: answered[i % 7] })) } as any;
    }
    if (name === 'getAnswerIntegrityStats') return { scope: 'student', units: [] } as any;
    if (name === 'getHistory') return { rows: [], next: null } as any;
    if (name === 'getStudentUnitAttempts')
      return { rows: [
        { clientAt: 1762345080000, score: 70, mode: 'quiz', full: true },
        { clientAt: 1762345860000, score: 85, mode: 'quiz', full: true },
        { clientAt: 1762434120000, score: 95, mode: 'flashcard', full: false },
      ], total: 3, truncated: false } as any;
    if (name === 'getActivitySessions')
      return { found: true, sessions: [
        { startedAt: 1762345000000, lastAt: 1762346000000, maxLevel: 4, estimated: true },
        { startedAt: 1762348000000, lastAt: 1762349000000, completedAt: 1762349000000, estimated: true },
        { startedAt: 1762430000000, lastAt: 1762431000000, completedAt: 1762431000000 },
      ] } as any;
    throw Error('未預期的API ' + name);
  },
};
const root = createRoot(document.getElementById('root')!);
(window as any).completionTest = {
  calls,
  notices,
  pending,
  navigated: () => navigated,
  /** 套上教師後台的外框，寬度才與實際頁面相同。 */
  mount() {
    root.render(
      <div className="app">
        <aside className="sidebar">
          <div className="brand">課序</div>
          <nav>
            {['教學總覽', '課程與教材', '題庫管理', '班級名冊', '完成度看板', '單元開放', '題目分析', '報表與結算'].map((x) => (
              <button key={x} className={x === '完成度看板' ? 'active' : ''}>{x}</button>
            ))}
          </nav>
        </aside>
        <main>
          <div className="workspace">
            <CompletionPage course={course} api={api} notify={(s) => notices.push(s)} onNavigate={(tab) => (navigated = tab)} />
          </div>
        </main>
      </div>,
    );
  },
  setStarted(value: number | null) { started = value; },
  setStale(value: string) { stale = value; },
  setMissing(value: string) { missing = value; },
  setFail(value: boolean | string) { fail = value; },
  setPaused(value: boolean) { paused = value; },
  resolve() { pending.shift()?.(); },
  /** 換成另一位學生，進度相同。 */
  swap(classId: string, i: number) {
    rows[classId][i] = { ...rows[classId][i], studentId: '999010777', email: 'swap@example.test' };
  },
  /** 有學生新交卷：各班比較與已載入的明細會不同。 */
  submit(classId: string, i: number) {
    rows[classId][i] = { ...rows[classId][i], progress: structuredClone(rows[classId][0].progress) };
  },
};
(window as any).completionTest.mount();
