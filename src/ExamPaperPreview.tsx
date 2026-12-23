import { useState, type ReactNode } from 'react';
import { sceneGroups, splitScene, type Scene } from '../shared/scene';
import type { QuizStudentView } from '../shared/platformQuiz';
import { QuizStudentCard } from './PlatformQuizStudent';
import { SceneBox, type SceneImageLoader } from './SceneBox';

export interface PreviewQuestion {
  id: string; text: string; options: { id: string; text: string }[]; answer: string; explanation?: string; scene?: Scene;
}

/** 匯入考卷的預覽：老師視角看正解，學生視角用真正的作答元件。兩者都不寫入任何紀錄。 */
export function ExamPaperPreview({ title, questions, load, shuffled, sceneTools }: {
  title: string; questions: PreviewQuestion[]; load: SceneImageLoader; shuffled?: boolean;
  /** 建立考卷前，每個情境框下方的加入／移除圖片。 */
  sceneTools?: (scene: Scene, passage: string) => ReactNode;
}) {
  const [student, setStudent] = useState(false);
  return <>
    <div className="z-tabs z-source" role="group" aria-label="預覽視角">
      <button type="button" className={student ? '' : 'active'} aria-pressed={!student} onClick={() => setStudent(false)}>老師視角</button>
      <button type="button" className={student ? 'active' : ''} aria-pressed={student} onClick={() => setStudent(true)}>學生視角</button>
    </div>
    {student ? <StudentPreview title={title} questions={questions} load={load} shuffled={shuffled} /> : <>
      <p className="muted">綠字加 ✓ 是正確答案。</p>
      {sceneGroups(questions).map((g) => {
        const list = <ol className="z-qs" start={g.from}>{g.items.map((q) => (
          <li key={q.id}>
            <p className="z-text">{splitScene(q.text).stem}</p>
            <ol className="z-opts z-inline" type="A">{q.options.map((o) => <li key={o.id} className={o.id === q.answer ? 'z-ans' : ''}>
              {o.text}{o.id === q.answer && <><span aria-hidden="true"> ✓</span><span className="z-sr">（正確答案）</span></>}</li>)}</ol>
            {q.explanation && <p className="muted">解析：{q.explanation}</p>}
          </li>
        ))}</ol>;
        if (!g.passage) return <div key={g.from}>{list}</div>;
        const to = g.from + g.items.length - 1;
        return <div key={g.from} className="z-scene">
          <SceneBox label={to > g.from ? `第 ${g.from}–${to} 題共用情境` : `第 ${g.from} 題的情境`} passage={g.passage} image={g.scene?.image} load={load}>
            {g.scene && sceneTools?.(g.scene, g.passage)}
          </SceneBox>
          {list}
        </div>;
      })}
    </>}
  </>;
}

function StudentPreview({ title, questions, load, shuffled }: { title: string; questions: PreviewQuestion[]; load: SceneImageLoader; shuffled?: boolean }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  // 只挑學生看得到的欄位，正解與解析不進學生元件。
  const view: QuizStudentView = {
    sittingId: 'preview', title, label: '', state: 'open', round: 0, serverAt: 0, deadline: 0, count: questions.length, canStart: true,
    questions: questions.map(({ id, text, options, scene }) => ({ id, text, options, ...(scene ? { scene } : {}) })),
  };
  return <>
    <p className="muted">和學生手機的作答畫面相同，不顯示正確答案。在這裡點選不會留下紀錄，時間也不會倒數。{shuffled && (questions.some((q) => splitScene(q.text).passage)
      ? '這裡照檔案順序；情境題組位置固定，沒有情境的題目每位學生順序不同。' : '這裡照檔案順序，每位學生實際看到的順序不同。')}</p>
    <div className="z-phone">
      <QuizStudentCard screen="answering" view={view} seconds={questions.length * 30} answers={answers} loadImage={load}
        choose={(id, option) => { setNote(''); setAnswers((old) => ({ ...old, [id]: option })); }}
        primary={() => setNote('這是預覽，不會真的交卷。')} />
    </div>
    <p className="z-phone-note" role="status">{note}</p>
  </>;
}
