import { useCallback, useEffect, useRef, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { firestore, type API } from './service';
import { newWindowId, type DisplacedContext, type WindowClaim } from '../shared/singleWindow';

/**
 * 帳號單一視窗（1.18.0，features.singleWindow）。
 * 每次載入頁面產生新的視窗代碼並向後端登記為「目前有效」。重新整理時舊頁面已關閉，不會被記成多視窗；
 * 不存 sessionStorage，避免「複製分頁」讓兩個分頁共用同一代碼。
 * 其他分頁監聽 presence/{uid} 發現被取代，就蓋上全頁遮罩，並回報一次「多視窗」。
 */
let claim: WindowClaim | undefined;
let context: DisplacedContext = { kind: 'other' };

export function currentWindowClaim() {
  return claim;
}

/** 作答頁與教材頁進入時設定情境，離開時還原；被取代時依情境記錄「多視窗」次數。 */
export function useWindowContext(next: DisplacedContext | null) {
  const key = next ? JSON.stringify(next) : '';
  useEffect(() => {
    if (!next) return;
    context = next;
    return () => { if (JSON.stringify(context) === key) context = { kind: 'other' }; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

type Props = { api: API; courseId: string; uid: string; enabled: boolean };

export function SingleWindowGuard({ api, courseId, uid, enabled }: Props) {
  const [displaced, setDisplaced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = useRef('');
  const reported = useRef(false);
  const mine = useRef(0);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const take = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.call<{ enabled: boolean; since?: number }>('claimWindow', { courseId, windowId: id.current });
      if (!mounted.current) return false;
      if (res.enabled && res.since) {
        claim = { id: id.current, since: res.since };
        mine.current = res.since;
        reported.current = false;
        setDisplaced(false);
        try { new BroadcastChannel('single-window:' + uid).postMessage({ id: id.current }); } catch {}
        return true;
      }
      claim = undefined;
      return false;
    } catch {
      if (mounted.current) setError('網路不穩，請稍後再按一次');
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [api, courseId, uid]);

  useEffect(() => {
    if (!enabled || !firestore) { claim = undefined; return; }
    id.current = newWindowId();
    let active = true;
    let stop = () => {};
    let channel: BroadcastChannel | undefined;
    const lose = () => {
      setDisplaced((was) => {
        if (!was && !reported.current) {
          reported.current = true;
          void api.call('windowDisplaced', { courseId, context }).catch(() => {});
        }
        return true;
      });
    };
    void take().then((claimed) => {
      if (!active || !claimed || !firestore) return;
      stop = onSnapshot(doc(firestore, 'presence', uid), (snap) => {
        const data = snap.data() as { windowId?: string; since?: number } | undefined;
        if (data?.windowId && data.windowId !== id.current && (data.since || 0) >= mine.current) lose();
      }, () => {});
    });
    try {
      channel = new BroadcastChannel('single-window:' + uid);
      channel.onmessage = (event) => { if (event.data?.id && event.data.id !== id.current) lose(); };
    } catch {}
    return () => { active = false; stop(); channel?.close(); claim = undefined; };
  }, [enabled, api, courseId, uid, take]);

  if (!enabled || !displaced) return null;
  return <div className="single-window-mask" role="alertdialog" aria-modal="true" aria-labelledby="single-window-title" data-ui>
    <div className="single-window-card">
      <h2 id="single-window-title">你的帳號已在其他視窗開啟</h2>
      <p>同一個帳號同時只能在一個視窗作答或學習。請回到新的視窗繼續；若要改用這個視窗，請按下方按鈕。</p>
      {error && <p role="alert" className="single-window-error">{error}</p>}
      <button type="button" disabled={busy} onClick={() => void take()}>{busy ? '處理中…' : '改在這裡繼續'}</button>
    </div>
  </div>;
}
