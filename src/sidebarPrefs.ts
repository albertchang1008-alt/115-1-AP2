export const SIDEBAR_COLLAPSED_KEY = 'course-sidebar-collapsed';

function defaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readSidebarCollapsed(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): boolean {
  try {
    const value = storage?.getItem(SIDEBAR_COLLAPSED_KEY);
    return value === '1' || value === 'true';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(
  collapsed: boolean,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? 'true' : 'false');
  } catch {
    // localStorage 不可用時仍允許本次頁面手動切換。
  }
}
