// 記錄學生開啟平台：首次進入課程，或離開滿 30 分鐘再回來。任何失敗都不影響學生，也不顯示。
import { useEffect, useRef } from 'react';
import type { API } from './service';
import { AWAY_MS, RESEND_MS, classifyDevice, type DeviceInfo } from '../shared/studentUsage';

type Open = { courseId: string; eventId: string; elapsed: number; device: DeviceInfo };
const RETRY_MS = [5000, 30000, 120000];
/** 權限或格式問題重送也不會成功，只有連線類錯誤才重送。 */
const retryable = (e: unknown) =>
  !/permission-denied|unauthenticated|invalid-argument|not-found|failed-precondition/.test(String((e as { code?: string })?.code));

export function createOpenRecorder(
  send: (open: Open) => Promise<unknown>,
  device: () => DeviceInfo,
  now: () => number = Date.now,
  newId: () => string = () => crypto.randomUUID(),
  wait: (work: () => void, ms: number) => unknown = setTimeout,
) {
  let account = '',
    course = '',
    hiddenAt: number | null = null,
    stopped = false;
  const recorded = new Set<string>();
  function record() {
    if (stopped || !account || !course || hiddenAt !== null || recorded.has(course)) return;
    recorded.add(course);
    try {
      const at = now(),
        open = { courseId: course, eventId: newId(), device: device() };
      const attempt = (n: number) => {
        const elapsed = Math.max(0, now() - at);
        if (stopped || elapsed > RESEND_MS) return;
        send({ ...open, elapsed }).catch((e) => {
          if (n < RETRY_MS.length && retryable(e)) wait(() => attempt(n + 1), RETRY_MS[n]);
        });
      };
      attempt(0);
    } catch { /* 舊瀏覽器缺少功能時略過，不影響學習。 */ }
  }
  return {
    enter(uid: string, courseId: string) {
      if (uid !== account) recorded.clear();
      account = uid;
      course = courseId;
      record();
    },
    hide() {
      hiddenAt ??= now();
    },
    show() {
      if (hiddenAt === null) return;
      if (now() - hiddenAt >= AWAY_MS) recorded.clear();
      hiddenAt = null;
      record();
    },
    stop() {
      stopped = true;
    },
  };
}

/** uid 或 courseId 為空（未登入、教師、預覽、示範）時完全不記。 */
export function usePlatformOpen(api: API, uid: string | undefined, courseId: string | undefined) {
  const active = !api.preview && !!uid,
    recorder = useRef<ReturnType<typeof createOpenRecorder> | null>(null);
  useEffect(() => {
    if (!active) return;
    const r = createOpenRecorder(
      (open) => Promise.resolve(api.call('recordPlatformOpen', open)),
      () => classifyDevice(navigator),
    );
    recorder.current = r;
    const change = () => (document.hidden ? r.hide() : r.show());
    if (document.hidden) r.hide();
    document.addEventListener('visibilitychange', change);
    return () => {
      document.removeEventListener('visibilitychange', change);
      r.stop();
      recorder.current = null;
    };
  }, [api, active]);
  useEffect(() => {
    if (active && uid && courseId) recorder.current?.enter(uid, courseId);
  }, [api, active, uid, courseId]);
}
