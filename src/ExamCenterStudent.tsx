import { useEffect, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { auth } from './service';
import { quizLive, type QuizLive } from './platformQuizApi';
import { openInboxItems, type QuizInbox } from '../shared/examCenter';
import { formatQuizDurationText, quizHash } from '../shared/platformQuiz';

const clock = (ms: number) => new Intl.DateTimeFormat('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Taipei' }).format(new Date(ms));

/** 學生首頁「我的補考」：只列出指派給自己、開放時段還沒結束的補考（試務中心 1.18.0）。 */
export function MakeupInbox({ courseId, live = quizLive, email }: { courseId: string; live?: QuizLive; email?: string }) {
  const address = (email || auth?.currentUser?.email || '').toLowerCase();
  const [inbox, setInbox] = useState<QuizInbox | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!address) return;
    let stop = () => {};
    try { if (live.inbox) stop = live.inbox(courseId, address)(setInbox, () => {}); } catch {}
    return () => stop();
  }, [live, courseId, address]);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const items = openInboxItems(inbox, now);
  if (!items.length) return null;
  return <section className="makeup-inbox" aria-labelledby="makeup-inbox-title" data-ui>
    <h2 id="makeup-inbox-title"><ClipboardCheck aria-hidden="true" /> 我的補考</h2>
    <ul>
      {items.map((item) => <li key={item.sittingId}>
        <div>
          <strong>{item.title}</strong>
          <span>{item.label}・作答時間 {formatQuizDurationText(item.baseSeconds)}</span>
          <span>請在 {clock(item.deadline)} 前開始</span>
        </div>
        <a className="button primary" href={quizHash(courseId, item.sittingId)}>進入補考</a>
      </li>)}
    </ul>
    <p className="makeup-inbox-note">一次只能作答一份；交卷後才能開始下一份。</p>
  </section>;
}
