import { useEffect, useRef } from 'react';

/**
 * Run `callback` on `intervalMs` only while `document.hidden` is false.
 * Clears the timer when hidden and invokes once immediately when returning to visible.
 */
export function useVisibleInterval(callback: () => void, intervalMs: number, enabled = true) {
  const saved = useRef(callback);
  saved.current = callback;

  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const start = (triggerImmediate: boolean) => {
      stop();
      if (typeof document !== 'undefined' && document.hidden) return;
      if (triggerImmediate) saved.current();
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        saved.current();
      }, intervalMs);
    };
    start(false);
    const onVisibility = () => start(!document.hidden);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [intervalMs, enabled]);
}
