import { useEffect, useState, type ReactNode } from 'react';
import type { SceneImage } from '../shared/scene';

/** 依圖片代碼取得 data URL；代碼來自圖片內容，同一代碼的圖不會變。 */
export type SceneImageLoader = (image: SceneImage) => Promise<string>;

/** 同一張圖只抓一次；失敗的不留著，才能重試。 */
export function cachedImages(fetchData: (id: string) => Promise<{ data: string }>): SceneImageLoader {
  const cache = new Map<string, Promise<string>>();
  return ({ id }) => {
    const known = cache.get(id);
    if (known) return known;
    const next = fetchData(id).then(({ data }) => 'data:image/jpeg;base64,' + data);
    cache.set(id, next);
    next.catch(() => cache.delete(id));
    return next;
  };
}

function SceneFigure({ image, load }: { image: SceneImage; load: SceneImageLoader }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    load(image).then((url) => { if (active) setSrc(url); }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [image.id, load, retry]);
  if (src) return <img src={src} width={image.width} height={image.height} alt="情境附圖" />;
  return failed
    ? <div className="scene-wait"><p role="alert">圖片載入失敗。</p><button type="button" onClick={() => setRetry((n) => n + 1)}>重新載入圖片</button></div>
    : <p className="scene-wait" role="status">圖片載入中…</p>;
}

export function SceneBox({ label, passage, image, load, children }: {
  label: string; passage: string; image?: SceneImage; load?: SceneImageLoader; children?: ReactNode;
}) {
  return <div className="scene-box">
    <p className="scene-label">{label}</p>
    <p className="scene-text">{passage}</p>
    {image && load && <SceneFigure key={image.id} image={image} load={load} />}
    {children}
  </div>;
}
