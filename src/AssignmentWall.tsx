import { useEffect, useRef, useState } from 'react';
import type { AssignmentWallItem } from '../shared/assignment';

export type FileUrl = (uid: string, fileId: string, refresh?: boolean) => Promise<string>;

/**
 * 以 15 分鐘簽章網址顯示照片。縮圖進入畫面才讀取；載入失敗（多半是網址過期）自動換新網址一次，
 * 再失敗就顯示重新讀取按鈕。
 */
function SignedPhoto({ item, fileUrl, onOpen }: { item: AssignmentWallItem; fileUrl: FileUrl; onOpen?: () => void }) {
  const [src, setSrc] = useState(''), [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null), retried = useRef(false), live = useRef(true);
  async function load(refresh = false) {
    setFailed(false);
    try {
      const url = await fileUrl(item.uid, item.file.fileId, refresh);
      if (live.current) setSrc(url);
    } catch { if (live.current) setFailed(true); }
  }
  useEffect(() => {
    live.current = true;
    if (!onOpen) { void load(); return () => { live.current = false; }; }
    const seen = new IntersectionObserver((hits) => {
      if (hits.some((h) => h.isIntersecting)) { seen.disconnect(); void load(); }
    }, { rootMargin: '200px' });
    seen.observe(box.current!);
    return () => { live.current = false; seen.disconnect(); };
  }, []);
  const image = src ? (
    <img src={src} alt={item.label} decoding="async" referrerPolicy="no-referrer"
      onLoad={() => { retried.current = false; }}
      onError={() => { if (retried.current) { retried.current = false; setSrc(''); setFailed(true); } else { retried.current = true; void load(true); } }} />
  ) : <span>讀取中…</span>;
  return (
    <div className="assignment-photo" ref={box}>
      {failed ? <button type="button" onClick={() => void load(true)}>重新讀取{item.label}</button>
        : onOpen ? <button type="button" className="assignment-thumb" aria-label={`放大${item.label}`} onClick={onOpen}>{image}</button>
          : image}
    </div>
  );
}
/** 作品牆：預設只有編號；姓名不寫進畫面或替代文字，除非教師打開「顯示姓名」。 */
export function AssignmentWall({ items, fileUrl, openFile }: { items: AssignmentWallItem[]; fileUrl: FileUrl; openFile: (uid: string, fileId: string) => void }) {
  const [showNames, setShowNames] = useState(false), [at, setAt] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = at === null ? null : items[at];
  useEffect(() => { if (current && !dialog.current?.open) dialog.current?.showModal(); }, [current]);
  const move = (step: number) => setAt((n) => (n === null ? n : Math.min(items.length - 1, Math.max(0, n + step))));
  const caption = (x: AssignmentWallItem) => (showNames ? `${x.label} ${x.name}` : x.label);
  return (
    <section className="assignment-wall" aria-label="作品牆">
      <label className="check"><input type="checkbox" checked={showNames} onChange={(e) => setShowNames(e.target.checked)} />顯示姓名（投影時請關閉）</label>
      {!items.length ? <p>目前沒有已繳交的檔案。</p> : (
        <ul>
          {items.map((x, i) => (
            <li key={x.uid + x.file.fileId}>
              {x.file.contentType === 'application/pdf'
                ? <div className="assignment-photo"><button type="button" className="assignment-thumb" aria-label={`放大${x.label}`} onClick={() => setAt(i)}>PDF</button></div>
                : <SignedPhoto item={x} fileUrl={fileUrl} onOpen={() => setAt(i)} />}
              <span>{caption(x)}</span>
            </li>
          ))}
        </ul>
      )}
      {current && (
        <dialog ref={dialog} className="assignment-viewer" aria-label="放大檢視" onClose={() => setAt(null)}
          onKeyDown={(e) => { if (e.key === 'ArrowLeft') move(-1); if (e.key === 'ArrowRight') move(1); }}>
          <div className="assignment-viewer-bar">
            <strong role="status">{caption(current)}（{at! + 1}／{items.length}）</strong>
            <button type="button" onClick={() => dialog.current?.close()}>關閉</button>
          </div>
          {current.file.contentType === 'application/pdf'
            ? <div className="assignment-photo"><button type="button" onClick={() => openFile(current.uid, current.file.fileId)}>開啟 PDF（新分頁）</button></div>
            : <SignedPhoto key={current.uid + current.file.fileId} item={current} fileUrl={fileUrl} />}
          <div className="assignment-viewer-bar">
            <button type="button" disabled={at === 0} onClick={() => move(-1)}>上一件</button>
            <button type="button" disabled={at === items.length - 1} onClick={() => move(1)}>下一件</button>
          </div>
        </dialog>
      )}
    </section>
  );
}
