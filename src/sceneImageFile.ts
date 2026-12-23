import { SCENE_IMAGE_LIMITS } from '../shared/examImport';

/** 選好的圖片轉成 JPEG（品質 90）；太大時先縮小尺寸，不降品質，圖上的字才清楚。 */
export async function readSceneImageFile(file: File): Promise<{ data: string; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw Error(`「${file.name}」無法讀取，請改用 JPG 或 PNG 圖片`); }
  try {
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, SCENE_IMAGE_LIMITS.side / Math.max(bitmap.width, bitmap.height));
    for (;;) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff'; // 去背 PNG 轉 JPEG 時，透明處要是白色。
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (!blob) throw Error(`「${file.name}」轉檔失敗，請換一張圖片`);
      if (blob.size <= SCENE_IMAGE_LIMITS.bytes) {
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => reject(Error(`「${file.name}」無法讀取，請再選一次`));
          reader.readAsDataURL(blob);
        });
        return { data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height };
      }
      scale *= 0.85;
    }
  } finally { bitmap.close(); }
}
