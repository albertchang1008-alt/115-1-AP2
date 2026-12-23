import type { AssignmentZipEntry } from '../shared/assignment';

// 作業打包：照片與 PDF 本身已壓縮，直接存放（不需新增套件）。
// xlsxWorkbook 的 ZIP 只處理小型文字檔；這裡需要 UTF-8 中文檔名、二進位內容與較快的 CRC。
const enc = new TextEncoder();
const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = (c >>> 8) ^ table[(c ^ bytes[i]) & 255];
  return (c ^ 0xffffffff) >>> 0;
}
/** ZIP 沒有時區，記台北時間。 */
function dosTime(ms: number) {
  const d = new Date(ms + 8 * 3600e3);
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: (Math.max(0, d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}
class ZipWriter {
  private body: BlobPart[] = [];
  private central: BlobPart[] = [];
  private offset = 0;
  private centralSize = 0;
  private count = 0;
  add(name: string, bytes: Uint8Array<ArrayBuffer>, modified: number) {
    const n = enc.encode(name), { time, date } = dosTime(modified);
    const localBytes = new ArrayBuffer(30), dirBytes = new ArrayBuffer(46);
    const local = new DataView(localBytes), dir = new DataView(dirBytes), sum = crc32(bytes);
    local.setUint32(0, 0x04034b50, true);
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    // 本機檔頭（位移 4 起）與中央目錄（位移 6 起）的這段欄位相同。
    for (const [v, at] of [[local, 4], [dir, 6]] as const) {
      v.setUint16(at, 20, true);
      v.setUint16(at + 2, 0x0800, true); // 檔名為 UTF-8
      v.setUint16(at + 6, time, true);
      v.setUint16(at + 8, date, true);
      v.setUint32(at + 10, sum, true);
      v.setUint32(at + 14, bytes.length, true);
      v.setUint32(at + 18, bytes.length, true);
      v.setUint16(at + 22, n.length, true);
    }
    dir.setUint32(42, this.offset, true);
    // 內容以 Blob 保存，瀏覽器可放到磁碟，不必全部留在 JS 記憶體。
    this.body.push(localBytes, n, new Blob([bytes]));
    this.central.push(dirBytes, n);
    this.offset += 30 + n.length + bytes.length;
    this.centralSize += 46 + n.length;
    this.count++;
  }
  finish() {
    const bytes = new ArrayBuffer(22), end = new DataView(bytes);
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, this.centralSize, true);
    end.setUint32(16, this.offset, true);
    return new Blob([...this.body, ...this.central, bytes], { type: 'application/zip' });
  }
}
export function decodeBase64(text: string) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
export type ZipFailure = { name: string; reason: string };
export type ZipResult = { blob: Blob | null; failures: ZipFailure[]; added: number };
export const ZIP_FAILURE_LIST = '_未下載成功清單.txt';
/**
 * 逐檔讀取並打包，最多同時 3 檔，每檔失敗重試一次。
 * 讀不到或大小不符的檔案列入 failures，也寫進 ZIP 內的清單；全部失敗時 blob 為 null。
 */
export async function buildAssignmentZip(
  entries: AssignmentZipEntry[],
  read: (e: AssignmentZipEntry) => Promise<Uint8Array<ArrayBuffer>>,
  onProgress: (done: number) => void = () => {},
  cancelled: () => boolean = () => false,
): Promise<ZipResult> {
  const zip = new ZipWriter(), failures: ZipFailure[] = [];
  let next = 0, done = 0, added = 0;
  async function worker() {
    while (next < entries.length && !cancelled()) {
      const e = entries[next++];
      let reason = '';
      for (let attempt = 0; attempt < 2 && !cancelled(); attempt++) {
        try {
          const bytes = await read(e);
          if (bytes.length !== e.size) throw Error('檔案大小不符，內容可能不完整');
          zip.add(e.name, bytes, e.submittedAt);
          added++;
          reason = '';
          break;
        } catch (err) { reason = (err as Error).message || '讀取失敗'; }
      }
      if (reason) failures.push({ name: e.name, reason });
      onProgress(++done);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  failures.sort((a, b) => a.name.localeCompare(b.name));
  if (added && failures.length) {
    const text = ['以下檔案沒有下載成功，不在這個 ZIP 內：', ...failures.map((f) => `${f.name}：${f.reason}`)].join('\r\n');
    zip.add(ZIP_FAILURE_LIST, enc.encode('\ufeff' + text), Date.now());
  }
  return { blob: added && !cancelled() ? zip.finish() : null, failures, added };
}
