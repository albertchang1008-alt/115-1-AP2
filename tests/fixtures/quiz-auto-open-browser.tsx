import { createRoot } from 'react-dom/client';
import { QuizEntry } from '../../src/PlatformQuizStudent';
import { PlatformQuizTeacher, QuizClassDirectory } from '../../src/PlatformQuizTeacher';
import type { QuizLive } from '../../src/platformQuizApi';
import type { API } from '../../src/service';
import '../../src/style.css';
import '../../src/zuvio-exams.css';
import '../../src/platform-quiz.css';

// 真畫面接本機模擬器上的真後端；即時監聽以每 300ms 讀一次代替。
const q = new URLSearchParams(location.search);
const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: 'POST', body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw Error(out.error);
  return out;
};
const calls: string[] = [];
Object.assign(window, { quizCalls: calls });
const api = { preview: false, call: (name: string, data: unknown) => { calls.push(name); return post('/call', { name, data, as: q.get('as') }); } } as unknown as API;
const poll = (read: () => Promise<unknown>) => (next: (value: never) => void) => {
  let last = '';
  let alive = true;
  const run = async () => {
    const value = await read();
    const text = JSON.stringify(value);
    if (alive && text !== last) { last = text; next(value as never); }
  };
  void run();
  const timer = setInterval(run, 300);
  return () => { alive = false; clearInterval(timer); };
};
const live: QuizLive = {
  signal: (_c, classId) => poll(() => post('/signal', { classId })),
  recheck: (_c, classId) => post('/signal', { classId }),
  monitor: (_c, id) => poll(() => post('/monitor', { id })),
  events: () => () => () => {},
};
const courseId = q.get('course')!, classId = q.get('class')!, sittingId = q.get('sitting')!;
const sitting = { id: sittingId, label: '第一場', date: '2026-12-29', classIds: [classId] };
const exam = { id: 'exam', title: '合成小考', createdAt: 0, answerMode: 'platform' as const, sittings: [sitting] };
createRoot(document.getElementById('root')!).render(q.get('as') === 'teacher'
  ? <main className="zuvio pq-fixture-shell"><PlatformQuizTeacher api={api} live={live} courseId={courseId} className="合成甲班"
      row={{ exam, sitting }} reload={() => {}} back={() => {}} report={() => null} /></main>
  : q.get('as') === 'list'
    ? <main className="zuvio pq-fixture-shell"><QuizClassDirectory classes={[{ classId, name: '合成甲班', test: false }]} selected={classId}
        exams={[{ ...exam, sittings: [{ ...sitting, platformState: 'announced', opensAt: Number(q.get('at')) }] }]} select={() => {}} open={() => {}} back={() => {}} /></main>
    : <main className="pq-link-page"><QuizEntry api={api} courseId={courseId} classId={classId} sittingId={sittingId} live={live} /></main>);
