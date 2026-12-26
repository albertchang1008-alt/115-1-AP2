import { ReactNode, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { Course } from '../shared/model';
import type { CompletionStudent } from '../shared/completionBoard';
import {
  boardItems,
  itemCell,
  itemKindLabels,
  itemStateLabels,
  itemTimeLabels,
  type ItemCell,
  type ItemState,
} from '../shared/completionDetail';
import { downloadCsv, recentTime, symbols } from './CompletionBoard';

const states: ItemState[] = ['done', 'inProgress', 'notStarted'],
  order: Record<ItemState, number> = { notStarted: 0, inProgress: 1, done: 2 };
const stateText = (cell: ItemCell) => (cell.notOpen ? '未開放' : itemStateLabels[cell.state]);
const csvTime = (t?: number) => (t ? new Date(t).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' }) : '');

/** 一項活動的全班名單。只用已讀進來的進度，切換單元、活動與匯出都不再讀取。 */
export function CompletionActivity({
  course,
  className,
  students,
  displayName,
  displayId,
  nameToggle,
  openStudent,
  onNavigate,
}: {
  /** currentClassCourse 的結果。 */
  course: Course;
  className: string;
  students: CompletionStudent[];
  displayName: (s: string) => string;
  displayId: (s: string) => string;
  nameToggle: ReactNode;
  openStudent: (s: CompletionStudent) => void;
  onNavigate?: (tab: string) => void;
}) {
  const chapters = useMemo(() => boardItems(course), [course]);
  const [chapterName, setChapterName] = useState(''),
    [key, setKey] = useState(''),
    [onlyOpen, setOnlyOpen] = useState(false),
    [sort, setSort] = useState('open');
  const chapter = chapters.find((x) => x.name === chapterName) || chapters[0],
    item = chapter?.items.find((x) => x.key === key) || chapter?.items[0];
  const reports = (
    <p className="muted">
      作業和反思請到
      {onNavigate ? (
        <button className="completion-link" onClick={() => onNavigate('reports')}>
          報表與結算
        </button>
      ) : (
        '「報表與結算」'
      )}
      查看。
    </p>
  );
  if (!item)
    return (
      <section className="panel">
        <p>此班目前單元沒有可查看的活動或測驗。</p>
        {reports}
      </section>
    );
  const now = Date.now(),
    all = students.map((student) => ({ student, cell: itemCell(course, item, student, now) })),
    count = (state: ItemState) => all.filter((x) => x.cell.state === state).length;
  const rows = all
    .filter((x) => !onlyOpen || x.cell.state !== 'done')
    .sort(
      (a, b) =>
        (sort === 'open' ? order[a.cell.state] - order[b.cell.state] : 0) ||
        a.student.studentId.localeCompare(b.student.studentId, 'zh-TW', { numeric: true }),
    );
  const quiz = item.kind === 'quiz',
    material = item.kind === 'material',
    timeLabel = itemTimeLabels[item.kind],
    scope = onlyOpen ? '只看未完成' : '全班';
  const csv = () =>
    rows.map(({ student: s, cell }) => ({
      姓名: s.name,
      學號: s.studentId,
      班級: className,
      單元: chapter.title,
      活動: `${item.title}（${itemKindLabels[item.kind]}）`,
      狀態: stateText(cell),
      [timeLabel]: csvTime(cell.at),
      ...(material
        ? { 首次完成: csvTime(cell.firstDoneAt), 備註: [cell.estimated && '時間含推估', cell.mismatch && '紀錄不一致'].filter(Boolean).join('、') }
        : {}),
      ...(quiz ? { 最高分: cell.best ?? '', '作答次數（含練習）': cell.attempts } : {}),
      匯出範圍: scope,
    }));
  return (
    <section className="panel">
      <div className="toolbar completion-toolbar">
        <label>
          單元：
          <select
            aria-label="單元"
            value={chapter.name}
            onChange={(e) => {
              setChapterName(e.target.value);
              setKey('');
            }}
          >
            {chapters.map((x) => (
              <option key={x.name} value={x.name}>
                {x.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          活動：
          <select aria-label="活動" value={item.key} onChange={(e) => setKey(e.target.value)}>
            {chapter.items.map((x) => (
              <option key={x.key} value={x.key}>
                {x.title}｜{itemKindLabels[x.kind]}
                {!x.required && '（選做）'}
              </option>
            ))}
          </select>
        </label>
        <span className="completion-actions">
          <button
            title="匯出包含完整姓名及學號"
            disabled={!rows.length}
            onClick={() =>
              downloadCsv(`${className}-${chapter.title}-${item.title}-${scope}.csv`.replace(/[\\/:*?"<>|]/g, '_'), csv())
            }
          >
            <Download size={16} />
            匯出 CSV
          </button>
        </span>
      </div>
      <dl className="completion-counts">
        {states.map((state) => (
          <div key={state}>
            <dt>
              {symbols[state]} {itemStateLabels[state]}
            </dt>
            <dd>{count(state)} 人</dd>
          </div>
        ))}
      </dl>
      <div className="toolbar completion-toolbar">
        <label className="completion-filter">
          <input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} />
          只看未完成
        </label>
        {nameToggle}
        <label>
          排序：
          <select aria-label="活動名單排序" value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="open">未完成在前</option>
            <option value="studentId">學號</option>
          </select>
        </label>
      </div>
      {all.some((x) => x.cell.notOpen) && <p className="notice">此單元尚未開放，未開始的學生不需要催繳。</p>}
      <div className="tablewrap completion-tablewrap">
        <table aria-label={`${item.title}全班名單`}>
          <thead>
            <tr>
              <th className="completion-identity">姓名／學號</th>
              <th>這個活動</th>
              {quiz && <th>最高分</th>}
              {quiz && <th>作答次數</th>}
              <th>{timeLabel}</th>
              {material && <th>首次完成</th>}
              <th>紀錄</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ student: s, cell }) => (
              <tr key={s.email || s.studentId}>
                <th scope="row" className="completion-identity">
                  <span className="completion-board-name">{displayName(s.name)}</span>
                  <small className="block">
                    {displayId(s.studentId)}
                    {!s.uid && '・尚無帳號'}
                  </small>
                </th>
                <td>
                  {cell.notOpen ? symbols.notOpen : symbols[cell.state]} <strong>{stateText(cell)}</strong>
                  {cell.mismatch && <small className="block completion-note">有走完紀錄，但沒有完成紀錄</small>}
                </td>
                {quiz && <td>{cell.best ?? '—'}</td>}
                {quiz && <td>{cell.attempts}</td>}
                <td>{cell.at ? recentTime(cell.at, now) : '—'}</td>
                {material && (
                  <td>
                    {cell.firstDoneAt ? recentTime(cell.firstDoneAt, now) : '—'}
                    {cell.estimated && <small className="block">含推估</small>}
                  </td>
                )}
                <td>
                  <button className="completion-view" onClick={() => openStudent(s)}>
                    查看
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>{students.length ? '全班都已完成。' : '此班名冊沒有學生。'}</p>}
      {quiz && <p className="muted">作答次數含閃卡與複習。未送出的作答不會出現在這裡。</p>}
      {item.kind === 'video' && <p className="muted">影片在平台內播放結束才算完成，到 YouTube 觀看不會記錄。</p>}
      {item.kind === 'link' && <p className="muted">連結由學生按「確認已閱讀」才算完成。</p>}
      {reports}
    </section>
  );
}
