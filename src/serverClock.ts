export interface ServerClockSnapshot {
  /** 收到回應時的伺服器時間（ms）。 */
  serverAt: number;
  /** 收到回應當下的單調時鐘讀數（performance.now()，ms）。 */
  monoAt: number;
  /** 收到回應當下的本機時間（Date.now()，ms），僅用來計算誤差提示。 */
  localAt: number;
}

export const CLOCK_WARN_THRESHOLD_MS = 30_000;
export const CLOCK_RESYNC_HIDDEN_MS = 60_000;

export function captureServerClock(
  serverAt: number | undefined,
  monoNow: () => number = () => performance.now(),
  localNow: () => number = () => Date.now(),
): ServerClockSnapshot | null {
  if (typeof serverAt !== 'number' || !Number.isFinite(serverAt)) return null;
  return { serverAt, monoAt: monoNow(), localAt: localNow() };
}

/** 以單調時鐘推算目前伺服器時間，避免考試中途電腦自動對時造成倒數跳動。 */
export function readServerClock(
  snapshot: ServerClockSnapshot | null,
  monoNow: () => number = () => performance.now(),
  localNow: () => number = () => Date.now(),
): number {
  if (!snapshot) return localNow();
  return snapshot.serverAt + Math.max(0, monoNow() - snapshot.monoAt);
}

/** 回傳「本機 − 伺服器」差值（ms）；無 serverAt 時回傳 null。 */
export function clockSkewMs(snapshot: ServerClockSnapshot | null): number | null {
  if (!snapshot) return null;
  return snapshot.localAt - snapshot.serverAt;
}

/** 本機與伺服器相差 ≥30 秒時回傳提示文字，否則回傳空字串。 */
export function clockWarningText(
  snapshot: ServerClockSnapshot | null,
  thresholdMs = CLOCK_WARN_THRESHOLD_MS,
): string {
  const skew = clockSkewMs(snapshot);
  if (skew === null || Math.abs(skew) < thresholdMs) return '';
  const totalSec = Math.round(Math.abs(skew) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const dir = skew > 0 ? '快' : '慢';
  return `這台電腦的時間${dir}約 ${mins} 分 ${secs} 秒，平台已自動校正，以畫面倒數為準。`;
}

/** 頁面隱藏／睡眠超過門檻時應重讀一次以重新校正（兼顧睡眠期間 performance.now() 可能停住）。 */
export function shouldResyncAfterHidden(
  hiddenAt: { mono: number; local: number } | null,
  monoNow: () => number = () => performance.now(),
  localNow: () => number = () => Date.now(),
  thresholdMs = CLOCK_RESYNC_HIDDEN_MS,
): boolean {
  if (!hiddenAt) return false;
  const monoElapsed = Math.max(0, monoNow() - hiddenAt.mono);
  const localElapsed = Math.max(0, localNow() - hiddenAt.local);
  return Math.max(monoElapsed, localElapsed) >= thresholdMs;
}
