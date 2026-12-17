import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import UpdateBanner from '../../src/UpdateBanner';
import {
  clearStaleCoursesForTest,
  registerPendingSync,
  useAutoUpdateWhitelist,
  useUpdateProtection,
} from '../../src/updateActivity';
import { eventBatcher } from '../../src/EventBatcher';
import { learningBridge } from '../../src/LearningBridge';
import { dequeue, enqueue, pending, type API } from '../../src/service';
import type { Attempt } from '../../shared/model';
import { VERSION } from '../../shared/version';

type ViewMode =
  | 'home'
  | 'unit'
  | 'quiz'
  | 'flashcards'
  | 'wrong'
  | 'mixed'
  | 'reflection'
  | 'reading'
  | 'quizLink'
  | 'attend'
  | 'login'
  | 'teacher'
  | 'preview';

function modeFromHash(hash: string): ViewMode {
  if (hash.startsWith('#/attend')) return 'attend';
  if (hash.startsWith('#/login')) return 'login';
  if (hash.startsWith('#/teacher')) return 'teacher';
  if (hash.startsWith('#/preview')) return 'preview';
  if (hash.includes('/quiz/')) return 'quizLink';
  if (hash.includes('/wrong')) return 'wrong';
  if (hash.includes('/mixed')) return 'mixed';
  if (hash.includes('/reflection')) return 'reflection';
  if (hash.includes('/reading')) return 'reading';
  if (hash.includes('/flashcards')) return 'flashcards';
  if (hash.includes('/quiz')) return 'quiz';
  if (hash.includes('/unit/')) return 'unit';
  return 'home';
}

function courseFromHash(hash: string): string {
  const m = /^#\/course\/([^/?]+)/.exec(hash);
  return m ? decodeURIComponent(m[1]) : 'c1';
}

declare global {
  interface Window {
    __pendingSyncMode?: 'ok' | 'fail' | 'reject';
    __pendingSyncCalls?: number;
    __submitAttemptCalls?: number;
    __eventBatchFail?: boolean;
    __eventBatchFlushCalls?: number;
    __autoUpdateTestState?: {
      setProtection: (active: boolean) => void;
      setDialogOpen: (open: boolean) => void;
      setSettingsOpen: (open: boolean) => void;
      queueBatchEvent: (id: string) => void;
      queuePendingAttempt: (id: string, courseId?: string) => void;
      submitVolatileAttempt: (id: string, courseId?: string) => Promise<void>;
      triggerStaleMaterial: (courseId?: string) => Promise<string[]>;
      clearStale: () => void;
      version: string;
    };
  }
}

const UID = 'test-user';

const batcher = eventBatcher<{ id: string }>({
  key: `learning-v1:${UID}:c1`,
  valid: (e) => Boolean(e?.id),
  send: async (items) => {
    window.__eventBatchFlushCalls = (window.__eventBatchFlushCalls ?? 0) + 1;
    if (window.__eventBatchFail) throw new Error('network batch fail');
    return items.map((item) => item.id);
  },
});

function makeAttempt(id: string, courseId = 'c1'): Attempt {
  return {
    id,
    courseId,
    unitId: 'u1',
    version: 'v1',
    mode: 'quiz',
    answers: [],
    score: 80,
    full: true,
    clientAt: 1000,
    duration: 10,
  };
}

function AutoUpdateHarness() {
  const [hash, setHash] = useState(() => window.location.hash || '#/course/c1');
  const [protectedActive, setProtectedActive] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState(false);
  const [domTick, setDomTick] = useState(0);
  const volatileAttemptsRef = useRef<Map<string, Attempt>>(new Map());
  const courseId = courseFromHash(hash);

  useEffect(() => {
    const onHash = () => setHash(window.location.hash || '#/course/c1');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    return registerPendingSync(async () => {
      window.__pendingSyncCalls = (window.__pendingSyncCalls ?? 0) + 1;
      if (window.__pendingSyncMode === 'fail') {
        return false;
      }
      for (const a of pending(UID)) {
        if (a.courseId !== courseId) continue;
        window.__submitAttemptCalls = (window.__submitAttemptCalls ?? 0) + 1;
        if (window.__pendingSyncMode === 'reject') continue;
        try {
          dequeue(UID, a.id);
        } catch {}
        volatileAttemptsRef.current.delete(a.id);
      }
      for (const a of [...volatileAttemptsRef.current.values()]) {
        if (a.courseId !== courseId) continue;
        window.__submitAttemptCalls = (window.__submitAttemptCalls ?? 0) + 1;
        if (window.__pendingSyncMode !== 'reject') {
          volatileAttemptsRef.current.delete(a.id);
          continue;
        }
        try {
          enqueue(UID, a);
          if (pending(UID).some((x) => x.id === a.id)) {
            volatileAttemptsRef.current.delete(a.id);
          }
        } catch {}
      }
      return volatileAttemptsRef.current.size === 0;
    });
  }, [courseId]);

  useEffect(() => {
    window.__autoUpdateTestState = {
      setProtection: setProtectedActive,
      setDialogOpen,
      setSettingsOpen,
      queueBatchEvent: (id: string) => {
        void batcher.enqueue([{ id }]);
      },
      queuePendingAttempt: (id: string, cId = 'c1') => {
        enqueue(UID, makeAttempt(id, cId));
      },
      submitVolatileAttempt: async (id: string, cId = 'c1') => {
        const a = makeAttempt(id, cId);
        try {
          enqueue(UID, a);
          if (!pending(UID).some((x) => x.id === a.id)) throw new Error('read-back missing');
          volatileAttemptsRef.current.delete(a.id);
        } catch {
          volatileAttemptsRef.current.set(a.id, a);
        }
      },
      triggerStaleMaterial: async (cId = courseId) => {
        const fakeApi = {
          preview: false,
          call: async () => {
            throw Object.assign(new Error('教材版本已更新，請重新開啟教材'), {
              code: 'functions/failed-precondition',
            });
          },
        } as unknown as API;
        const bridge = learningBridge(
          fakeApi,
          { uid: UID, courseId: cId, unitId: 'u1', activityId: 'a1', materialVersion: 'v1' },
          () => {},
          () => {},
        );
        const result = await bridge.receive([{ id: `stale-${cId}-${Date.now()}`, type: 'completed', nodeId: 'n1' }]);
        bridge.close();
        return result;
      },
      clearStale: () => clearStaleCoursesForTest(),
      version: VERSION,
    };
  }, [courseId]);

  const mode = modeFromHash(hash);
  const onWhitelist = mode === 'home' || mode === 'unit';
  useAutoUpdateWhitelist(onWhitelist, courseId);
  useUpdateProtection(protectedActive);

  return (
    <div className="shell">
      <UpdateBanner />
      <main className="card" style={{ marginTop: 12 }}>
        <h1 data-testid="mode-title">{mode}</h1>
        <p data-testid="bundle-version">{VERSION}</p>
        <p data-testid="current-hash">{hash}</p>
        <p data-testid="whitelist-flag">{onWhitelist ? 'whitelist' : 'blocked-route'}</p>

        <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '12px 0' }}>
          <button type="button" onClick={() => { window.location.hash = '#/course/c1'; }}>
            課程首頁
          </button>
          <button type="button" onClick={() => { window.location.hash = '#/course/c1/unit/u1?tab=practice'; }}>
            單元頁
          </button>
          <button type="button" onClick={() => { window.location.hash = '#/course/c1/unit/u1/quiz'; }}>
            測驗頁
          </button>
          <button type="button" onClick={() => { window.location.hash = '#/course/c1/unit/u1/reflection'; }}>
            反思頁
          </button>
          <button type="button" data-testid="dom-nudge" onClick={() => setDomTick((n) => n + 1)}>
            DOM 變動 {domTick}
          </button>
        </nav>

        <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          只勾選篩選
        </label>

        <input
          type="text"
          aria-label="作答輸入"
          placeholder="輸入心得"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />

        {dialogOpen && (
          <dialog open data-testid="blocking-dialog">
            <p>對話框開啟中</p>
            <button type="button" onClick={() => setDialogOpen(false)}>關閉</button>
          </dialog>
        )}

        {settingsOpen && (
          <div className="settings-shade" data-testid="blocking-settings">
            <div className="card">顯示設定開啟中</div>
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<AutoUpdateHarness />);
