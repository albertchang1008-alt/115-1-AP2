/**
 * 帳號單一視窗（1.18.0，`features.singleWindow`）：一個學生帳號同時只有一個有效視窗。
 * 新開的視窗呼叫 claimWindow 取得伺服器時間 since；較舊的視窗之後的寫入會被拒絕。
 */
export interface WindowClaim { id: string; since: number }

const WINDOW_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function readWindowClaim(raw: unknown): WindowClaim | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const { id, since } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !WINDOW_ID.test(id)) return undefined;
  if (typeof since !== 'number' || !Number.isSafeInteger(since) || since <= 0) return undefined;
  return { id, since };
}

/** 已記錄的視窗比這次寫入的視窗新，表示這次寫入來自被取代的舊視窗。沒帶視窗（功能關閉或舊版前端）一律放行。 */
export function windowIsStale(stored: WindowClaim | undefined, incoming: WindowClaim | undefined) {
  return !!stored && !!incoming && stored.id !== incoming.id && incoming.since < stored.since;
}

/** 被取代時回報的情境，用來把「多視窗」次數記在對應的地方。 */
export type DisplacedContext =
  | { kind: 'quiz'; sittingId: string }
  | { kind: 'material'; key: string }
  | { kind: 'other' };

export function newWindowId(random: () => number = Math.random) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 20 }, () => chars[Math.floor(random() * chars.length)]).join('');
}
