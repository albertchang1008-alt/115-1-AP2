import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Student from '../../src/Student';
import { QuizLinkPage } from '../../src/PlatformQuizStudent';
import { quizLive } from '../../src/platformQuizApi';
import type { API } from '../../src/service';
import type { Course } from '../../shared/model';
import { parseQuizHash } from '../../shared/platformQuiz';
import '../../src/style.css';
import '../../src/zuvio-exams.css';
import '../../src/platform-quiz.css';

// 只考試班級的真首頁接本機模擬器上的真後端；即時監聽以每 300ms 讀一次代替，其餘與正式頁面相同。
const as = new URLSearchParams(location.search).get('as')!;
const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: 'POST', body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw Error(out.error);
  return out;
};
const read = (classId: string) => post('/signal', { classId });
Object.assign(quizLive, {
  signal: (_c: string, classId: string) => (next: (value: unknown) => void) => {
    let last = '';
    const run = async () => { const value = await read(classId); const text = JSON.stringify(value); if (text !== last) { last = text; next(value); } };
    void run();
    const timer = setInterval(run, 300);
    return () => clearInterval(timer);
  },
  recheck: (_c: string, classId: string) => read(classId),
});
const quizNames = ['quizGet', 'quizStart', 'quizSave', 'quizLeave', 'quizMood', 'quizRecentMood'];
const base = { preview: false, call: (name: string, data: unknown) => quizNames.includes(name) ? post('/call', { name, data, as }) : Promise.resolve({}) };
const api = new Proxy(base, { get: (t, k) => t[k as keyof typeof t] ?? (async () => ({})) }) as unknown as API;

// 與 App 相同：先登記網址監聽，載入課程後才掛上學生首頁（順序相反時，首頁會把小考網址當成無效路徑改回去）
function Page() {
  const [, redraw] = useState('');
  const [course, setCourse] = useState<Course>();
  useEffect(() => {
    const on = () => redraw(location.hash);
    addEventListener('hashchange', on);
    void post('/course', { as }).then(setCourse);
    return () => removeEventListener('hashchange', on);
  }, []);
  if (!course) return null;
  const quiz = parseQuizHash(location.hash);
  return quiz
    ? <QuizLinkPage api={api} courseId={quiz.courseId} classId={course.enrollmentClassId} sittingId={quiz.sittingId} signedIn loading={false} error="" login={() => {}} />
    : <Student api={api} course={course} uid={as} notify={() => {}} />;
}
createRoot(document.getElementById('root')!).render(<Page />);
