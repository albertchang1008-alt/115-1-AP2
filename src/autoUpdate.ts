export const AUTO_UPDATE_TRIED_KEY = 'platform-auto-update-tried';
export const AUTO_UPDATE_UPDATED_KEY = 'platform-auto-update-updated-target';
export const AUTO_UPDATE_STALE_KEY = 'platform-auto-update-stale-courses';
export const AUTO_UPDATE_AGED_AT_KEY = 'platform-auto-update-aged-at';
export const AUTO_UPDATE_TOAST_MS = 3000;
export const PAGE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

export function autoUpdateTransitionKey(from: string, to: string) {
  return `${from}->${to}`;
}

function defaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function readStringList(
  storage: Pick<Storage, 'getItem'> | null,
  key: string,
): string[] | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return null;
  }
}

export function readTriedAutoUpdates(
  storage: Pick<Storage, 'getItem'> | null = defaultSessionStorage(),
): string[] | null {
  return readStringList(storage, AUTO_UPDATE_TRIED_KEY);
}

export function canAutoUpdateTarget(
  from: string,
  to: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  const tried = readTriedAutoUpdates(storage);
  if (!tried) return false;
  return !tried.includes(autoUpdateTransitionKey(from, to));
}

export function recordAutoUpdateTarget(
  from: string,
  to: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    const existing = readTriedAutoUpdates(storage);
    if (!existing) return false;
    const key = autoUpdateTransitionKey(from, to);
    const next = existing.includes(key) ? existing : [...existing.slice(-19), key];
    const encoded = JSON.stringify(next);
    storage.setItem(AUTO_UPDATE_TRIED_KEY, encoded);
    storage.setItem(AUTO_UPDATE_UPDATED_KEY, to);
    return (
      storage.getItem(AUTO_UPDATE_TRIED_KEY) === encoded &&
      storage.getItem(AUTO_UPDATE_UPDATED_KEY) === to
    );
  } catch {
    return false;
  }
}

export function consumeAutoUpdatedTarget(
  currentVersion: string,
  storage: Pick<Storage, 'getItem' | 'removeItem'> | null = defaultSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    const target = storage.getItem(AUTO_UPDATE_UPDATED_KEY);
    if (target !== null) storage.removeItem(AUTO_UPDATE_UPDATED_KEY);
    return target === currentVersion;
  } catch {
    return false;
  }
}

export function canReloadStaleCourse(
  courseId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  if (!courseId) return false;
  const list = readStringList(storage, AUTO_UPDATE_STALE_KEY);
  if (!list) return false;
  return !list.includes(courseId);
}

export function recordStaleCourseReload(
  courseId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  if (!storage || !courseId) return false;
  try {
    const existing = readStringList(storage, AUTO_UPDATE_STALE_KEY);
    if (!existing) return false;
    const next = existing.includes(courseId) ? existing : [...existing.slice(-19), courseId];
    const encoded = JSON.stringify(next);
    storage.setItem(AUTO_UPDATE_STALE_KEY, encoded);
    return storage.getItem(AUTO_UPDATE_STALE_KEY) === encoded;
  } catch {
    return false;
  }
}

export function canReloadAgedPage(
  now = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(AUTO_UPDATE_AGED_AT_KEY);
    if (!raw) return true;
    const last = Number(raw);
    return !Number.isFinite(last) || now - last >= PAGE_MAX_AGE_MS;
  } catch {
    return false;
  }
}

export function recordAgedPageReload(
  now = Date.now(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultSessionStorage(),
): boolean {
  if (!storage) return false;
  try {
    const encoded = String(now);
    storage.setItem(AUTO_UPDATE_AGED_AT_KEY, encoded);
    return storage.getItem(AUTO_UPDATE_AGED_AT_KEY) === encoded;
  } catch {
    return false;
  }
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'hidden',
  'image',
  'range',
  'color',
]);

function isTextInputElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

export function hasBlockingUiState(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false;
  if (doc.querySelector('dialog[open], [role="dialog"], .modalshade, .settings-shade')) {
    return true;
  }
  const active = doc.activeElement;
  if (active && ((active as HTMLElement).isContentEditable || isTextInputElement(active))) {
    return true;
  }
  const fields = doc.querySelectorAll('input, textarea');
  for (const field of fields) {
    if (!isTextInputElement(field)) continue;
    if (field.disabled) continue;
    if ((field.value || '').trim().length > 0) return true;
  }
  return false;
}
