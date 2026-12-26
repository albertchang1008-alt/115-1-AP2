import { useState } from 'react';
import type { API } from './service';
import type { Course } from '../shared/model';
import { isTestClass } from '../shared/answerIntegrity';

/** 平台設定：完成度重算、作答時間補算、教材紀錄補登，三件事各自執行。 */
export function StatsMaintenance({ api, course }: { api: API; course: Course }) {
  const classes = course.classIds,
    [cl, setCl] = useState(classes[0] || '');
  return (
    <section className="panel stats-maintenance">
      <h2>統計補算與補登</h2>
      <p className="muted">平常不需要使用。以下三項互不影響，都不會更動最高分與達標紀錄。</p>
      <label className="field">
        班級
        <select aria-label="補算班級" value={cl} onChange={(e) => setCl(e.target.value)}>
          {classes.map((id) => (
            <option key={id} value={id}>
              {course.classNames?.[id] || id}
            </option>
          ))}
        </select>
      </label>
      {cl && <CompletionRebuild key={'completion:' + cl} api={api} courseId={course.id} classId={cl} />}
      {cl && <TimingRebuild key={'timing:' + cl} api={api} courseId={course.id} classId={cl} />}
      <HistoryBackfill api={api} courseId={course.id} />
    </section>
  );
}
function CompletionRebuild({ api, courseId, classId }: { api: API; courseId: string; classId: string }) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  const run = async () => {
    setBusy(true);
    setMessage('');
    try {
      const r = await api.call<{ incomplete: boolean }>('getCompletionBoard', { courseId, classId, rebuild: true });
      setMessage(r.incomplete ? '重算沒有完成，請稍後再試。' : '完成度已重算。');
    } catch (e) {
      setMessage('失敗：' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section>
      <h3>重算完成度</h3>
      <p className="muted">從每位學生的進度重新計算這一班的完成度。看板數字看起來不對時使用。</p>
      <button type="button" disabled={busy || api.preview} onClick={() => void run()}>
        重算完成度
      </button>
      {busy && <p role="status">重算中…</p>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
interface TimingPlan { planHash: string; timingDocuments: number; tasks: number; readEstimate: { rosterPerBatch: number; timingProgress: number; maxSourceDocuments: number } }
function TimingRebuild({ api, courseId, classId }: { api: API; courseId: string; classId: string }) {
  const [plan, setPlan] = useState<TimingPlan | null>(null),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(''),
    [error, setError] = useState('');
  const work = async (run: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await run();
    } catch (e) {
      setError((e as Error).message + '；可重新預覽，已完成的部分重跑不會重複累加。');
    } finally {
      setBusy(false);
    }
  };
  const preview = () =>
    work(async () => {
      setStatus('');
      setPlan(await api.call<TimingPlan>('rebuildStats', { courseId, classId, only: 'timing' }));
    });
  const apply = () =>
    work(async () => {
      let cursor: number | null = 0;
      while (cursor !== null && plan!.tasks > 0) {
        const r: { nextCursor: number | null } = await api.call('rebuildStats', {
          courseId, classId, only: 'timing', dryRun: false, confirm: true, planHash: plan!.planHash, cursor, limit: 3,
        });
        cursor = r.nextCursor;
        if (cursor !== null) setStatus(`已完成 ${cursor}／${plan!.tasks} 位學生`);
      }
      setStatus('補算完成');
      setPlan(null);
    });
  return (
    <section>
      <h3>補算作答時間</h3>
      <p className="muted">完成度看板出現「歷史時間尚待補算」時使用，會重讀這一班整學期的作答紀錄。</p>
      {isTestClass(classId) ? (
        <p className="muted">test 班不納入作答提醒，不需要補算。</p>
      ) : (
        <button type="button" disabled={busy || api.preview} onClick={() => void preview()}>
          預覽補算
        </button>
      )}
      {plan && (
        <div className="notice">
          <p>
            將更新 {plan.timingDocuments} 位學生的時間統計。讀取量至少 {plan.readEstimate.rosterPerBatch + plan.readEstimate.timingProgress} 筆，
            另依作答次數增加。
          </p>
          <div className="toolbar">
            <button type="button" disabled={busy} onClick={() => setPlan(null)}>
              取消
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void apply()}>
              確認補算
            </button>
          </div>
        </div>
      )}
      {busy && <p role="status">處理中…</p>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
interface BackfillResult { dryRun: boolean; versions: string[]; diagnostics: number; students: number; skipped: number; reads: number; writes: number; estimatedSessions: number; estimatedCompletions: number }
/** 一次性補登 17 份新教材 11/04 起的開啟紀錄：先試算，看過數字才能正式執行。 */
function HistoryBackfill({ api, courseId }: { api: API; courseId: string }) {
  const [result, setResult] = useState<BackfillResult | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const run = async (dryRun: boolean) => {
    setBusy(true);
    setError('');
    try {
      setResult(await api.call<BackfillResult>('backfillActivityHistory', { courseId, dryRun }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="history-backfill">
      <summary>一次性補登：新互動資訊圖表 11/04 起的開啟紀錄</summary>
      <p className="muted">只處理 17 份新版（-ag1）教材。當時沒有分次編號，相鄰紀錄間隔超過 30 分鐘視為另一次，看板會標「推估」；首次完成時間是確定值。已補登過的會略過。</p>
      <p>
        <button type="button" disabled={busy} onClick={() => run(true)}>試算（不寫入）</button>{' '}
        <button type="button" disabled={busy || !result?.dryRun || !result.writes} onClick={() => run(false)}>正式補登</button>
      </p>
      {busy && <p className="muted">處理中，可能需要幾分鐘…</p>}
      {error && <p className="muted">失敗：{error}</p>}
      {result && (
        <p>
          {result.dryRun ? '試算' : '已補登'}：教材 {result.versions.length} 份、紀錄 {result.diagnostics} 份（略過 {result.skipped}）、學生 {result.students} 人；推估開啟 {result.estimatedSessions} 次、走完 {result.estimatedCompletions} 次；讀取約 {result.reads} 次、寫入 {result.writes} 次。
        </p>
      )}
    </details>
  );
}
