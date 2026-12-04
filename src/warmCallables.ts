import type { API } from './service';

export const CLASSROOM_WARM_CALLABLES = [
  'attendanceSessions',
  'attendanceStart',
  'attendanceLive',
  'attendanceCheckIn',
  'zuvioListExams',
  'quizTeacherGet',
  'quizControl',
  'quizGet',
  'quizStart',
  'quizSave',
] as const;

export const CLASS_WARM_INTERVAL_MS = 5 * 60_000;
export const TEACHER_WARM_INTERVAL_MS = 8 * 60_000;

type WarmState = {
  callables: Map<string, number>;
  pages: Map<string, number>;
};

const states = new WeakMap<Pick<API, 'call'>, WarmState>();

function stateFor(api: Pick<API, 'call'>): WarmState {
  let state = states.get(api);
  if (!state) {
    state = { callables: new Map(), pages: new Map() };
    states.set(api, state);
  }
  return state;
}

/**
 * 預熱指定課堂可呼叫函式；每個函式與頁面在 intervalMs 內不重複送出 { warm: true }。
 */
export function warmCallables(
  api: Pick<API, 'call'> & Partial<Pick<API, 'preview'>>,
  page: string,
  names: readonly string[],
  intervalMs = CLASS_WARM_INTERVAL_MS,
) {
  if (api.preview) return;
  const now = Date.now();
  const state = stateFor(api);
  const lastPage = state.pages.get(page);
  if (lastPage !== undefined && now - lastPage < intervalMs) return;
  state.pages.set(page, now);
  for (const name of names) {
    const lastCallable = state.callables.get(name);
    if (lastCallable !== undefined && now - lastCallable < intervalMs) continue;
    state.callables.set(name, now);
    void api.call(name, { warm: true }).catch(() => {});
  }
}

/**
 * 教師後台提早預熱課堂函式：可見時每 8 分鐘重熱一次，隱藏時暫停，回到可見若逾 8 分鐘立刻補一次。
 */
export function startClassroomWarmup(
  api: Pick<API, 'call'> & Partial<Pick<API, 'preview'>>,
  names: readonly string[] = CLASSROOM_WARM_CALLABLES,
  intervalMs = TEACHER_WARM_INTERVAL_MS,
) {
  if (api.preview) return () => {};
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const page = 'teacher-dashboard';
  const isVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
  const clear = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const sync = () => {
    clear();
    if (stopped || !isVisible()) return;
    const now = Date.now();
    const last = stateFor(api).pages.get(page);
    const elapsed = last === undefined ? intervalMs : Math.max(0, now - last);
    if (elapsed >= intervalMs) {
      warmCallables(api, page, names, intervalMs);
      timer = setTimeout(sync, intervalMs);
    } else {
      timer = setTimeout(sync, intervalMs - elapsed);
    }
  };
  const onVisibilityChange = () => {
    if (isVisible()) sync();
    else clear();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  sync();
  return () => {
    stopped = true;
    clear();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}
