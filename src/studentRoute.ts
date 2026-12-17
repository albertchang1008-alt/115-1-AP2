export type StudentRoute =
  | { kind: 'home' }
  | { kind: 'unit'; unitId: string; tab?: 'pre' | 'class' | 'post' | 'practice'; focus?: string }
  | { kind: 'activity'; unitId: string; activityId: string }
  | { kind: 'quiz'; unitId: string; mode: 'full' | 'draw'; count?: number }
  | { kind: 'flashcard'; unitId: string }
  | { kind: 'mixed'; count: number; practiceMode?: 'quiz' | 'review' | 'flashcard' }
  | { kind: 'wrongcards'; unitId: string };

export function parseStudentRoute(hash: string, courseId: string): StudentRoute | null {
  const path = hash.replace(/^#/, '');
  const [pathname, rawQuery = ''] = path.split('?');
  const base = `/course/${encodeURIComponent(courseId)}`;
  if (pathname === base) return { kind: 'home' };
  if (!pathname.startsWith(base + '/')) return null;
  const rest = pathname.slice(base.length);
  const q = new URLSearchParams(rawQuery);
  if (rest === '/mixed') { const n = Number(q.get('n')), m = q.get('mode'); return Number.isInteger(n) && n >= 0 && n <= 50 ? { kind: 'mixed', count: n, ...(['quiz','review','flashcard'].includes(m || '') ? { practiceMode: m as 'quiz' | 'review' | 'flashcard' } : {}) } : null; }
  const unit = rest.match(/^\/unit\/([^/]+)$/);
  if (unit) {
    const tab = q.get('tab');
    const focus = q.get('focus');
    return {
      kind: 'unit',
      unitId: decodeURIComponent(unit[1]),
      ...(['pre', 'class', 'post', 'practice'].includes(tab || '') ? { tab: tab as 'pre' | 'class' | 'post' | 'practice' } : {}),
      ...(focus ? { focus } : {}),
    };
  }
  const activity = rest.match(/^\/unit\/([^/]+)\/activity\/([^/]+)$/);
  if (activity) return { kind: 'activity', unitId: decodeURIComponent(activity[1]), activityId: decodeURIComponent(activity[2]) };
  const quiz = rest.match(/^\/unit\/([^/]+)\/quiz$/);
  if (quiz) { const n = Number(q.get('n')); return { kind: 'quiz', unitId: decodeURIComponent(quiz[1]), mode: q.get('mode') === 'draw' ? 'draw' : 'full', ...(Number.isInteger(n) && n > 0 ? { count: n } : {}) }; }
  const flashcard = rest.match(/^\/unit\/([^/]+)\/flashcard$/);
  if (flashcard) return { kind: 'flashcard', unitId: decodeURIComponent(flashcard[1]) };
  const wrongcards = rest.match(/^\/unit\/([^/]+)\/wrongcards$/);
  if (wrongcards) return { kind: 'wrongcards', unitId: decodeURIComponent(wrongcards[1]) };
  return null;
}
