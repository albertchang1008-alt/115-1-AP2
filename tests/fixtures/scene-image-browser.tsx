import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ZuvioTab } from '../../src/ZuvioExams';
import Student from '../../src/Student';
import { QuizLinkPage } from '../../src/PlatformQuizStudent';
import { quizLive } from '../../src/platformQuizApi';
import { parseQuizHash } from '../../shared/platformQuiz';
import '../../src/style.css';
import '../../src/zuvio-exams.css';
import '../../src/platform-quiz.css';
// 老師試務中心與學生首頁接本機模擬器上的真後端；即時監聽以每 300ms 讀一次代替。
const as = new URLSearchParams(location.search).get('as')!;
const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: 'POST', body: JSON.stringify(body) }); const out = await res.json();
  if (!res.ok) throw Error(out.error); return out;
};
const poll = (read: () => Promise<unknown>) => (next: (v: any) => void) => {
  let last = '', alive = true;
  const run = async () => { const v = await read(); const t = JSON.stringify(v); if (alive && t !== last) { last = t; next(v); } };
  void run(); const timer = setInterval(run, 300); return () => { alive = false; clearInterval(timer); };
};
Object.assign(quizLive, {
  signal: (_c: string, classId: string) => poll(() => post('/signal', { classId })),
  recheck: (_c: string, classId: string) => post('/signal', { classId }),
  monitor: (_c: string, id: string) => poll(() => post('/monitor', { id })), events: () => () => () => {},
});
const names = /^(quiz|zuvio|examCenter|prescription)/;
const base = { preview: false, call: (name: string, data: unknown) => names.test(name) ? post('/call', { name, data, as }) : Promise.resolve({}) };
const api = new Proxy(base, { get: (t, k) => (t as any)[k] ?? (async () => ({})) }) as any;
function Teacher() { const [m, set] = useState(''); return <main className="wide"><p id="toast">{m}</p><ZuvioTab api={api} courseId="auto-open-fixture" notify={set} moodEnabled={false} prescriptionEnabled /></main>; }
function Pupil() {
  const [, redraw] = useState(''); const [course, setCourse] = useState<any>();
  useEffect(() => { const on = () => redraw(location.hash); addEventListener('hashchange', on); void post('/course', { as }).then(setCourse); return () => removeEventListener('hashchange', on); }, []);
  if (!course) return null; const quiz = parseQuizHash(location.hash);
  return quiz ? <QuizLinkPage api={api} courseId={quiz.courseId} classId={course.enrollmentClassId} sittingId={quiz.sittingId} signedIn loading={false} error="" login={() => {}} />
    : <Student api={api} course={course} uid={as} notify={() => {}} />;
}
createRoot(document.getElementById('root')!).render(as === 'teacher' ? <Teacher /> : <Pupil />);
