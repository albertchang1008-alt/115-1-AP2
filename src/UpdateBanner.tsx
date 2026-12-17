import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VERSION } from '../shared/version';
import {
  AUTO_UPDATE_TOAST_MS,
  canAutoUpdateTarget,
  canReloadAgedPage,
  canReloadStaleCourse,
  consumeAutoUpdatedTarget,
  hasBlockingUiState,
  PAGE_MAX_AGE_MS,
  recordAgedPageReload,
  recordAutoUpdateTarget,
  recordStaleCourseReload,
} from './autoUpdate';
import { flushActiveEventBatches, hasVolatileEventBatches } from './EventBatcher';
import { createVersionChecker, VERSION_CHECK } from './updateVersion';
import {
  autoUpdateWhitelist,
  flushPendingBeforeUpdate,
  getAutoUpdateCourseId,
  hasStaleCourse,
  reloadIfIdle,
  updateActivity,
  useAutoUpdateAllowed,
  useUpdateActivity,
  useWhitelistedStaleCourse,
} from './updateActivity';

type AutoUpdateTrigger = 'effect' | 'nudge' | 'whitelist-enter' | 'foreground' | 'online';
type ReloadPlan =
  | { reason: 'version'; target: string; now: number }
  | { reason: 'stale'; courseId: string; now: number }
  | { reason: 'aged'; now: number };

export default function UpdateBanner({
  reload = () => window.location.reload(),
}: {
  reload?: () => void;
} = {}) {
  const active = useUpdateActivity(),
    whitelisted = useAutoUpdateAllowed(),
    staleReady = useWhitelistedStaleCourse(),
    [version, setVersion] = useState<string | null>(null),
    [dismissed, setDismissed] = useState(false),
    [autoBlocked, setAutoBlocked] = useState(false),
    [updatedToast, setUpdatedToast] = useState(() => consumeAutoUpdatedTarget(VERSION)),
    panel = useRef<HTMLElement>(null),
    checkerRef = useRef<ReturnType<typeof createVersionChecker> | null>(null),
    syncingRef = useRef(false),
    loadedAtRef = useRef(Date.now()),
    agedResumePendingRef = useRef(false),
    prevWhitelistedRef = useRef(false),
    autoBlockedRef = useRef(false),
    syncFailedRef = useRef(false),
    lastSyncAttemptAtRef = useRef(0),
    syncSucceededAtRef = useRef(0),
    stateRef = useRef({ version, whitelisted, active });

  stateRef.current = { version, whitelisted, active };

  useEffect(() => {
    if (!updatedToast) return;
    const timer = setTimeout(() => setUpdatedToast(false), AUTO_UPDATE_TOAST_MS);
    return () => clearTimeout(timer);
  }, [updatedToast]);

  const pickReloadPlan = (now: number): ReloadPlan | null => {
    const target = stateRef.current.version;
    if (target && canAutoUpdateTarget(VERSION, target)) {
      return { reason: 'version', target, now };
    }
    const courseId = getAutoUpdateCourseId();
    if (courseId && hasStaleCourse(courseId) && canReloadStaleCourse(courseId)) {
      return { reason: 'stale', courseId, now };
    }
    if (
      agedResumePendingRef.current &&
      now - loadedAtRef.current >= PAGE_MAX_AGE_MS &&
      canReloadAgedPage(now)
    ) {
      return { reason: 'aged', now };
    }
    return null;
  };

  const tryAutoUpdate = async (trigger: AutoUpdateTrigger) => {
    if (!stateRef.current.whitelisted || stateRef.current.active || syncingRef.current) {
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    const now = Date.now();
    const retryTrigger =
      trigger === 'foreground' || trigger === 'online' || trigger === 'whitelist-enter';
    if (syncFailedRef.current || autoBlockedRef.current) {
      if (!retryTrigger) return;
      if (now - lastSyncAttemptAtRef.current < VERSION_CHECK.throttleMs) {
        return;
      }
      syncFailedRef.current = false;
      autoBlockedRef.current = false;
      setAutoBlocked(false);
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (stateRef.current.version) {
        autoBlockedRef.current = true;
        setAutoBlocked(true);
      }
      return;
    }
    const plan = pickReloadPlan(now);
    if (!plan) {
      if (stateRef.current.version) {
        autoBlockedRef.current = true;
        setAutoBlocked(true);
      }
      return;
    }
    if (typeof document !== 'undefined' && hasBlockingUiState(document)) {
      return;
    }

    syncingRef.current = true;
    try {
      const recentlySynced =
        syncSucceededAtRef.current > 0 &&
        now - syncSucceededAtRef.current < VERSION_CHECK.throttleMs &&
        !hasVolatileEventBatches();
      if (!recentlySynced) {
        lastSyncAttemptAtRef.current = Date.now();
        const [batchersOk, handlersOk] = await Promise.all([
          flushActiveEventBatches(),
          flushPendingBeforeUpdate(),
        ]);
        if (!batchersOk || !handlersOk || hasVolatileEventBatches()) {
          syncFailedRef.current = true;
          autoBlockedRef.current = true;
          setAutoBlocked(true);
          return;
        }
        syncSucceededAtRef.current = Date.now();
      }
      const recheckNow = Date.now();
      const confirmed = pickReloadPlan(recheckNow);
      if (
        !confirmed ||
        confirmed.reason !== plan.reason ||
        !autoUpdateWhitelist.getSnapshot() ||
        updateActivity.getSnapshot() ||
        (typeof document !== 'undefined' && (document.hidden || hasBlockingUiState(document))) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        hasVolatileEventBatches()
      ) {
        return;
      }
      let recorded = false;
      if (confirmed.reason === 'version') {
        recorded = recordAutoUpdateTarget(VERSION, confirmed.target);
      } else if (confirmed.reason === 'stale') {
        recorded = recordStaleCourseReload(confirmed.courseId);
      } else {
        agedResumePendingRef.current = false;
        recorded = recordAgedPageReload(confirmed.now);
      }
      if (!recorded) {
        if (confirmed.reason === 'version') {
          autoBlockedRef.current = true;
          setAutoBlocked(true);
        }
        return;
      }
      reload();
    } finally {
      syncingRef.current = false;
    }
  };
  const tryAutoUpdateRef = useRef(tryAutoUpdate);
  tryAutoUpdateRef.current = tryAutoUpdate;

  useEffect(() => {
    const checker = createVersionChecker({
      current: VERSION,
      baseUrl: document.baseURI,
      onVersion: (nextVersion) => {
        if (Date.now() - lastSyncAttemptAtRef.current >= VERSION_CHECK.throttleMs) {
          syncFailedRef.current = false;
          autoBlockedRef.current = false;
          setAutoBlocked(false);
        }
        setVersion(nextVersion);
      },
    });
    checkerRef.current = checker;
    const visible = () => {
      if (document.hidden) return;
      setDismissed(false);
      if (Date.now() - loadedAtRef.current >= PAGE_MAX_AGE_MS) {
        agedResumePendingRef.current = true;
      }
      void checker.check();
      void tryAutoUpdateRef.current('foreground');
    };
    const online = () => {
      void checker.check();
      void tryAutoUpdateRef.current('online');
    };
    const timer = setInterval(() => {
      if (!document.hidden) void checker.check();
    }, VERSION_CHECK.intervalMs);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('online', online);
    void checker.check();
    return () => {
      checker.dispose();
      checkerRef.current = null;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('online', online);
    };
  }, []);

  useEffect(() => {
    const wasWhitelisted = prevWhitelistedRef.current;
    prevWhitelistedRef.current = whitelisted;
    if (whitelisted && !wasWhitelisted) {
      if (typeof document === 'undefined' || !document.hidden) {
        void checkerRef.current?.check();
      }
      void tryAutoUpdateRef.current('whitelist-enter');
    }
  }, [whitelisted]);

  useEffect(() => {
    if (!whitelisted || active) return;
    if (!version && !staleReady && !agedResumePendingRef.current) return;
    void tryAutoUpdateRef.current('effect');
    if (typeof document === 'undefined') return;
    const nudge = () => {
      if (syncFailedRef.current || autoBlockedRef.current) return;
      void tryAutoUpdateRef.current('nudge');
    };
    document.addEventListener('focusout', nudge);
    document.addEventListener('input', nudge);
    document.addEventListener('change', nudge);
    const observer =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver(nudge)
        : null;
    observer?.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'role', 'class', 'disabled'],
    });
    return () => {
      document.removeEventListener('focusout', nudge);
      document.removeEventListener('input', nudge);
      document.removeEventListener('change', nudge);
      observer?.disconnect();
    };
  }, [version, whitelisted, active, staleReady]);

  const triedOrUnavailable = !!version && !canAutoUpdateTarget(VERSION, version);
  const showManual =
    !!version &&
    !dismissed &&
    (!whitelisted || active || autoBlocked || triedOrUnavailable);
  const show = updatedToast || showManual;

  useLayoutEffect(() => {
    if (!show || !panel.current) return;
    const root = document.documentElement,
      element = panel.current;
    const size = () =>
      root.style.setProperty(
        '--platform-update-height',
        `${element.getBoundingClientRect().height}px`,
      );
    root.dataset.platformUpdate = 'true';
    size();
    const observer = new ResizeObserver(size);
    observer.observe(element);
    return () => {
      observer.disconnect();
      delete root.dataset.platformUpdate;
      root.style.removeProperty('--platform-update-height');
    };
  }, [show, updatedToast]);

  if (!show) return null;

  if (updatedToast) {
    return (
      <aside ref={panel} className="platform-update-banner platform-update-done" aria-label="平台已更新">
        <div role="status" aria-live="polite" aria-atomic="true">
          <span className="platform-update-done-text">已更新到最新版</span>
        </div>
      </aside>
    );
  }

  return (
    <aside ref={panel} className="platform-update-banner" aria-label="平台新版提示">
      <div role="status" aria-live="polite" aria-atomic="true">
        <button
          className="platform-update-action"
          disabled={active}
          onClick={() => {
            reloadIfIdle(reload);
          }}
        >
          {active ? '平台已更新，交卷後再載入新版' : '平台已更新，點這裡載入新版'}
        </button>
      </div>
      <button
        className="platform-update-close"
        aria-label="暫時關閉新版提示"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </aside>
  );
}
