import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import qrcode from 'qrcode-generator';
import {
  formatCountdown, formatOpensAt, formatQuizDurationText, quizHash, quizLeaveCsv, summarizeQuizLeaves, taipeiInputValue,
  type QuizLeaveSummary, type QuizMonitor, type QuizState, type QuizStudentView, type TeacherQuizOrigin,
} from '../shared/platformQuiz';
import { parseCourseTime } from '../shared/model';
import { maskStudentName } from '../shared/zuvioExt';
import {
  PRESENCE_LABELS, PRESENCE_MARK_LABELS, PRESENCE_NOTE_MAX, PRESENCE_WINDOW_MS, actualExamDate,
  type QuizPresenceDetail, type QuizPresenceMark, type QuizPresenceRow, type QuizPresenceSummary,
} from '../shared/quizPresence';
import { taipeiDate, taipeiTime } from '../shared/attendance';
import { quizLive, type LiveLeaveEvent, type PresenceAttendanceMeta, type QuizLive, type QuizPresenceView, type QuizTeacherView } from './platformQuizApi';
import { LiveView, type LiveData, type Projection } from './AttendanceAdmin';
import { QuizStudentCard, quizDuration } from './PlatformQuizStudent';
import type { API } from './service';
import type { ClassExamSummary, ClassSitting } from './zuvioApi';
import type { ClassDirectoryEntry } from './teacherClassDirectories';
import { useVisibleInterval } from './useVisibleInterval';
import {
  captureServerClock, clockWarningText, readServerClock, shouldResyncAfterHidden, type ServerClockSnapshot,
} from './serverClock';

export type ListedQuiz = { exam: ClassExamSummary; sitting: ClassSitting };
type TeacherAction = 'duration' | 'announce' | 'schedule' | 'withdraw' | 'open' | 'extend' | 'extendStudent' | 'end' | 'makeup';
export const quizStatusLabels: Record<QuizState, string> = {
  prepared: '待公告', announced: '等待開放', open: '作答中', closing: '批改中', released: '成績已公布',
};
const showScore = (value?: number | null) => value == null ? '—' : Number(value.toFixed(2)).toLocaleString('zh-TW');
const time = (value: number) => new Date(value).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
const rowState = (row: ListedQuiz) => row.exam.answerMode === 'platform'
  ? quizStatusLabels[row.sitting.platformState || 'prepared'] +
    (row.sitting.platformState === 'announced' && row.sitting.opensAt ? '・' + formatOpensAt(row.sitting.opensAt) + ' 自動開放' : '')
  : row.sitting.results ? '已有成績' : '待匯入';

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
  }
}

const errorText = (e: unknown) => (e as { message?: string })?.message || '操作失敗，請重試';
const shortDate = (date: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? `${Number(m[2])}/${Number(m[3])}` : date;
};
const rowActualDate = (sitting: ClassSitting) =>
  sitting.presence?.actualDate || actualExamDate(sitting.startsAt, sitting.date);
const withinSigninWindow = (closedAt: number | undefined, now: number) =>
  typeof closedAt === 'number' && closedAt > 0 && now <= closedAt + PRESENCE_WINDOW_MS;

function PresenceModal({
  summary,
  attendanceSessions = [],
  now,
  busy,
  error,
  maskName,
  onOpenSignin,
  onDismiss,
}: {
  summary: QuizPresenceSummary;
  attendanceSessions?: PresenceAttendanceMeta[];
  now: number;
  busy: boolean;
  error: string;
  maskName?: (name: string) => string;
  onOpenSignin: () => void;
  onDismiss: () => void;
}) {
  const [showNames, setShowNames] = useState(false);
  const modalRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    modalRef.current?.focus();
  }, []);
  const noAtt = summary.status === 'no_attendance';
  const responderTotal = summary.responderCount ?? summary.pendingCount;
  const headingText = noAtt
    ? (responderTotal > 0 ? `這場還沒簽到，${responderTotal} 人作答` : '這場還沒簽到，請開放簽到')
    : `有 ${summary.pendingCount} 人作答了，但還沒簽到`;
  const today = taipeiDate(now);
  const latestReopenable = [...attendanceSessions]
    .filter((s) => s.status === 'closed' && s.date === today)
    .sort((a, b) => (b.closedAt || b.endsAt || 0) - (a.closedAt || a.endsAt || 0))[0];
  const willUnconfirm = Boolean(latestReopenable?.confirmedAt);
  const names = summary.pendingPreview || [];
  const formatName = (name: string) => (maskName ? maskName(name) : name);

  return (
    <div className="pq-presence-backdrop" role="dialog" aria-modal="true" aria-labelledby="pq-presence-modal-title">
      <div className="pq-presence-modal" data-presence-modal ref={modalRef} tabIndex={-1}>
        <h2 id="pq-presence-modal-title">{headingText}</h2>
        <p className="pq-presence-modal-sub">請先不要讓學生離開。</p>
        {willUnconfirm && (
          <p className="z-warn" role="status">重開簽到會撤銷該節點名（{latestReopenable.date} 第 {latestReopenable.period} 節）的「已確認」狀態。</p>
        )}
        {error && <p className="pq-error" role="alert">{error}</p>}
        {!noAtt && names.length > 0 && (
          <div className="pq-presence-names-wrap">
            <button type="button" aria-expanded={showNames} onClick={() => setShowNames((v) => !v)}>
              {showNames ? '收起名單' : '看名單'}
            </button>
            {showNames && (
              <ul className="pq-presence-names" data-presence-names>
                {names.map((item) => (
                  <li key={item.studentId}>
                    <strong>{formatName(item.name)}</strong>
                    <span>{item.startedAt ? `${taipeiTime(item.startedAt)} 開始作答` : ''}</span>
                  </li>
                ))}
                {summary.pendingCount > names.length && (
                  <li className="muted">還有 {summary.pendingCount - names.length} 人未簽到</li>
                )}
              </ul>
            )}
          </div>
        )}
        <div className="pq-presence-modal-actions">
          <button type="button" className="primary" disabled={busy} onClick={onOpenSignin}>
            {busy ? '開啟中…' : '開放簽到 1 分鐘'}
          </button>
          <button type="button" disabled={busy} onClick={onDismiss}>稍後再處理</button>
        </div>
        <p className="muted">按下後直接顯示簽到 QR。時間到還沒簽到的人，會列出來讓你確認在不在場。</p>
      </div>
    </div>
  );
}

const PRESENCE_SORT_ORDER: Record<string, number> = {
  pending: 0,
  absent_mark: 1,
  late_signed: 2,
  signed: 3,
  no_attendance: 4,
};

function PresenceNoteInput({
  studentId,
  name,
  savedNote,
  onSave,
}: {
  studentId: string;
  name: string;
  savedNote: string;
  onSave: (studentId: string, note: string) => Promise<void>;
}) {
  const [text, setText] = useState(savedNote);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState('');
  const lastSavedRef = useRef(savedNote);

  useEffect(() => {
    if (savedNote !== lastSavedRef.current) {
      lastSavedRef.current = savedNote;
      setText(savedNote);
      setStatus('idle');
    }
  }, [savedNote]);

  const handleBlur = async () => {
    const trimmed = text.trim();
    // 備註只有內容真的改變才送出（避免自動備註原文重存等無謂請求）。
    if (trimmed === lastSavedRef.current.trim()) return;
    setStatus('saving');
    setErrMsg('');
    try {
      await onSave(studentId, trimmed);
      lastSavedRef.current = trimmed;
      setText(trimmed);
      setStatus('saved');
    } catch (e) {
      setStatus('error');
      setErrMsg(errorText(e));
    }
  };

  return (
    <div className="pq-presence-note-cell">
      <input
        type="text"
        maxLength={PRESENCE_NOTE_MAX}
        value={text}
        aria-label={`${name} 的備註`}
        placeholder="輸入備註…"
        onChange={(e) => { setText(e.target.value); if (status === 'saved') setStatus('idle'); }}
        onBlur={() => void handleBlur()}
      />
      {status === 'saving' && <small className="muted">儲存中…</small>}
      {status === 'saved' && <small className="pq-note-saved">已儲存</small>}
      {status === 'error' && <small className="pq-error" role="alert">儲存失敗：{errMsg}</small>}
    </div>
  );
}

function PresencePanel({
  detail,
  summary,
  attendanceSessions,
  scores,
  displayName,
  now,
  busy,
  error,
  canOpenSignin,
  expanded,
  onToggleExpanded,
  onOpenSignin,
  onMark,
  onSaveNote,
}: {
  detail: QuizPresenceDetail;
  summary: QuizPresenceSummary;
  attendanceSessions: PresenceAttendanceMeta[];
  scores: Map<string, { score: number; presenceAbsent?: boolean }>;
  displayName: (id: string) => string;
  now: number;
  busy: boolean;
  error: string;
  canOpenSignin: boolean;
  expanded: boolean;
  onToggleExpanded: (next: boolean) => void;
  onOpenSignin: () => void;
  onMark: (studentId: string, mark: QuizPresenceMark) => void;
  onSaveNote: (studentId: string, note: string) => Promise<void>;
}) {
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const canOpenNow = canOpenSignin && !detail.legacy && withinSigninWindow(detail.closedAt, now);
  if (!expanded) {
    return (
      <section className="z-card pq-presence-panel pq-presence-collapsed" data-presence-panel data-presence-collapsed="true">
        <div className="pq-presence-summary-bar">
          <span className="pq-presence-summary-text">
            <strong>簽到對照</strong>：待確認 {summary.pendingCount} 人・不在場 {summary.absentCount} 人
            {detail.status === 'no_attendance' ? '（沒有點名紀錄）' : ''}
          </span>
          <span className="z-sp" />
          {canOpenNow && (
            <button type="button" className="primary" disabled={busy} onClick={onOpenSignin}>
              {busy ? '開啟中…' : '開放簽到 1 分鐘'}
            </button>
          )}
          <button type="button" aria-expanded={false} onClick={() => onToggleExpanded(true)}>
            展開
          </button>
        </div>
      </section>
    );
  }
  const allRows = Object.values(detail.rows);
  const isFlagged = (row: QuizPresenceRow) =>
    (row.result === 'pending' && !row.mark) || row.mark === 'absent' || row.lateSignedAfterMark || Boolean(row.note);
  const flaggedCount = allRows.filter(isFlagged).length;
  const rows = [...allRows]
    .filter((row) => !onlyFlagged || isFlagged(row))
    .sort((a, b) => {
      const rank = (r: QuizPresenceRow) => {
        if (r.result === 'pending' && !r.mark) return PRESENCE_SORT_ORDER.pending;
        if (r.mark === 'absent') return PRESENCE_SORT_ORDER.absent_mark;
        return PRESENCE_SORT_ORDER[r.result] ?? 5;
      };
      return rank(a) - rank(b) || a.startedAt - b.startedAt || a.studentId.localeCompare(b.studentId);
    });
  const attLabel = attendanceSessions.length
    ? attendanceSessions.map((s) => `${shortDate(s.date)} 第 ${s.period} 節`).join('、')
    : '無重疊正式點名';

  return (
    <section className="z-card pq-presence-panel" data-presence-panel data-presence-collapsed="false">
      <div className="pq-presence-head">
        <h3>簽到對照</h3>
        <span className="muted">對照點名：{attLabel}</span>
        <span className="z-sp" />
        <label className="z-check">
          <input type="checkbox" checked={onlyFlagged} onChange={(e) => setOnlyFlagged(e.target.checked)} />
          只看有提醒或備註的（{flaggedCount}）
        </label>
        {canOpenNow && (
          <button type="button" className="primary" disabled={busy} onClick={onOpenSignin}>
            {busy ? '開啟中…' : '開放簽到 1 分鐘'}
          </button>
        )}
        <button type="button" aria-expanded={true} onClick={() => onToggleExpanded(false)}>
          收合
        </button>
      </div>
      {detail.legacy && (
        <p className="muted">上線前場次：待確認僅提醒教師，不影響學生查看成績；只有按〔不在場〕才不採計。</p>
      )}
      {detail.status === 'no_attendance' && (
        <p className="pq-presence-neutral">這場沒有點名紀錄（全場不逐人標紅）。</p>
      )}
      {summary.absentCount > 0 && (
        <p className="muted">已標不在場 {summary.absentCount} 人：採計成績、平均、完成人數已排除；試題分析仍含未到場 {summary.absentCount} 人。</p>
      )}
      {error && <p className="pq-error" role="alert">{error}</p>}
      <div className="pq-presence-scroll">
        <table className="z-table pq-presence-table">
          <thead>
            <tr>
              <th>學號</th>
              <th>姓名</th>
              <th>點名結果</th>
              <th>簽到時間</th>
              <th>開始作答</th>
              <th>分數</th>
              <th>系統提醒</th>
              <th>在場確認</th>
              <th>備註（自動儲存）</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const score = scores.get(row.studentId);
              const isAbsent = row.mark === 'absent';
              const isPending = row.result === 'pending' && !row.mark;
              const reminder = isAbsent && row.lateSignedAfterMark
                ? '已標不在場後才簽到'
                : isAbsent
                  ? '未到場，成績不採計'
                  : isPending
                    ? '點名未簽，卻有作答'
                    : row.mark === 'present'
                      ? '已確認在場'
                      : '';
              return (
                <tr key={row.studentId} className={isPending ? 'pq-row-pending' : isAbsent ? 'pq-row-absent' : undefined}>
                  <td>{row.studentId}</td>
                  <td>{displayName(row.studentId)}</td>
                  <td className={row.result === 'pending' ? 'pq-res-pending' : row.result === 'signed' ? 'pq-res-signed' : undefined}>
                    {PRESENCE_LABELS[row.result]}
                    {row.lateSignedAfterMark && !isAbsent && <small className="muted">（考完才簽到）</small>}
                  </td>
                  <td>{row.signedAt ? time(row.signedAt) : '—'}</td>
                  <td>{row.startedAt ? time(row.startedAt) : '—'}</td>
                  <td>
                    {score ? (isAbsent ? <span className="muted">原始 {showScore(score.score)} 分（不採計）</span> : `${showScore(score.score)} 分`) : '—'}
                  </td>
                  <td>
                    {reminder && <span className={isPending ? 'pq-badge-pending' : isAbsent ? 'pq-badge-absent' : 'pq-badge-ok'}>{reminder}</span>}
                  </td>
                  <td className="pq-presence-btns">
                    {isAbsent ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`確定取消「${displayName(row.studentId)}」的不採計？分數與學生端成績會立即恢復。`)) {
                            onMark(row.studentId, 'present');
                          }
                        }}
                      >
                        取消不採計
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={row.mark === 'present' ? 'pq-btn-active' : undefined}
                          disabled={busy}
                          onClick={() => onMark(row.studentId, 'present')}
                        >
                          在場
                        </button>
                        <button
                          type="button"
                          className="pq-btn-danger"
                          disabled={busy}
                          onClick={() => onMark(row.studentId, 'absent')}
                        >
                          不在場
                        </button>
                      </>
                    )}
                  </td>
                  <td>
                    <PresenceNoteInput
                      studentId={row.studentId}
                      name={displayName(row.studentId)}
                      savedNote={row.note || ''}
                      onSave={onSaveNote}
                    />
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr><td colSpan={9} className="muted">沒有符合篩選條件的學生。</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="muted">只有教師按〔不在場〕才不採計成績；學生看不到備註。</p>
    </section>
  );
}

export function QuizClassDirectory({
  classes,
  exams,
  selected,
  select,
  open,
  back,
  attendanceEnabled = false,
  onOpenSignin,
  onDismissSignin,
  onCancelAbsent,
  busyKey = '',
  signinError = '',
  now = Date.now(),
}: {
  classes?: ClassDirectoryEntry[]; exams?: ClassExamSummary[]; selected: string;
  select: (id: string) => void; open: (row: ListedQuiz, autoSignin?: boolean) => void; back: () => void;
  attendanceEnabled?: boolean;
  onOpenSignin?: (row: ListedQuiz) => void;
  onDismissSignin?: (row: ListedQuiz) => Promise<void>;
  onCancelAbsent?: (row: ListedQuiz, studentId: string) => Promise<void>;
  busyKey?: string;
  signinError?: string;
  now?: number;
}) {
  const activeClass = classes?.find((row) => row.classId === selected);
  const [modalDismissedLocal, setModalDismissedLocal] = useState<Set<string>>(() => new Set());
  const bgRef = useRef<HTMLDivElement | null>(null);
  const rows = activeClass
    ? (exams || []).flatMap((exam) =>
        exam.sittings.filter((sitting) => sitting.classIds.includes(selected)).map((sitting) => ({ exam, sitting })))
        .sort((a, b) =>
          rowActualDate(b.sitting).localeCompare(rowActualDate(a.sitting)) ||
          (b.sitting.presence?.openedAt || b.sitting.startsAt || 0) - (a.sitting.presence?.openedAt || a.sitting.startsAt || 0))
    : [];
  const promptRow = activeClass && attendanceEnabled
    ? rows.find(({ sitting }) => {
        const p = sitting.presence;
        return p && !p.legacy && !p.dismissed && !p.postExamSignin && !modalDismissedLocal.has(sitting.id) &&
          (p.status === 'no_attendance' || p.pendingCount > 0) &&
          withinSigninWindow(p.actualClosedAt, now);
      })
    : undefined;
  const showListModal = Boolean(promptRow?.sitting.presence);
  useEffect(() => {
    const el = bgRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (el) el.inert = showListModal;
  }, [showListModal]);
  if (!activeClass) return <section className="z-card pq-teacher" data-quiz-teacher="classes" data-ui>
    <h3>選擇班級</h3>
    {classes?.length === 0 && <p>目前沒有已發布的班級。</p>}
    <div className="pq-class-grid">{classes?.map((row) =>
      <button key={row.classId} type="button" onClick={() => select(row.classId)}>
        <strong>{row.name || row.classId}{row.test ? '（測試班）' : ''}</strong>
      </button>
    )}</div>
  </section>;
  return <section className="z-card pq-teacher" data-quiz-teacher="class-quizzes" data-ui>
    <div ref={bgRef} className={showListModal ? 'pq-presence-bg-hidden' : undefined} aria-hidden={showListModal || undefined}>
    <button type="button" onClick={back}>← 班級列表</button>
    <h3>{activeClass.name}的小考</h3>
    {signinError && <p className="pq-error" role="alert">{signinError}</p>}
    {exams && !rows.length && <p>這個班級還沒有小考。</p>}
    <ul className="pq-quiz-list">{rows.map((row) => {
      const { exam, sitting } = row;
      const single = sitting.classIds.length === 1;
      const p = sitting.presence;
      const displayDate = rowActualDate(sitting);
      const hasPending = Boolean(p && p.pendingCount > 0);
      const hasAbsent = Boolean(p && p.absentCount > 0);
      const noAtt = Boolean(p && p.status === 'no_attendance');
      const canOpenNow = Boolean(attendanceEnabled && p && !p.legacy && withinSigninWindow(p.actualClosedAt, now));
      return <li key={sitting.id} className={hasPending ? 'pq-quiz-card pq-quiz-card-pending' : 'pq-quiz-card'}>
        <button type="button" className="pq-quiz-card-main" onClick={() => open(row)}>
          <strong>{exam.title}・{sitting.label}</strong>
          <span>{shortDate(displayDate)} {exam.answerMode === 'platform' && sitting.presence?.openedAt ? '開考' : ''}・{exam.answerMode === 'platform' ? '平台作答' : 'Zuvio 匯入'}・{rowState(row)}</span>
          {single && sitting.results && <span>完成 {sitting.results.matched} 人・平均 {showScore(sitting.results.average)}</span>}
        </button>
        {hasPending && p && (
          <div className="pq-list-alert pq-list-alert-pending">
            <div className="pq-list-alert-title">⚠ {p.pendingCount} 人沒簽到卻作答</div>
            <div className="pq-list-alert-body">
              <span>
                {p.pendingPreview.map((x) => `${x.name}・${x.startedAt ? taipeiTime(x.startedAt) + ' 開始作答' : ''}`).join('、')}
                {p.pendingCount > p.pendingPreview.length ? ` 等 ${p.pendingCount} 人` : ''}
              </span>
              <button type="button" className="pq-link-btn" onClick={() => open(row)}>點進去確認</button>
            </div>
          </div>
        )}
        {hasAbsent && p && (
          <div className="pq-list-alert pq-list-alert-absent">
            <div className="pq-list-alert-title">不在場 {p.absentCount} 人</div>
            <ul className="pq-absent-preview">
              {p.absentPreview.map((x) => (
                <li key={x.studentId}>
                  <span>{x.name}{x.note ? `・${x.note}` : ''}</span>
                  {onCancelAbsent && (
                    <button
                      type="button"
                      disabled={busyKey === `${sitting.id}:${x.studentId}`}
                      onClick={() => {
                        if (window.confirm(`確定取消「${x.name}」的不採計？分數與學生端成績會立即恢復。`)) {
                          void onCancelAbsent(row, x.studentId);
                        }
                      }}
                    >
                      取消不採計
                    </button>
                  )}
                </li>
              ))}
              {p.absentCount > p.absentPreview.length && (
                <li className="muted">還有 {p.absentCount - p.absentPreview.length} 人，點進單場頁查看</li>
              )}
            </ul>
          </div>
        )}
        {noAtt && !hasPending && (
          <div className="pq-list-alert pq-list-alert-neutral">
            <span>這場沒有點名紀錄</span>
            {canOpenNow && (
              <button
                type="button"
                disabled={busyKey === `signin:${sitting.id}`}
                onClick={() => (onOpenSignin ? onOpenSignin(row) : open(row, true))}
              >
                開放簽到
              </button>
            )}
          </div>
        )}
      </li>;
    })}</ul>
    </div>
    {promptRow?.sitting.presence && (
      <PresenceModal
        summary={promptRow.sitting.presence}
        now={now}
        busy={busyKey === `signin:${promptRow.sitting.id}`}
        error={signinError}
        onOpenSignin={() => {
          if (onOpenSignin) onOpenSignin(promptRow);
          else open(promptRow, true);
        }}
        onDismiss={() => {
          setModalDismissedLocal((old) => new Set([...old, promptRow.sitting.id]));
          if (onDismissSignin) void onDismissSignin(promptRow);
        }}
      />
    )}
  </section>;
}

function InlineQrButton({
  courseId,
  sittingId,
  zoomed,
  onToggle,
}: {
  courseId: string;
  sittingId: string;
  zoomed: boolean;
  onToggle: () => void;
}) {
  const { data } = useQrData(courseId, sittingId, zoomed ? 10 : 4);
  return (
    <button
      type="button"
      className={zoomed ? 'pq-qr-tile zoomed' : 'pq-qr-tile'}
      aria-expanded={zoomed}
      aria-label={zoomed ? '縮小 QR' : '放大 QR'}
      onClick={onToggle}
    >
      <img className="pq-live-qr-img" src={data} alt="進入小考 QR code" />
      <span className="pq-qr-tile-hint">{zoomed ? '點一下縮回' : '點一下放大'}</span>
    </button>
  );
}

export function QuizTeacherLinkPage({ api, courseId, sittingId, courseTitle, authorized, onOpenManage, onBackHome }: {
  api: API; courseId: string; sittingId: string; courseTitle?: string; authorized: boolean;
  onOpenManage: (examId: string, classId: string) => void; onBackHome: () => void;
}) {
  const [data, setData] = useState<QuizTeacherView>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(authorized);
  useEffect(() => {
    if (!authorized) { setChecking(false); return; }
    let alive = true;
    setChecking(true);
    setError('');
    api.call<QuizTeacherView>('quizTeacherGet', { courseId, sittingId })
      .then((view) => { if (alive) setData(view); })
      .catch((e) => { if (alive) setError((e as Error).message || '無法讀取小考場次'); })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [api, courseId, sittingId, authorized]);
  return <main className="pq-link-page">
    <section className="z-card pq-teacher" data-quiz-teacher="teacher-link" data-ui>
      <h1>這是學生小考連結</h1>
      {checking ? <p role="status">正在核對本場教師管理權限…</p>
        : !authorized || error || !data ? <>
          <p className="pq-error" role="alert">{error || '你沒有這門課的教師管理權限，或此課程尚未開放試務中心。'}</p>
          <div className="pq-teacher-actions">
            <button type="button" className="primary" onClick={onBackHome}>回到教師後台</button>
          </div>
        </> : <>
          <p>目前以教師帳號登入。這組網址是提供學生掃描或登入作答的小考入口。</p>
          <dl className="pq-meta-grid">
            <div><dt>課程</dt><dd>{courseTitle || courseId}</dd></div>
            <div><dt>班級</dt><dd>{data.quiz.classId}</dd></div>
            <div><dt>考卷／場次</dt><dd>{data.quiz.title}・{data.quiz.label}</dd></div>
            <div><dt>狀態</dt><dd>{quizStatusLabels[data.quiz.state]}</dd></div>
          </dl>
          <div className="pq-teacher-actions">
            <button type="button" className="primary" onClick={() => onOpenManage(data.quiz.examId, data.quiz.classId)}>返回本場管理</button>
            <button type="button" onClick={onBackHome}>回到教師後台</button>
          </div>
        </>}
    </section>
  </main>;
}

function LeaveReport({ events, name, round }: {
  events: { studentId: string; round: number; episode: number; kind: 'leave' | 'return'; at: number; seconds?: number; visit?: string }[];
  name: (id: string) => string; round?: number;
}) {
  const summary = summarizeQuizLeaves(events, round);
  const rows = Object.entries(summary).sort((a, b) => b[1].count - a[1].count || b[1].seconds - a[1].seconds);
  const total = rows.reduce((sum, [, row]) => sum + row.count, 0);
  const download = () => {
    const csv = quizLeaveCsv(rows.map(([id, row]) => ({ name: name(id), summary: row })), time);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    link.download = '切出畫面紀錄.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  };
  return <section className="z-card pq-leave-report" data-quiz-leaves>
    <h3>切出畫面紀錄（{rows.length} 人・{total} 次）</h3>
    {!rows.length ? <p>這一場沒有切出畫面的紀錄。</p> : <>
      <table className="z-table"><thead><tr><th>姓名</th><th>次數</th><th>總秒數</th><th>各次</th></tr></thead>
        <tbody>{rows.map(([id, row]) => <tr key={id}>
          <td>{name(id)}</td><td>{row.count}</td><td>{row.seconds}</td>
          <td>{row.episodes.map((episode) => time(episode.at) + '（' + (episode.seconds === undefined ? '未記到返回' : episode.seconds + ' 秒') + '）').join('、')}</td>
        </tr>)}</tbody></table>
      <button type="button" onClick={download}>下載 CSV</button>
    </>}
  </section>;
}

// Only a visible, active monitor can own these subscriptions. A terminal snapshot disposes both.
function useQuizMonitor(live: QuizLive, courseId: string, sittingId: string, enabled: boolean) {
  const [monitor, setMonitor] = useState<QuizMonitor>();
  const [events, setEvents] = useState<LiveLeaveEvent[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let stops: (() => void)[] = [];
    let disposed = false;
    let stoppedByServer = false;
    const stop = () => {
      stops.forEach((unsubscribe) => unsubscribe());
      stops = [];
    };
    const failure = (e: Error) => {
      if (!disposed) setError(e.message);
      stop();
    };
    const watch = () => {
      stop();
      if (disposed || document.hidden || stoppedByServer) return;
      try {
        stops.push(live.monitor(courseId, sittingId)((next) => {
          if (disposed || document.hidden) return;
          setMonitor(next);
          setError('');
          if (next.state !== 'open') {
            stoppedByServer = true;
            stop();
          }
        }, failure));
        if (!stoppedByServer) stops.push(live.events(courseId, sittingId)((rows) => {
          if (!disposed && !document.hidden && !stoppedByServer) setEvents(rows);
        }, failure));
        else stop();
      } catch (e) {
        failure(e as Error);
      }
    };
    watch();
    document.addEventListener('visibilitychange', watch);
    return () => {
      disposed = true;
      stop();
      document.removeEventListener('visibilitychange', watch);
    };
  }, [live, courseId, sittingId, enabled, retry]);
  return { monitor, events, error, reconnect: () => setRetry((n) => n + 1) };
}

type Group = 'pending' | 'active' | 'done';
function groupFor(student: QuizMonitor['students'][string]): Group {
  if (student.submittedRound !== undefined) return 'done';
  if (student.startedRound !== undefined) return 'active';
  return 'pending';
}

function useQrData(courseId: string, sittingId: string, scale: number) {
  const url = location.origin + location.pathname + quizHash(courseId, sittingId);
  const data = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createDataURL(scale, scale * 4);
  }, [url, scale]);
  return { url, data };
}

export function PlatformQuizTeacher({ api, live = quizLive, courseId, courseTitle, className = '', classNames, attendanceEnabled = false, autoOpenSignin = false, row, sittingId: propSittingId, backLabel, backOrigin, reload, back, report }: {
  api: API; live?: QuizLive; courseId: string; courseTitle?: string; className?: string; classNames?: Record<string, string>; attendanceEnabled?: boolean; autoOpenSignin?: boolean; row?: ListedQuiz; sittingId?: string; backLabel?: string; backOrigin?: TeacherQuizOrigin;
  reload: () => void; back: () => void; report: (examId?: string, classId?: string) => React.ReactNode;
}) {
  const sittingId = propSittingId || row!.sitting.id;
  const [data, setData] = useState<QuizTeacherView>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [presenceView, setPresenceView] = useState<QuizPresenceView>();
  const [presenceBusy, setPresenceBusy] = useState(false);
  const [presenceError, setPresenceError] = useState('');
  const [signinBusy, setSigninBusy] = useState(false);
  const signinLockRef = useRef(false);
  const [modalClosedLocal, setModalClosedLocal] = useState(false);
  const [presenceExpanded, setPresenceExpanded] = useState(false);
  const presenceBgRef = useRef<HTMLDivElement | null>(null);
  const [liveProjection, setLiveProjection] = useState<Projection>();
  const liveInFlight = useRef<Promise<void> | undefined>();
  const autoSigninTriggered = useRef(false);
  const [seconds, setSeconds] = useState(0);
  const [scheduleInput, setScheduleInput] = useState('');
  const [custom, setCustom] = useState(2);
  // 延長面板：null＝關閉；''＝全場；學號＝個別延長該生（#73）
  const [extendFor, setExtendFor] = useState<string | null>(null);
  const [masked, setMasked] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const sittingKey = `${courseId}\u0000${sittingId}`;
  const [qrZoomState, setQrZoomState] = useState<{ key: string; on: boolean }>({ key: sittingKey, on: false });
  const quizHeaderRef = useRef<HTMLDivElement | null>(null);
  const liveHeadRef = useRef<HTMLDivElement | null>(null);
  const savedScrollYRef = useRef<number | null>(null);
  const pendingScrollRef = useRef(false);
  const restoreScrollRef = useRef(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [monitorVisible, setMonitorVisible] = useState(true);
  const clockRef = useRef<ServerClockSnapshot | null>(null);
  const hiddenAtRef = useRef<{ mono: number; local: number } | null>(null);
  const lastServerRef = useRef<{ baseSeconds?: number; opensAt?: string }>({});
  const [clockSnap, setClockSnap] = useState<ServerClockSnapshot | null>(null);
  const [now, setNow] = useState(Date.now);
  const read = useCallback(async (preserveEdits = false) => {
    try {
      const view = await api.call<QuizTeacherView>('quizTeacherGet', { courseId, sittingId });
      const snap = captureServerClock(view.serverAt);
      clockRef.current = snap;
      setClockSnap(snap);
      setNow(readServerClock(snap));
      const prev = lastServerRef.current;
      const nextOpensAt = view.quiz.opensAt ? taipeiInputValue(view.quiz.opensAt) : '';
      setData(view);
      setSeconds((cur) => {
        if (preserveEdits && prev.baseSeconds !== undefined && cur !== prev.baseSeconds) return cur;
        return view.quiz.baseSeconds;
      });
      setScheduleInput((cur) => {
        const prevOpensAt = prev.opensAt || '';
        if (preserveEdits && cur !== prevOpensAt && cur !== '') return cur;
        return nextOpensAt || cur;
      });
      lastServerRef.current = { baseSeconds: view.quiz.baseSeconds, opensAt: nextOpensAt };
      setFailure('');
    } catch (e) {
      setFailure((e as Error).message);
    }
  }, [api, courseId, sittingId]);
  useEffect(() => {
    lastServerRef.current = {};
    void read(false);
  }, [read]);
  const loadPresence = useCallback(async () => {
    try {
      const res = await api.call<QuizPresenceView>('quizPresenceGet', { courseId, sittingId });
      setPresenceView(res);
      setPresenceError('');
      return res;
    } catch (e) {
      setPresenceError(errorText(e));
      return undefined;
    }
  }, [api, courseId, sittingId]);
  const stateForPresence = data?.quiz.state;
  useEffect(() => {
    if (stateForPresence !== 'released') return;
    void loadPresence();
  }, [stateForPresence, loadPresence]);
  const openSigninOneMinute = useCallback(async () => {
    if (signinLockRef.current || signinBusy) return;
    const targetClassId = data?.quiz.classId || row?.sitting.classIds[0] || '';
    if (!targetClassId) return;
    signinLockRef.current = true;
    setSigninBusy(true);
    setPresenceError('');
    try {
      const today = taipeiDate(readServerClock(clockRef.current));
      const latest = [...(presenceView?.attendanceSessions || [])]
        .filter((s) => s.status === 'closed' && s.date === today)
        .sort((a, b) => (b.closedAt || b.endsAt || 0) - (a.closedAt || a.endsAt || 0))[0];
      if (latest) {
        const { session } = await api.call<{ session: LiveData['session'] }>('attendanceReopen', {
          courseId, sessionId: latest.id, minutes: 1,
        });
        setLiveProjection({ session });
      } else {
        const { session, live: liveSnap } = await api.call<{ session: LiveData['session']; live: LiveData }>('attendanceStart', {
          courseId, classIds: [targetClassId], durationSec: 60,
        });
        setLiveProjection({ session, live: { ...liveSnap, receivedAt: performance.now() } });
      }
      setModalClosedLocal(true);
    } catch (e) {
      setPresenceError(errorText(e));
    } finally {
      signinLockRef.current = false;
      setSigninBusy(false);
    }
  }, [api, courseId, data?.quiz.classId, row?.sitting.classIds, presenceView?.attendanceSessions, signinBusy]);
  useEffect(() => {
    if (!autoOpenSignin || autoSigninTriggered.current || stateForPresence !== 'released' || !presenceView) return;
    autoSigninTriggered.current = true;
    void openSigninOneMinute();
  }, [autoOpenSignin, stateForPresence, presenceView, openSigninOneMinute]);
  const dismissPresence = useCallback(async () => {
    setModalClosedLocal(true);
    try {
      await api.call('quizPresenceDismiss', { courseId, sittingId });
      await loadPresence();
      reload();
    } catch (e) {
      setPresenceError(errorText(e));
    }
  }, [api, courseId, sittingId, loadPresence, reload]);
  const markPresence = useCallback(async (studentId: string, mark: QuizPresenceMark) => {
    if (presenceBusy) return;
    setPresenceBusy(true);
    setPresenceError('');
    try {
      // 省略 note：標不在場時後端自動填預設句，取消不採計時自動清除預設句並保留自寫備註。
      const res = await api.call<{ presence: QuizPresenceDetail; summary: QuizPresenceSummary }>('quizPresenceMark', { courseId, sittingId, studentIds: [studentId], mark });
      setPresenceView((old) => old ? { ...old, presence: res.presence, summary: res.summary } : old);
      await read(true);
      reload();
    } catch (e) {
      setPresenceError(errorText(e));
    } finally {
      setPresenceBusy(false);
    }
  }, [api, courseId, sittingId, presenceBusy, loadPresence, read, reload]);
  const savePresenceNote = useCallback(async (studentId: string, note: string) => {
    await api.call('quizPresenceMark', { courseId, sittingId, studentIds: [studentId], note });
    await loadPresence();
  }, [api, courseId, sittingId, loadPresence]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAtRef.current = { mono: performance.now(), local: Date.now() };
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (shouldResyncAfterHidden(hiddenAt)) void read(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [read]);
  const subscribed = monitorVisible && data?.quiz.state === 'open';
  const stream = useQuizMonitor(live, courseId, sittingId, subscribed);
  const monitor = data && subscribed && stream.monitor && stream.monitor.ctl >= data.monitor.ctl ? stream.monitor : data?.monitor;
  const state = monitor?.state || data?.quiz.state;
  const qrAllowed = state === 'announced' || state === 'open';
  const qrZoomed = qrAllowed && qrZoomState.key === sittingKey && qrZoomState.on;
  const zoomQr = useCallback(() => {
    savedScrollYRef.current = window.scrollY;
    pendingScrollRef.current = true;
    restoreScrollRef.current = false;
    setQrZoomState({ key: sittingKey, on: true });
  }, [sittingKey]);
  const unzoomQr = useCallback(() => {
    pendingScrollRef.current = false;
    restoreScrollRef.current = true;
    setQrZoomState({ key: sittingKey, on: false });
  }, [sittingKey]);
  useEffect(() => {
    if (qrZoomState.key !== sittingKey || !qrAllowed) {
      pendingScrollRef.current = false;
      restoreScrollRef.current = false;
      savedScrollYRef.current = null;
      if (qrZoomState.key !== sittingKey || qrZoomState.on) {
        setQrZoomState({ key: sittingKey, on: false });
      }
    }
  }, [sittingKey, qrAllowed, qrZoomState.key, qrZoomState.on]);
  useEffect(() => {
    if (qrZoomed && pendingScrollRef.current) {
      pendingScrollRef.current = false;
      const targetEl = state === 'open' ? liveHeadRef.current : quizHeaderRef.current;
      if (targetEl) {
        const banner = document.querySelector('.platform-update-banner');
        const bannerBottom = banner ? Math.max(0, banner.getBoundingClientRect().bottom) : 0;
        const targetTop = targetEl.getBoundingClientRect().top + window.scrollY - bannerBottom - 8;
        window.scrollTo({ top: Math.max(0, targetTop), behavior: 'auto' });
      }
      return;
    }
    if (!qrZoomed && restoreScrollRef.current) {
      restoreScrollRef.current = false;
      const saved = savedScrollYRef.current;
      savedScrollYRef.current = null;
      if (saved !== null) {
        window.scrollTo({ top: saved, behavior: 'auto' });
      }
    }
  }, [qrZoomed, state]);
  useEffect(() => {
    if (!qrZoomed) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') unzoomQr(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [qrZoomed, unzoomQr]);
  useVisibleInterval(() => setNow(readServerClock(clockRef.current)), 1000, state === 'open' || state === 'announced' || state === 'prepared');
  // 預定時間到了就重讀；後端會在讀取時開放。教師電腦時鐘偏快時，每 3 秒再試一次。
  const scheduledAt = state === 'announced' ? data?.quiz.opensAt || 0 : 0;
  const due = scheduledAt > 0 && now >= scheduledAt;
  useEffect(() => {
    if (!due) return;
    let alive = true;
    let timer = setTimeout(async function check() {
      await read(true);
      if (alive) timer = setTimeout(check, 3000);
    }, 500);
    return () => { alive = false; clearTimeout(timer); };
  }, [due, read]);
  const control = async (action: TeacherAction, values = {}) => {
    if (!data || !monitor || busy) return;
    setBusy(true);
    setFailure('');
    try {
      await api.call('quizControl', { courseId, sittingId, action, ctl: monitor.ctl, round: monitor.round, ...values });
      setSelected([]);
      setExtendFor(null);
      await read();
      reload();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const resolvedClass = className || row?.sitting.classIds[0] || data?.quiz.classId || '';
  const resolvedExamTitle = row?.exam.title || data?.quiz.title || '';
  const returnText = backLabel || (backOrigin === 'exams'
    ? (resolvedExamTitle ? `← ${resolvedExamTitle}` : '← 考卷與場次')
    : (resolvedClass ? `← ${resolvedClass}的小考` : '← 返回'));
  const activePresence = presenceView?.presence || undefined;
  const activeSummary = presenceView?.summary || undefined;
  const showPresenceModal = Boolean(
    data && monitor && state === 'released' &&
    !liveProjection &&
    attendanceEnabled &&
    activePresence &&
    activeSummary &&
    !activePresence.legacy &&
    !activePresence.dismissed &&
    !activeSummary.postExamSignin &&
    !modalClosedLocal &&
    (activePresence.status === 'no_attendance' || activeSummary.pendingCount > 0) &&
    withinSigninWindow(activePresence.closedAt, now),
  );
  useEffect(() => {
    const el = presenceBgRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (el) el.inert = showPresenceModal;
  }, [showPresenceModal]);
  if (!data || !monitor || !state) return <section className="z-card pq-teacher" data-ui>
    <button type="button" onClick={back}>{returnText}</button>
    {failure ? <><p role="alert">{failure}</p><button type="button" onClick={() => void read()}>重新整理</button></> : <p>正在讀取場次…</p>}
  </section>;
  const examTitle = row?.exam.title || data.quiz.title;
  const sittingLabel = row?.sitting.label || data.quiz.label;
  const examId = row?.exam.id || data.quiz.examId;
  const students = Object.entries(monitor.students || {});
  const effectiveMasked = masked || qrZoomed;
  const displayName = (id: string) => {
    const name = monitor.students[id]?.name || '名冊外';
    return effectiveMasked ? maskStudentName(name).replaceAll('○', 'O') : name;
  };
  const scoreById = new Map(data.scores?.map((row) => [row.studentId, row]) || []);
  const pending = students.filter(([, person]) => groupFor(person) === 'pending');
  const customOk = Number.isInteger(custom) && custom >= 1 && custom <= 60;
  const extend = (add: number) => {
    if (busy || extendFor === null) return;
    void control(extendFor ? 'extendStudent' : 'extend', { seconds: add * 60, ...(extendFor ? { studentId: extendFor } : {}) });
  };
  const leaveSummary: Record<string, QuizLeaveSummary> = state === 'open' ? summarizeQuizLeaves(stream.events, monitor.round) : {};
  const remainingSeconds = Math.max(0, Math.ceil((monitor.deadline - now) / 1000));
  const pre = state === 'prepared' || state === 'announced';
  const durationMinutes = Math.floor(seconds / 60);
  const durationRemainder = seconds % 60;
  const durationValid = Number.isInteger(seconds) && seconds >= 1 && seconds <= 14400;
  const unsavedDuration = seconds !== data.quiz.baseSeconds;
  const scheduleTyped = parseCourseTime(scheduleInput);
  const scheduleValid = Number.isFinite(scheduleTyped) && scheduleTyped > now;
  const endText = (from: number) => formatOpensAt(from + data.quiz.baseSeconds * 1000);
  const studentUrl = location.origin + location.pathname + quizHash(courseId, sittingId);
  const previewStudentView: QuizStudentView = {
    sittingId,
    title: examTitle,
    label: sittingLabel,
    state,
    round: monitor.round,
    serverAt: now,
    deadline: now + data.quiz.baseSeconds * 1000,
    count: data.quiz.itemCount,
    canStart: false,
    ...(scheduledAt ? { opensAt: scheduledAt } : state === 'prepared' && scheduleValid ? { opensAt: scheduleTyped } : {}),
  };
  const clockWarning = clockWarningText(clockSnap);
  if (liveProjection) {
    return (
      <div className="pq-teacher" data-ui data-quiz-teacher="signin-live">
        <LiveView
          api={api}
          course={{ id: courseId, title: courseTitle || courseId, classNames }}
          notify={(msg) => setPresenceError(msg)}
          initial={liveProjection}
          inFlight={liveInFlight}
          backLabel="← 回到本場小考"
          onEnded={() => {
            setLiveProjection(undefined);
            void loadPresence();
            void read(true);
            reload();
          }}
          onBack={() => {
            setLiveProjection(undefined);
            void loadPresence();
            void read(true);
            reload();
          }}
        />
      </div>
    );
  }
  return <div className="pq-teacher" data-ui data-quiz-teacher={pre ? 'prepare' : state === 'released' ? 'results' : 'monitor'}>
    <div ref={presenceBgRef} className={showPresenceModal ? 'pq-presence-bg-hidden' : undefined} aria-hidden={showPresenceModal || undefined}>
    <div ref={quizHeaderRef} className="pq-teacher-actions">
      <button type="button" onClick={back}>{returnText}</button>
      {state !== 'open' && <h3>{examTitle}・{sittingLabel}</h3>}
    </div>
    {clockWarning && <p className="z-warn pq-clock-warn" role="status">{clockWarning}</p>}
    {(failure || stream.error) && <p className="pq-error" role="alert">{failure || stream.error}</p>}
    {pre && <div className={state === 'announced' && qrZoomed ? 'pq-pre-body qr-zoomed' : 'pq-pre-body'}>
      <section className="z-card">
        <div className={state === 'announced' && !qrZoomed ? 'pq-pre-top has-qr' : 'pq-pre-top'}>
          <dl className="pq-meta-grid">
            <div><dt>班級</dt><dd>{resolvedClass}</dd></div>
            <div><dt>考卷</dt><dd>{examTitle}</dd></div>
            <div><dt>場次</dt><dd>{sittingLabel}</dd></div>
            <div><dt>狀態</dt><dd>{quizStatusLabels[state]}（{data.quiz.itemCount} 題・應考 {students.length} 人）</dd></div>
            <div><dt>限時</dt><dd>{formatQuizDurationText(data.quiz.baseSeconds)}</dd></div>
            {state === 'announced' && <div><dt>現在</dt><dd className="pq-clock-now-inline" aria-live="off">{time(now)}</dd></div>}
            {scheduledAt > 0 && <div><dt>自動開放</dt><dd>{formatOpensAt(scheduledAt)}（{due ? '正在開放…' : '還有 ' + formatCountdown((scheduledAt - now) / 1000)}）</dd></div>}
            {scheduledAt > 0 && <div><dt>截止</dt><dd>{endText(scheduledAt)}</dd></div>}
          </dl>
          {state === 'announced' && !qrZoomed && (
            <div className="pq-live-qr">
              <InlineQrButton courseId={courseId} sittingId={sittingId} zoomed={false} onToggle={zoomQr} />
            </div>
          )}
        </div>
        <div className="pq-teacher-actions">
          <label>作答限時：分 <input type="number" min="0" max="240" aria-label="作答限時（分）" value={durationMinutes}
            onChange={(event) => {
              const mins = Math.max(0, Math.min(240, Math.floor(Number(event.target.value) || 0)));
              setSeconds(mins * 60 + durationRemainder);
            }} /></label>
          <label>秒 <input type="number" min="0" max="59" aria-label="作答限時（秒）" value={durationRemainder}
            onChange={(event) => {
              const secs = Math.max(0, Math.min(59, Math.floor(Number(event.target.value) || 0)));
              setSeconds(durationMinutes * 60 + secs);
            }} /></label>
          <button type="button" disabled={busy || !durationValid || !unsavedDuration} onClick={() => void control('duration', { seconds })}>儲存限時</button>
          {unsavedDuration && <span className="pq-unsaved" role="status">
            {durationValid ? `尚未儲存（將改為 ${formatQuizDurationText(seconds)}）` : '限時需為 1 秒至 240 分'}
          </span>}
        </div>
        <div className="pq-teacher-actions pq-primary-row">
          {state === 'prepared'
            ? <>
                <button type="button" className="primary" disabled={busy || unsavedDuration || !durationValid} onClick={() => void control('announce')}>公告給學生</button>
                <span className="muted">作答時長：{formatQuizDurationText(data.quiz.baseSeconds)}</span>
              </>
            : <>
                <button type="button" className={scheduledAt ? '' : 'primary'} disabled={busy || unsavedDuration || !durationValid} onClick={() => {
                  if (scheduledAt && !due && !window.confirm('現在就開放作答？限時從現在算起，原本排定的時間會取消。')) return;
                  void control('open');
                }}>{scheduledAt ? '提早開放' : '開放作答'}</button>
                <button type="button" disabled={busy} onClick={() => {
                  if (window.confirm('確定撤回本場公告？學生將無法進入候考，但考卷與場次設定會保留。')) void control('withdraw');
                }}>撤回公告</button>
                <span className="muted">作答時長：{formatQuizDurationText(data.quiz.baseSeconds)}（{scheduledAt ? '時間一到自動開放，不必開著這個網頁' : '開放作答後顯示實際截止'}）</span>
              </>}
        </div>
        {(state === 'prepared' || scheduledAt > 0) && <div className="pq-schedule" role="group" aria-label="時間一到自動開放">
          <h4>{scheduledAt ? '更改開放時間' : '時間一到自動開放'}</h4>
          <div className="pq-teacher-actions">
            <label>開放時間（台灣時間） <input type="datetime-local" value={scheduleInput} min={taipeiInputValue(now)}
              onChange={(event) => setScheduleInput(event.target.value)} /></label>
            {scheduledAt
              ? <button type="button" disabled={busy || unsavedDuration || !scheduleValid || scheduleTyped === scheduledAt}
                  onClick={() => void control('schedule', { opensAt: scheduleTyped })}>儲存新時間</button>
              : <button type="button" disabled={busy || unsavedDuration || !durationValid || !scheduleValid}
                  onClick={() => void control('announce', { opensAt: scheduleTyped })}>公告並排定開放</button>}
            {scheduleInput && !scheduleValid && !due && <span className="pq-unsaved" role="status">開放時間必須晚於現在</span>}
            {scheduleValid && scheduleTyped !== scheduledAt && <span className="muted">截止：{endText(scheduleTyped)}</span>}
          </div>
          {!scheduledAt && <p className="muted">按下後學生會看到開放時間和倒數，看不到題目。開放前，這一班不能再公告其他小考。</p>}
        </div>}
        <div className="pq-student-entry">
          <h4>學生入口</h4>
          <div className="pq-teacher-actions">
            <button type="button" aria-expanded={previewOpen} onClick={() => setPreviewOpen((open) => !open)}>
              {previewOpen ? '關閉學生畫面預覽' : '預覽學生等待畫面'}
            </button>
            {state === 'announced' && <>
              <button type="button" onClick={() => {
                void copyText(studentUrl).then(() => {
                  setCopiedLink(true);
                  setTimeout(() => setCopiedLink(false), 2500);
                });
              }}>{copiedLink ? '已複製學生連結' : '複製學生連結'}</button>
              {qrZoomed && <span className="pq-live-mask-note">遮名（QR 放大時自動）</span>}
            </>}
          </div>
          {previewOpen && <div className="pq-preview-frame" role="region" aria-label="教師唯讀學生畫面預覽">
            <p className="muted">教師唯讀預覽（不寫入學生紀錄；{state === 'prepared' ? '公告後學生會看到此等待畫面' : '學生目前看到此等待畫面'}）</p>
            <QuizStudentCard screen="waiting" view={previewStudentView}
              opensIn={previewStudentView.opensAt ? Math.ceil((previewStudentView.opensAt - now) / 1000) : 0} secondary={() => {}} />
          </div>}
        </div>
        <details><summary>應考名冊（{students.length} 人）</summary><p>{students.map(([id]) => displayName(id)).join('、')}</p></details>
      </section>
      {state === 'announced' && qrZoomed && (
        <aside className="pq-qr-pane" aria-label="掃描進入小考">
          <InlineQrButton courseId={courseId} sittingId={sittingId} zoomed onToggle={unzoomQr} />
        </aside>
      )}
    </div>}
    {state === 'open' && (() => {
      const byGroup = (group: Group) => students.filter(([, person]) => groupFor(person) === group);
      const pendingRows = byGroup('pending');
      const activeRows = byGroup('active');
      const doneRows = byGroup('done');
      const away = (id: string) => leaveSummary[id]?.awaySince !== undefined && groupFor(monitor.students[id]) === 'active';
      const awayRows = activeRows.filter(([id]) => away(id));
      const repeatRows = students.filter(([id]) => (leaveSummary[id]?.count || 0) >= 2 && !away(id))
        .sort((a, b) => leaveSummary[b[0]].count - leaveSummary[a[0]].count);
      const leaveTotal = Object.values(leaveSummary).reduce((sum, row) => sum + row.count, 0);
      const total = students.length || 1;
      const sortedActive = [...awayRows, ...activeRows.filter(([id]) => !away(id))];
      const remaining = quizDuration(remainingSeconds);
      const attention = pendingRows.length + awayRows.length + repeatRows.length;
      return <section className="pq-live" data-quiz-live>
        <div ref={liveHeadRef} className="pq-live-head">
          <h3>{examTitle}・{sittingLabel}</h3>
          <span className="pq-live-pill">{resolvedClass}</span>
          <span className="pq-live-pill">{monitor.round ? '補考第 ' + monitor.round + ' 輪' : '開放中'}</span>
          <span className="pq-live-spacer" />
          <label className="pq-live-mask">
            <input
              type="checkbox"
              checked={effectiveMasked}
              disabled={qrZoomed}
              onChange={(event) => setMasked(event.target.checked)}
            />{' '}
            遮名{qrZoomed ? '（QR 放大時自動）' : ''}
          </label>
          <button type="button" aria-expanded={extendFor === ''} onClick={() => setExtendFor(extendFor === '' ? null : '')}>延長…</button>
          <button type="button" className="pq-live-end" disabled={busy}
            onClick={() => { if (window.confirm('結束這一輪並批改最後存檔的答案？')) void control('end'); }}>結束測驗</button>
          <button type="button" className="pq-live-quiet" onClick={() => setMonitorVisible((visible) => !visible)}>{monitorVisible ? '關閉監看' : '開啟監看'}</button>
          <button type="button" className="pq-live-quiet" onClick={() => { void read(); stream.reconnect(); }}>重新整理</button>
        </div>
        {extendFor !== null && <div className="pq-live-extend" role="group" aria-label="延長時間">
          <strong>{extendFor ? '個別延長：' + displayName(extendFor) : '延長全場'}</strong>
          <button type="button" disabled={busy} onClick={() => extend(1)}>＋1 分</button>
          <button type="button" disabled={busy} onClick={() => extend(3)}>＋3 分</button>
          <label>自訂 <input type="number" min="1" max="60" value={custom} onChange={(event) => setCustom(Number(event.target.value))} /> 分</label>
          <button type="button" disabled={busy || !customOk} onClick={() => extend(custom)}>套用</button>
          <button type="button" className="pq-live-quiet" onClick={() => setExtendFor(null)}>取消</button>
        </div>}
        <div className={qrZoomed ? 'pq-live-body qr-zoomed' : 'pq-live-body'}>
          <div className="pq-live-left">
            <div className="pq-live-progress">
              <div className="pq-live-clock">
                <span>剩餘・{time(monitor.deadline)} 截止</span>
                <strong aria-label="全班剩餘時間">{remaining}</strong>
                <span className="pq-clock-now" aria-live="off">現在 {time(now)}</span>
                {monitor.finalDeadline > monitor.deadline && <span>個別延長最晚 {time(monitor.finalDeadline)}</span>}
              </div>
              <div className="pq-live-bar-wrap">
                <div className="pq-live-bar" role="img" aria-label={'已交卷 ' + doneRows.length + '、作答中 ' + activeRows.length + '、未進入 ' + pendingRows.length + '，共 ' + students.length + ' 人'}>
                  <span data-status="done" style={{ width: doneRows.length / total * 100 + '%' }} />
                  <span data-status="active" style={{ width: activeRows.length / total * 100 + '%' }} />
                  <span data-status="pending" style={{ width: pendingRows.length / total * 100 + '%' }} />
                </div>
                <div className="pq-live-counts">
                  <span data-status="done"><strong>{doneRows.length}</strong> 已交卷</span>
                  <span data-status="active"><strong>{activeRows.length}</strong> 作答中</span>
                  <span data-status="pending"><strong>{pendingRows.length}</strong> 未進入</span>
                  <span className="pq-live-total">共 {students.length} 人</span>
                </div>
              </div>
              {!qrZoomed && (
                <div className="pq-live-qr">
                  <InlineQrButton courseId={courseId} sittingId={sittingId} zoomed={false} onToggle={zoomQr} />
                </div>
              )}
            </div>
            {monitor.prep === 'pending' && <p role="status">正在建立考前練習快照。</p>}
            {monitor.prep === 'incomplete' && <p role="status">考前練習快照未完整。</p>}
            {monitorVisible ? <div className="pq-live-main">
              <section className="pq-live-attention" aria-label="需要注意">
                <h4>需要注意</h4>
                {!attention && <p>目前沒有需要處理的人。</p>}
                {!!pendingRows.length && <div>
                  <span className="pq-live-label">還沒進入（{pendingRows.length}）</span>
                  <ul className="pq-live-chips">{pendingRows.map(([id]) => <li key={id} className="pq-chip-pending">{displayName(id)}</li>)}</ul>
                </div>}
                {!!awayRows.length && <div>
                  <span className="pq-live-label">現在離開畫面（{awayRows.length}）</span>
                  <ul className="pq-live-away">{awayRows.map(([id]) => <li key={id}>
                    <span>{displayName(id)}</span>
                    <span>已離開 {quizDuration(Math.max(0, Math.floor((now - (leaveSummary[id].awaySince || now)) / 1000)))}</span>
                  </li>)}</ul>
                </div>}
                {!!repeatRows.length && <div>
                  <span className="pq-live-label">離開 2 次以上（{repeatRows.length}）</span>
                  <ul className="pq-live-repeat">{repeatRows.map(([id]) => <li key={id}>
                    <span>{displayName(id)}</span><span>{leaveSummary[id].count} 次・{leaveSummary[id].seconds} 秒</span>
                  </li>)}</ul>
                </div>}
                <p className="pq-live-foot">全部切出紀錄：{Object.keys(leaveSummary).length} 人・{leaveTotal} 次（結束後在成績頁保留）</p>
              </section>
              <section className="pq-live-active" aria-label="作答中">
                <div className="pq-live-active-head"><h4>作答中 {activeRows.length}</h4><span>點名字可個別延長</span></div>
                {!activeRows.length && <p>目前沒有作答中的學生。</p>}
                <ul className="pq-live-chips">{sortedActive.map(([id, person]) => <li key={id}>
                  <button type="button" className={away(id) ? 'pq-chip-away' : 'pq-chip-active'} disabled={busy}
                    aria-label={'個別延長 ' + displayName(id) + (away(id) ? '（離開中）' : '')}
                    onClick={() => setExtendFor(id)}>
                    {displayName(id)}
                    {away(id) ? <em> 離開中</em> : leaveSummary[id] ? <em> 離{leaveSummary[id].count}</em> : null}
                    {(person.startedRound ?? 0) > 0 && <small> 補考</small>}
                    {!!person.extendedSeconds && <small> ＋{person.extendedSeconds / 60} 分</small>}
                  </button>
                </li>)}</ul>
                <div className="pq-live-done">
                  <strong>已交卷 {doneRows.length}</strong>
                  <span>名單收合，交卷者不需處理</span>
                  <button type="button" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>{showDone ? '收合名單' : '展開名單'}</button>
                </div>
                {showDone && <p className="pq-live-done-list">{doneRows.map(([id]) => displayName(id)).join('、') || '—'}</p>}
              </section>
            </div> : <p>監看已關閉，不會接收即時更新。</p>}
          </div>
          {qrZoomed && (
            <aside className="pq-qr-pane" aria-label="掃描進入小考">
              <InlineQrButton courseId={courseId} sittingId={sittingId} zoomed onToggle={unzoomQr} />
            </aside>
          )}
        </div>
      </section>;
    })()}
    {state === 'closing' && <section className="z-card">
      <h3>正在批改</h3><p>成績會在結算後公布。</p><button type="button" onClick={() => void read()}>重新檢查</button>
    </section>}
    {state === 'released' && <>
      {activePresence && activeSummary && (
        <PresencePanel
          detail={activePresence}
          summary={activeSummary}
          attendanceSessions={presenceView?.attendanceSessions || []}
          scores={scoreById}
          displayName={displayName}
          now={now}
          busy={presenceBusy || signinBusy}
          error={presenceError}
          canOpenSignin={attendanceEnabled}
          expanded={presenceExpanded}
          onToggleExpanded={setPresenceExpanded}
          onOpenSignin={() => void openSigninOneMinute()}
          onMark={(id, mark) => void markPresence(id, mark)}
          onSaveNote={savePresenceNote}
        />
      )}
      {!activePresence && presenceError && <p className="pq-error" role="alert">{presenceError}</p>}
      {report(examId, data.quiz.classId)}
      <section className="z-card">
        <h3>班級成績</h3>
        <ul>{students.map(([id]) => {
          const score = scoreById.get(id);
          return <li key={id}>{displayName(id)}・{score ? (score.presenceAbsent ? `原始 ${showScore(score.score)} 分・未到場不採計` : showScore(score.score) + ' 分') : '缺考'}
            {score?.blankStart && '・全卷空白'}{score?.makeup ? '・補考' : ''}
            {score?.extendedSeconds ? '・個別延長 ' + score.extendedSeconds / 60 + ' 分鐘' : ''}
          </li>;
        })}</ul>
        {!!pending.length && <fieldset>
          <legend>補考名單</legend>
          {pending.map(([id]) => <label className="z-check" key={id}><input type="checkbox" checked={selected.includes(id)}
            onChange={(event) => setSelected((old) => event.target.checked ? [...old, id] : old.filter((value) => value !== id))} /> {displayName(id)}</label>)}
          <button type="button" disabled={!selected.length || busy} onClick={() => void control('makeup', { studentIds: selected })}>開放補考</button>
        </fieldset>}
      </section>
      <LeaveReport events={data.events || []} name={displayName} />
    </>}
    </div>
    {state === 'released' && showPresenceModal && activeSummary && (
      <PresenceModal
        summary={activeSummary}
        attendanceSessions={presenceView?.attendanceSessions || []}
        now={now}
        busy={signinBusy}
        error={presenceError}
        maskName={effectiveMasked ? (name) => maskStudentName(name).replaceAll('○', 'O') : undefined}
        onOpenSignin={() => void openSigninOneMinute()}
        onDismiss={() => void dismissPresence()}
      />
    )}
  </div>;
}
