import type { AssignmentConfig } from '../shared/model';
import { ASSIGNMENT_LIMITS, validateAssignmentConfig } from '../shared/assignment';

/** 教師設定作業：時間為台北時間；說明沿用下方「學習說明」。 */
export function AssignmentEditor({ config, onChange }: { config: AssignmentConfig; onChange: (c: AssignmentConfig) => void }) {
  let problem = '';
  try { validateAssignmentConfig(config); } catch (e) { problem = (e as Error).message; }
  const set = (patch: Partial<AssignmentConfig>) => onChange({ ...config, ...patch });
  return (
    <fieldset className="reflection-editor assignment-editor">
      <legend>作業上傳設定（照片 JPG／PNG 或 PDF）</legend>
      <div className="formgrid">
        <label>開放時間（留白＝單元開放即可交）<input type="datetime-local" value={config.opensAt} onChange={(e) => set({ opensAt: e.target.value })} /></label>
        <label>截止時間<input type="datetime-local" value={config.dueAt} onChange={(e) => set({ dueAt: e.target.value })} /></label>
        <label>最後收件時間（留白＝截止即關閉；之間送出標遲交）<input type="datetime-local" value={config.closesAt} onChange={(e) => set({ closesAt: e.target.value })} /></label>
        <label>最多檔數<select value={config.maxFiles} onChange={(e) => set({ maxFiles: Number(e.target.value) })}>{Array.from({ length: ASSIGNMENT_LIMITS.maxFiles }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      </div>
      <small>照片每張 5MB、PDF 每個 10MB、一次合計 20MB；學生可在收件期間重交，只保留最新一版。</small>
      {problem && <p className="error" role="alert">{problem}</p>}
    </fieldset>
  );
}
