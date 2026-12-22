import { ASSIGNMENT_LIMITS, ASSIGNMENT_TYPES, assignmentFileLimit, assignmentPath, scaledSize } from '../shared/assignment';
import type { AssignmentContentType } from '../shared/model';
import { firebaseApp, useEmulators } from './service';

/** 上傳介面：正式用 Firebase Storage；測試與截圖注入記憶體版本。 */
export interface AssignmentUploader {
  put(path: string, blob: Blob, contentType: AssignmentContentType): Promise<void>;
}
let emulatorConnected = false;
export const storageUploader: AssignmentUploader = {
  async put(path, blob, contentType) {
    if (!firebaseApp) throw Error('尚未設定 Firebase');
    // 只在作業頁載入 Storage SDK；不用 getDownloadURL，檢視一律走後端短效網址。
    const { getStorage, connectStorageEmulator, ref, uploadBytes } = await import('firebase/storage');
    const storage = getStorage(firebaseApp);
    if (useEmulators && !emulatorConnected) { connectStorageEmulator(storage, '127.0.0.1', 9199); emulatorConnected = true; }
    await uploadBytes(ref(storage, path), blob, { contentType });
  },
};
export function newFileId() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}
export type PreparedFile = { blob: Blob; contentType: AssignmentContentType; name: string };
/** 照片壓成長邊 ≤2000px 的 JPEG（q≈0.8）；PDF 原檔。iPhone HEIC 由選檔時的瀏覽器轉成 JPEG。 */
export async function prepareFile(file: File): Promise<PreparedFile> {
  if (file.type === 'application/pdf') {
    if (file.size > ASSIGNMENT_LIMITS.pdf) throw Error(`「${file.name}」超過 10MB`);
    return { blob: file, contentType: 'application/pdf', name: file.name };
  }
  if (!ASSIGNMENT_TYPES.includes(file.type as AssignmentContentType) && !file.type.startsWith('image/'))
    throw Error(`「${file.name}」不是照片或 PDF`);
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw Error(`「${file.name}」無法讀取，請改用 JPG、PNG 照片或 PDF`); }
  const { width, height } = scaledSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  if (!blob) throw Error(`「${file.name}」壓縮失敗，請重拍或改選其他照片`);
  if (blob.size > assignmentFileLimit('image/jpeg')) throw Error(`「${file.name}」壓縮後仍超過 5MB`);
  return { blob, contentType: 'image/jpeg', name: file.name.replace(/\.[^.]+$/, '') + '.jpg' };
}
export { assignmentPath };
