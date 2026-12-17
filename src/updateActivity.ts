import { useLayoutEffect, useSyncExternalStore } from 'react';
export function createUpdateActivity() {
  const locks = new Set<symbol>(),
    listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());
  return {
    getSnapshot: () => locks.size > 0,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    lock() {
      const id = Symbol('answering');
      locks.add(id);
      emit();
      return () => {
        if (locks.delete(id)) emit();
      };
    },
  };
}
export const updateActivity = createUpdateActivity();
export const autoUpdateWhitelist = createUpdateActivity();
const pendingSyncHandlers = new Set<() => Promise<boolean>>();
const staleCourses = new Set<string>();
const staleListeners = new Set<() => void>();
let currentWhitelistCourseId = '';

export function getAutoUpdateCourseId() {
  return currentWhitelistCourseId;
}
export function markCourseMaterialStale(courseId: string) {
  if (!courseId || staleCourses.has(courseId)) return;
  staleCourses.add(courseId);
  staleListeners.forEach((fn) => fn());
}
export function hasStaleCourse(courseId: string) {
  return Boolean(courseId && staleCourses.has(courseId));
}
export function clearStaleCoursesForTest() {
  staleCourses.clear();
  staleListeners.forEach((fn) => fn());
}
export function useUpdateProtection(active: boolean) {
  useLayoutEffect(() => {
    if (active) return updateActivity.lock();
  }, [active]);
}
export function useUpdateActivity() {
  return useSyncExternalStore(updateActivity.subscribe, updateActivity.getSnapshot, () => false);
}
export function useAutoUpdateWhitelist(allowed: boolean, courseId = '') {
  useLayoutEffect(() => {
    if (!allowed) return;
    if (courseId) currentWhitelistCourseId = courseId;
    const unlock = autoUpdateWhitelist.lock();
    return () => {
      if (courseId && currentWhitelistCourseId === courseId) currentWhitelistCourseId = '';
      unlock();
    };
  }, [allowed, courseId]);
}
export function useAutoUpdateAllowed() {
  return useSyncExternalStore(
    autoUpdateWhitelist.subscribe,
    autoUpdateWhitelist.getSnapshot,
    () => false,
  );
}
export function useWhitelistedStaleCourse(): string {
  const whitelisted = useAutoUpdateAllowed();
  return useSyncExternalStore(
    (fn) => {
      const off1 = autoUpdateWhitelist.subscribe(fn);
      staleListeners.add(fn);
      return () => {
        off1();
        staleListeners.delete(fn);
      };
    },
    () => (whitelisted && hasStaleCourse(currentWhitelistCourseId) ? currentWhitelistCourseId : ''),
    () => '',
  );
}
export function registerPendingSync(handler: () => Promise<boolean>) {
  pendingSyncHandlers.add(handler);
  return () => {
    pendingSyncHandlers.delete(handler);
  };
}
export async function flushPendingBeforeUpdate(): Promise<boolean> {
  if (!pendingSyncHandlers.size) return true;
  const results = await Promise.all(
    [...pendingSyncHandlers].map((handler) => handler().catch(() => false)),
  );
  return results.every(Boolean);
}
export function reloadIfIdle(reload: () => void) {
  if (updateActivity.getSnapshot()) return false;
  reload();
  return true;
}
