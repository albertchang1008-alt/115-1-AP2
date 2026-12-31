/**
 * 試務中心（1.18.0）：成績總表、補考、班級匯出共用的純函式。
 * 規格：ANTIGRAVITY_TASK_exam-center-makeup-export-singlewindow（教師 2026-12-18 決定）。
 */

/** 匯出明細檔的格式版本；欄位或順序變更時加一。 */
export const EXAM_CENTER_FORMAT = 1;
/** 補考開放時段預設 2 小時（教師可在開場時改）。 */
export const MAKEUP_WINDOW_DEFAULT = 2 * 3600;
export const MAKEUP_WINDOW_MIN = 10 * 60;
export const MAKEUP_WINDOW_MAX = 6 * 3600;
/** 收件匣只保留最近 30 天的補考，避免文件無限增長。 */
export const INBOX_KEEP_MS = 30 * 24 * 3600 * 1000;

export interface SummarySitting {
  examId: string;
  title: string;
  label: string;
  /** YYYY-MM-DD */
  date: string;
  startsAt: number;
  max: number;
  mode: 'platform' | 'zuvio';
}

/** 每位學生、每一場的一格。欄位名稱縮短以控制文件大小。 */
export interface SummaryCell {
  /** 分數 */
  s: number;
  /** 補考輪次（正式場沒有） */
  m?: number;
  /** 補考開始時間 */
  st?: number;
  /** 交卷時間 */
  t?: number;
  /** 全卷空白 */
  b?: 1;
  /** 教師標記〔不在場〕（未到場，成績不採計；原始分數仍保留於 s） */
  pa?: 1;
  /** 考完簽到狀態為待確認（分數仍採計，總表加註提醒） */
  pp?: 1;
}

export interface ClassSummary {
  classId: string;
  updatedAt: number;
  sittings: Record<string, SummarySitting>;
  cells: Record<string, Record<string, SummaryCell>>;
  /** 已指派、尚未結算的補考：學號 → 場次 → 輪次 */
  pending: Record<string, Record<string, number>>;
  /** 學號 → 姓名（重建時從名冊寫入；教師畫面才讀得到）。 */
  students?: Record<string, string>;
  /** 點名（重建時計算）：日期 → 當天所有點名節次都缺席的學號。有這個日期的鍵代表已查過。 */
  dayAbsent?: Record<string, string[]>;
}

export interface ResultRow {
  studentId: string;
  score: number;
  makeup?: number;
  startedAt?: number;
  submittedAt?: number;
  blankStart?: boolean;
}

export const emptySummary = (classId: string): ClassSummary => ({ classId, updatedAt: 0, sittings: {}, cells: {}, pending: {} });

function readSummary(raw: unknown, classId: string): ClassSummary {
  const x = (raw && typeof raw === 'object' ? raw : {}) as Partial<ClassSummary>;
  return {
    classId,
    updatedAt: typeof x.updatedAt === 'number' ? x.updatedAt : 0,
    sittings: { ...(x.sittings || {}) },
    cells: Object.fromEntries(Object.entries(x.cells || {}).map(([k, v]) => [k, { ...v }])),
    pending: Object.fromEntries(Object.entries(x.pending || {}).map(([k, v]) => [k, { ...v }])),
    ...(x.students ? { students: { ...x.students } } : {}),
    ...(x.dayAbsent ? { dayAbsent: { ...x.dayAbsent } } : {}),
  };
}

/** 以一場的最新成績取代該場所有格子，並清掉該場所有「補考中」（結算後該場已沒有進行中的補考輪）。 */
export function applySittingResults(
  raw: unknown,
  classId: string,
  sittingId: string,
  meta: SummarySitting,
  rows: ResultRow[],
  now: number,
  presence?: { absentIds?: Iterable<string>; pendingIds?: Iterable<string> },
): ClassSummary {
  const out = readSummary(raw, classId);
  out.sittings[sittingId] = meta;
  const absentSet = presence?.absentIds ? new Set(presence.absentIds) : null;
  const pendingSet = presence?.pendingIds ? new Set(presence.pendingIds) : null;
  for (const cells of Object.values(out.cells)) delete cells[sittingId];
  for (const [id, map] of Object.entries(out.pending)) {
    delete map[sittingId];
    if (!Object.keys(map).length) delete out.pending[id];
  }
  for (const row of rows) {
    const cell: SummaryCell = { s: row.score };
    if (row.makeup) {
      cell.m = row.makeup;
      if (row.startedAt) cell.st = row.startedAt;
    }
    if (row.submittedAt) cell.t = row.submittedAt;
    if (row.blankStart) cell.b = 1;
    if (absentSet?.has(row.studentId)) cell.pa = 1;
    else if (pendingSet?.has(row.studentId)) cell.pp = 1;
    (out.cells[row.studentId] ??= {})[sittingId] = cell;
  }
  out.updatedAt = now;
  return out;
}

/** 只更新總表中該場各學生的不在場／待確認旗標（不重寫成績與其他場次）。 */
export function applySittingPresence(
  raw: unknown,
  classId: string,
  sittingId: string,
  presence: { absentIds: Iterable<string>; pendingIds: Iterable<string>; actualDate?: string; openedAt?: number },
  now: number,
): ClassSummary | null {
  const out = readSummary(raw, classId);
  const meta = out.sittings[sittingId];
  if (!meta) return null;
  const absentSet = new Set(presence.absentIds);
  const pendingSet = new Set(presence.pendingIds);
  for (const [studentId, cells] of Object.entries(out.cells)) {
    const cell = cells[sittingId];
    if (!cell) continue;
    const next: SummaryCell = { ...cell };
    delete next.pa;
    delete next.pp;
    if (absentSet.has(studentId)) next.pa = 1;
    else if (pendingSet.has(studentId)) next.pp = 1;
    cells[sittingId] = next;
  }
  if (meta.mode === 'platform' && presence.actualDate) {
    out.sittings[sittingId] = {
      ...meta,
      date: presence.actualDate,
      ...(presence.openedAt && !meta.startsAt ? { startsAt: presence.openedAt } : {}),
    };
  }
  out.updatedAt = now;
  return out;
}

/** 場次被刪除或成績被清除時，從摘要拿掉整場（含補考中）。 */
export function removeSitting(raw: unknown, classId: string, sittingId: string, now: number): ClassSummary {
  const out = readSummary(raw, classId);
  delete out.sittings[sittingId];
  for (const cells of Object.values(out.cells)) delete cells[sittingId];
  for (const [id, map] of Object.entries(out.pending)) {
    delete map[sittingId];
    if (!Object.keys(map).length) delete out.pending[id];
  }
  out.updatedAt = now;
  return out;
}

export function markPending(raw: unknown, classId: string, sittingId: string, ids: string[], round: number, now: number) {
  const out = readSummary(raw, classId);
  for (const id of ids) (out.pending[id] ??= {})[sittingId] = round;
  out.updatedAt = now;
  return out;
}

export type CellView =
  | { kind: 'done'; score: number; blank: boolean; pendingSignin?: boolean }
  | { kind: 'makeup'; score: number; round: number; submittedAt?: number; startedAt?: number; blank: boolean; pendingSignin?: boolean }
  | { kind: 'presence_absent'; rawScore: number; blank: boolean }
  | { kind: 'pending'; round: number }
  | { kind: 'absent' };

export function cellView(summary: ClassSummary, studentId: string, sittingId: string): CellView {
  const pending = summary.pending[studentId]?.[sittingId];
  if (pending) return { kind: 'pending', round: pending };
  const cell = summary.cells[studentId]?.[sittingId];
  if (!cell) return { kind: 'absent' };
  if (cell.pa) return { kind: 'presence_absent', rawScore: cell.s, blank: !!cell.b };
  if (cell.m) {
    return {
      kind: 'makeup',
      score: cell.s,
      round: cell.m,
      submittedAt: cell.t,
      startedAt: cell.st,
      blank: !!cell.b,
      ...(cell.pp ? { pendingSignin: true } : {}),
    };
  }
  return { kind: 'done', score: cell.s, blank: !!cell.b, ...(cell.pp ? { pendingSignin: true } : {}) };
}

export function orderedSittings(summary: ClassSummary) {
  return Object.entries(summary.sittings)
    .sort(([a, x], [b, y]) => x.startsAt - y.startsAt || x.date.localeCompare(y.date) || a.localeCompare(b))
    .map(([id, meta]) => ({ id, ...meta }));
}

/** 當天每一節點名都缺席（只有點名節次全部缺席才算）。 */
export function absentAllDay(records: { studentId: string; status: string }[][]): string[] {
  if (!records.length) return [];
  const seen = new Map<string, number>();
  for (const rows of records) for (const r of rows) if (r.status === 'absent') seen.set(r.studentId, (seen.get(r.studentId) || 0) + 1);
  return [...seen].filter(([, n]) => n === records.length).map(([id]) => id).sort();
}

/** 一位學生缺考（沒有成績、也不在補考中）的場次數。 */
export function absentCount(summary: ClassSummary, studentId: string) {
  return orderedSittings(summary).filter((s) => cellView(summary, studentId, s.id).kind === 'absent').length;
}

/** 補考收件匣（學生端「我的補考」）。以學生 Email 為文件鍵，學生只能讀自己的。 */
export interface InboxItem {
  examId: string;
  title: string;
  label: string;
  round: number;
  /** 補考開放時段結束（毫秒）；之後不能再按開始。 */
  deadline: number;
  baseSeconds: number;
  at: number;
}
export interface QuizInbox { items: Record<string, InboxItem> }

export function mergeInbox(raw: unknown, sittingId: string, item: InboxItem, now: number): QuizInbox {
  const items = { ...((raw as QuizInbox | undefined)?.items || {}) };
  for (const [id, row] of Object.entries(items)) if (!row || now - row.at > INBOX_KEEP_MS) delete items[id];
  items[sittingId] = item;
  return { items };
}

/** 學生首頁要顯示的補考：開放時段還沒結束的。 */
export function openInboxItems(inbox: QuizInbox | null | undefined, now: number) {
  return Object.entries(inbox?.items || {})
    .filter(([, row]) => row && row.deadline > now)
    .sort(([, a], [, b]) => a.deadline - b.deadline)
    .map(([sittingId, row]) => ({ sittingId, ...row }));
}

// ---------- 班級匯出 ----------

export interface ExportSitting {
  id: string;
  examId: string;
  title: string;
  label: string;
  date: string;
  mode: 'platform' | 'zuvio';
  max: number;
  /** 題目順序（考卷原順序）與正解、次單元名稱 */
  items: { questionId: string; answer: string; unit: string }[];
}
export interface ExportResult {
  sittingId: string;
  studentId: string;
  score: number;
  correct: number;
  answers: Record<string, string>;
  makeup?: number;
  startedAt?: number;
  submittedAt?: number;
  extendedSeconds?: number;
  blankStart?: boolean;
  leaves?: number;
  multiWindow?: number;
  /** 原始分數（即使教師標〔不在場〕仍保留）。 */
  rawScore?: number;
  /** 教師標記〔不在場〕，採計分數留空並註明未到場。 */
  presenceAbsent?: boolean;
  /** 簽到比對結果（已簽到／考完才簽到／待確認／沒有點名紀錄）。 */
  signinStatus?: string;
  /** 教師在場確認（在場／不在場）。 */
  presenceMark?: string;
  /** 教師備註（只出現在教師匯出檔）。 */
  presenceNote?: string;
}
export interface ExportPayload {
  courseId: string;
  classId: string;
  className: string;
  students: { studentId: string; name: string }[];
  sittings: ExportSitting[];
  results: ExportResult[];
  analysis?: Record<string, { rows: (string | number)[][] }>;
}
export type ExportSheetKey = 'summary' | 'detail' | 'answers' | 'analysis';
export const EXPORT_SHEETS: { key: ExportSheetKey; name: string; defaultOn: boolean }[] = [
  { key: 'summary', name: '成績總表', defaultOn: true },
  { key: 'detail', name: '成績明細', defaultOn: true },
  { key: 'answers', name: '作答明細', defaultOn: true },
  { key: 'analysis', name: '試題分析', defaultOn: false },
];

const FORMULA = /^[=+\-@\t\r]/;
/** 文字欄防公式注入；學號等以文字輸出，保留開頭 0。 */
export function textCell(value: unknown) {
  const s = value == null ? '' : String(value);
  return FORMULA.test(s) ? "'" + s : s;
}

export function formatTime(ms: number | undefined, tz = 'Asia/Taipei') {
  if (!ms) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour') === '24' ? '00' : get('hour')}:${get('minute')}:${get('second')}`;
}

type Matrix = (string | number)[][];

export function buildExportSheets(data: ExportPayload, keys: ExportSheetKey[], exportedAt: number) {
  const sittings = [...data.sittings];
  const byKey = new Map(data.results.map((r) => [r.sittingId + '\u0000' + r.studentId, r]));
  const at = formatTime(exportedAt);
  const sheets: { name: string; rows: Matrix }[] = [];
  const meta = (s: ExportSitting) => `${s.date} ${s.title}（${s.label}）`;
  if (keys.includes('summary')) {
    const rows: Matrix = [[
      '格式版本', '課程代碼', '班級', '學號', '姓名',
      ...sittings.flatMap((s) => [meta(s) + ' 分數', meta(s) + ' 補考']),
      '平均', '缺考次數', '匯出時間',
      '未到場次數',
      ...sittings.flatMap((s) => [
        meta(s) + ' 原始分數',
        meta(s) + ' 簽到',
        meta(s) + ' 在場確認',
        meta(s) + ' 備註',
      ]),
    ]];
    for (const st of data.students) {
      const scores: number[] = [];
      let absent = 0;
      let presenceAbsentCount = 0;
      const cells = sittings.flatMap((s) => {
        const r = byKey.get(s.id + '\u0000' + st.studentId);
        if (!r) { absent++; return ['缺考', '']; }
        if (r.presenceAbsent) { presenceAbsentCount++; return ['', '未到場']; }
        scores.push(r.score);
        return [r.score, r.makeup ? '是' : ''];
      });
      const extraCells = sittings.flatMap((s) => {
        const r = byKey.get(s.id + '\u0000' + st.studentId);
        if (!r) return ['', '', '', ''];
        const raw = typeof r.rawScore === 'number' ? r.rawScore : r.score;
        return [
          raw,
          textCell(r.signinStatus || ''),
          textCell(r.presenceMark || ''),
          textCell(r.presenceNote || ''),
        ];
      });
      const avg = scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 100) / 100 : '';
      rows.push([
        EXAM_CENTER_FORMAT, textCell(data.courseId), textCell(data.className), textCell(st.studentId), textCell(st.name),
        ...cells, avg, absent, at, presenceAbsentCount, ...extraCells,
      ]);
    }
    sheets.push({ name: '成績總表', rows });
  }
  if (keys.includes('detail')) {
    const rows: Matrix = [[
      '格式版本', '課程代碼', '班級', '學號', '姓名', '場次ID', '日期', '考卷名稱', '場次名稱', '來源', '分數', '滿分', '答對題數',
      '補考', '補考輪次', '補考開始', '交卷時間', '延長秒數', '切出畫面次數', '多視窗次數', '全卷空白', '匯出時間',
      '原始分數', '狀態', '簽到', '在場確認', '備註',
    ]];
    for (const st of data.students) for (const s of sittings) {
      const r = byKey.get(s.id + '\u0000' + st.studentId);
      const base = [EXAM_CENTER_FORMAT, textCell(data.courseId), textCell(data.className), textCell(st.studentId), textCell(st.name),
        s.id, s.date, textCell(s.title), textCell(s.label), s.mode === 'platform' ? '平台' : 'Zuvio'];
      if (!r) {
        rows.push([...base, '缺考', s.max, '', '', '', '', '', '', '', '', '', at, '', '缺考', '', '', '']);
        continue;
      }
      const raw = typeof r.rawScore === 'number' ? r.rawScore : r.score;
      const countedScore = r.presenceAbsent ? '' : r.score;
      const countedCorrect = r.presenceAbsent ? '' : r.correct;
      rows.push([
        ...base, countedScore, s.max, countedCorrect, r.makeup ? '是' : '否', r.makeup || '',
        r.makeup ? formatTime(r.startedAt) : '', formatTime(r.submittedAt), r.extendedSeconds || 0,
        r.leaves ?? '', r.multiWindow ?? '', r.blankStart ? '是' : '', at,
        raw, r.presenceAbsent ? '未到場' : '', textCell(r.signinStatus || ''),
        textCell(r.presenceMark || ''), textCell(r.presenceNote || ''),
      ]);
    }
    sheets.push({ name: '成績明細', rows });
  }
  if (keys.includes('answers')) {
    const rows: Matrix = [['格式版本', '學號', '姓名', '場次ID', '日期', '考卷名稱', '題號', '題目ID', '所選', '正解', '對錯', '次單元']];
    for (const st of data.students) for (const s of sittings) {
      const r = byKey.get(s.id + '\u0000' + st.studentId);
      if (!r) continue;
      s.items.forEach((item, i) => {
        const chosen = r.answers?.[item.questionId] || '';
        rows.push([EXAM_CENTER_FORMAT, textCell(st.studentId), textCell(st.name), s.id, s.date, textCell(s.title), i + 1,
          textCell(item.questionId), textCell(chosen), textCell(item.answer), chosen ? (chosen === item.answer ? '對' : '錯') : '未答', textCell(item.unit)]);
      });
    }
    sheets.push({ name: '作答明細', rows });
  }
  if (keys.includes('analysis')) {
    const rows: Matrix = [['格式版本', '場次ID', '日期', '考卷名稱']];
    let header = false;
    for (const s of sittings) {
      const a = data.analysis?.[s.id];
      if (!a?.rows.length) continue;
      if (!header) { rows[0] = [...rows[0], ...a.rows[0]]; header = true; }
      for (const r of a.rows.slice(1)) rows.push([EXAM_CENTER_FORMAT, s.id, s.date, textCell(s.title), ...r.map((x) => (typeof x === 'number' ? x : textCell(x)))]);
    }
    sheets.push({ name: '試題分析', rows });
  }
  return sheets;
}

export function exportFileName(courseId: string, classId: string, named: boolean, now: number) {
  const day = formatTime(now).slice(0, 10).replaceAll('-', '');
  const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]/gu, '_');
  return `${safe(courseId)}_${safe(classId)}_試務匯出_${day}${named ? '_含個資' : ''}.xlsx`;
}
