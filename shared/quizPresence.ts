/**
 * 小考考完簽到與不在場警示（#108，1.23.0）共用的純函式與型別。
 * 規格：docs/planning/QUIZ_POST_EXAM_SIGNIN_SPEC_2026-12-31.md
 */
import { taipeiDate, type AttendanceRecord, type AttendanceSession } from './attendance';

export const PRESENCE_WINDOW_MS = 60 * 60_000;
export const PRESENCE_MATCH_TIMEOUT_MS = 8_000;
export const PRESENCE_COMPUTING_TIMEOUT_MS = 30_000;
export const PRESENCE_NO_ATTENDANCE_WAIT_MS = 10 * 60_000;
export const PRESENCE_NOTE_MAX = 200;
export const PRESENCE_AUTO_ABSENT_NOTE = '教師現場點名未到';
export const PRESENCE_SUMMARY_NAME_LIMIT = 5;

export type QuizPresenceMatchStatus = 'signed' | 'late_signed' | 'pending' | 'no_attendance';
export type QuizPresenceMark = 'present' | 'absent';
export type QuizPresenceSittingStatus = 'computing' | 'no_attendance' | 'matched' | 'failed';
export type QuizPresenceStudentBlock = 'computing' | 'waiting_signin' | 'signed_waiting_close' | 'pending' | 'absent' | null;

export const PRESENCE_LABELS: Record<QuizPresenceMatchStatus, string> = {
  signed: '已簽到',
  late_signed: '考完才簽到',
  pending: '待確認',
  no_attendance: '沒有點名紀錄',
};

export const PRESENCE_MARK_LABELS: Record<QuizPresenceMark, string> = {
  present: '在場',
  absent: '不在場',
};

export const PRESENCE_STUDENT_MESSAGES: Record<Exclude<QuizPresenceStudentBlock, null>, string> = {
  computing: '成績整理中',
  waiting_signin: '請等老師開放簽到',
  signed_waiting_close: '已簽到，點名結束後顯示成績',
  pending: '尚未簽到，完成簽到後顯示成績。人在教室但無法簽到，請找老師。',
  absent: '未到場考試，成績不採計。有疑問請洽老師。',
};

/** 存在平台小考控制文件 `platformQuizzes/{sittingId}.presence` 的精簡投影（學生不可直接讀）。 */
export interface QuizPresenceControl {
  status: QuizPresenceSittingStatus;
  /** 上線前舊場次（補比對）：待確認／整理中／等待開放都不遮成績，只有教師標〔不在場〕才遮。 */
  legacy?: boolean;
  /** 收卷時間（用於 30 秒逾時與 10 分鐘無點名逾時）。 */
  closedAt: number;
  /** round 0 實際開放與收卷時間、60 分鐘比對範圍（首次比對後凍結，不隨補考覆寫）。 */
  openedAt?: number;
  actualClosedAt?: number;
  windowStart?: number;
  windowEnd?: number;
  dismissed?: boolean;
  /** 待確認且尚未被教師標記的學號。 */
  pendingIds?: string[];
  /** 教師標記〔不在場〕（成績不採計）的學號。 */
  absentIds: string[];
  /** 教師標記〔在場〕（含取消不採計）的學號。 */
  presentIds?: string[];
}

/** 存在考卷 `zuvioExams/{examId}.sittings[].presence` 的清單摘要（清單不讀明細）。 */
export interface QuizPresenceSummary {
  status: QuizPresenceSittingStatus;
  legacy?: boolean;
  pendingCount: number;
  absentCount: number;
  responderCount?: number;
  pendingPreview: { studentId: string; name: string; startedAt: number }[];
  absentPreview: { studentId: string; name: string; note?: string }[];
  openedAt: number;
  actualClosedAt: number;
  actualDate: string;
  dismissed?: boolean;
  /** 採計的點名中，有任一節在收卷後才開始或再開放（startedAt / reopenedAt ≥ 收卷時間）。 */
  postExamSignin?: boolean;
  attendanceSessionIds: string[];
  checkedAt: number;
}

export interface QuizPresenceRow {
  studentId: string;
  name: string;
  startedAt: number;
  submittedAt?: number;
  result: QuizPresenceMatchStatus;
  signedAt?: number;
  attendanceSessionId?: string;
  /** 已標〔不在場〕後學生才完成簽到（補簽／考完才簽到），保留標記並提示教師判斷。 */
  lateSignedAfterMark?: boolean;
  mark?: QuizPresenceMark;
  note?: string;
  /** 備註是否仍為系統自動填入的「教師現場點名未到」（取消不採計時只清自動備註）。 */
  noteAuto?: boolean;
  markedAt?: number;
  markedBy?: string;
}

/** 存在 `platformQuizzes/{sittingId}/presence/current` 的明細（學生不可讀）。 */
export interface QuizPresenceDetail {
  sittingId: string;
  examId: string;
  classId: string;
  status: 'no_attendance' | 'matched';
  legacy: boolean;
  openedAt: number;
  closedAt: number;
  windowStart: number;
  windowEnd: number;
  attendanceSessionIds: string[];
  rows: Record<string, QuizPresenceRow>;
  checkedAt: number;
  /** 本次比對開始的單調時間戳（用來防止晚到的比對結果蓋掉較新的比對）。 */
  matchStartedAt?: number;
  dismissed?: boolean;
  dismissedAt?: number;
  /** 採計的點名中，有任一節在收卷後才開始或再開放（不寫進 control，避免影響無點名逾時邏輯）。 */
  postExamSignin?: boolean;
}

export interface PresenceResponder {
  studentId: string;
  name: string;
  startedAt: number;
  submittedAt?: number;
}

export interface PresenceWindow {
  openedAt: number;
  closedAt: number;
  windowStart: number;
  windowEnd: number;
}

export function buildPresenceWindow(openedAt: number, closedAt: number): PresenceWindow {
  const safeClose = Math.max(openedAt, closedAt);
  return {
    openedAt,
    closedAt: safeClose,
    windowStart: openedAt - PRESENCE_WINDOW_MS,
    windowEnd: safeClose + PRESENCE_WINDOW_MS,
  };
}

/** 實際開考日（Asia/Taipei YYYY-MM-DD）；還沒開考時回退場次建立日。 */
export function actualExamDate(startsAt?: number, fallbackDate = ''): string {
  if (typeof startsAt === 'number' && Number.isFinite(startsAt) && startsAt > 0) {
    return taipeiDate(startsAt);
  }
  return fallbackDate || '';
}

/** 點名節次的有效時段（含再開放與補建）。 */
export function attendanceInterval(
  s: Pick<AttendanceSession, 'startedAt' | 'endsAt' | 'closedAt' | 'reopenedAt'>,
): { start: number; end: number } {
  const starts = [s.startedAt, s.reopenedAt].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
  );
  const start = starts.length ? Math.min(...starts) : 0;
  const ends = [s.closedAt, s.endsAt, s.reopenedAt, start].filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0,
  );
  const end = ends.length ? Math.max(...ends) : start;
  return { start, end };
}

export function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number) {
  return aStart <= bEnd && aEnd >= bStart;
}

const DAY_MS = 86_400_000;
/** 範圍涵蓋的所有台北日期 YYYY-MM-DD（供查詢點名使用，跨午夜也完整涵蓋）。 */
export function datesBetweenTaipei(startMs: number, endMs: number): string[] {
  const first = taipeiDate(startMs);
  const last = taipeiDate(Math.max(startMs, endMs));
  if (first === last) return [first];
  const out: string[] = [];
  let cursor = Date.parse(first + 'T00:00:00Z');
  const limit = Date.parse(last + 'T00:00:00Z');
  while (cursor <= limit && out.length < 30) {
    const d = new Date(cursor);
    out.push(d.toISOString().slice(0, 10));
    cursor += DAY_MS;
  }
  return out;
}

export function projectPresence(
  detail: QuizPresenceDetail,
): { control: QuizPresenceControl; summary: QuizPresenceSummary } {
  const allRows = Object.values(detail.rows);
  const pendingRows = allRows
    .filter((row) => row.result === 'pending' && !row.mark)
    .sort((a, b) => a.startedAt - b.startedAt || a.studentId.localeCompare(b.studentId));
  const absentRows = allRows
    .filter((row) => row.mark === 'absent')
    .sort((a, b) => a.startedAt - b.startedAt || a.studentId.localeCompare(b.studentId));
  const presentIds = allRows
    .filter((row) => row.mark === 'present')
    .map((row) => row.studentId)
    .sort();
  const pendingIds = pendingRows.map((row) => row.studentId);
  const absentIds = absentRows.map((row) => row.studentId);

  const control: QuizPresenceControl = {
    status: detail.status,
    ...(detail.legacy ? { legacy: true } : {}),
    closedAt: detail.closedAt,
    openedAt: detail.openedAt,
    actualClosedAt: detail.closedAt,
    windowStart: detail.windowStart,
    windowEnd: detail.windowEnd,
    ...(detail.dismissed ? { dismissed: true } : {}),
    pendingIds,
    absentIds,
    ...(presentIds.length ? { presentIds } : {}),
  };

  const summary: QuizPresenceSummary = {
    status: detail.status,
    ...(detail.legacy ? { legacy: true } : {}),
    pendingCount: pendingRows.length,
    absentCount: absentRows.length,
    responderCount: allRows.length,
    pendingPreview: pendingRows.slice(0, PRESENCE_SUMMARY_NAME_LIMIT).map((row) => ({
      studentId: row.studentId,
      name: row.name,
      startedAt: row.startedAt,
    })),
    absentPreview: absentRows.slice(0, PRESENCE_SUMMARY_NAME_LIMIT).map((row) => ({
      studentId: row.studentId,
      name: row.name,
      ...(row.note ? { note: row.note } : {}),
    })),
    openedAt: detail.openedAt,
    actualClosedAt: detail.closedAt,
    actualDate: actualExamDate(detail.openedAt),
    ...(detail.dismissed ? { dismissed: true } : {}),
    ...(detail.postExamSignin ? { postExamSignin: true } : {}),
    attendanceSessionIds: [...detail.attendanceSessionIds],
    checkedAt: detail.checkedAt,
  };

  return { control, summary };
}

/**
 * 核心純函式：比對 round 0 作答者與範圍內正式點名紀錄。
 * 重算時保留教師的標記與備註；已標不在場者後來補簽，只加註 lateSignedAfterMark。
 */
export function computePresenceMatch(params: {
  sittingId: string;
  examId: string;
  classId: string;
  window: PresenceWindow;
  legacy: boolean;
  responders: PresenceResponder[];
  attendance: { session: AttendanceSession; records: AttendanceRecord[] }[];
  existing?: Partial<QuizPresenceDetail>;
  dismissed?: boolean;
  now: number;
}): { detail: QuizPresenceDetail; control: QuizPresenceControl; summary: QuizPresenceSummary } {
  const { sittingId, examId, classId, window: win, legacy, responders, attendance, existing, now } = params;
  const overlapping = attendance
    .filter(({ session }) => {
      if (session.kind !== 'roll' || session.deletedAt) return false;
      if (!(session.classIds || []).includes(classId)) return false;
      const iv = attendanceInterval(session);
      return iv.start > 0 && intervalsOverlap(iv.start, iv.end, win.windowStart, win.windowEnd);
    })
    .sort((a, b) => attendanceInterval(a.session).start - attendanceInterval(b.session).start || a.session.id.localeCompare(b.session.id));

  const sessionIds = overlapping.map(({ session }) => session.id);
  const postExamSignin = overlapping.some(
    ({ session }) =>
      (typeof session.startedAt === 'number' && session.startedAt >= win.closedAt) ||
      (typeof session.reopenedAt === 'number' && session.reopenedAt >= win.closedAt),
  );
  const status: 'no_attendance' | 'matched' = sessionIds.length ? 'matched' : 'no_attendance';
  const prevRows = existing?.rows || {};

  // 先依學號索引範圍內所有出席紀錄，避免 O(學生 × 點名 × 紀錄)。
  const presentByStudent = new Map<string, { sessionId: string; record: AttendanceRecord }[]>();
  for (const { session, records } of overlapping) {
    for (const r of records) {
      if (r.classId && r.classId !== classId) continue;
      if (r.status !== 'present') continue;
      if (!r.studentId) continue;
      const list = presentByStudent.get(r.studentId);
      if (list) list.push({ sessionId: session.id, record: r });
      else presentByStudent.set(r.studentId, [{ sessionId: session.id, record: r }]);
    }
  }

  const rows: Record<string, QuizPresenceRow> = {};
  for (const responder of responders) {
    const prev = prevRows[responder.studentId];
    let result: QuizPresenceMatchStatus;
    let signedAt: number | undefined;
    let attendanceSessionId: string | undefined;

    if (status === 'no_attendance') {
      result = 'no_attendance';
    } else {
      const hits = presentByStudent.get(responder.studentId) || [];
      if (!hits.length) {
        result = 'pending';
      } else {
        // 收卷前簽到或教師手動改為出席（via === 'teacher' 或無 signedAt）→ 已簽到
        const onTimeHits = hits.filter(
          ({ record }) =>
            record.via === 'teacher' ||
            !record.signedAt ||
            record.signedAt <= win.closedAt,
        );
        if (onTimeHits.length) {
          result = 'signed';
          const withTime = onTimeHits
            .filter((h) => typeof h.record.signedAt === 'number' && h.record.signedAt > 0)
            .sort((a, b) => a.record.signedAt! - b.record.signedAt!);
          const chosen = withTime[0] || onTimeHits[0];
          if (chosen.record.signedAt) signedAt = chosen.record.signedAt;
          attendanceSessionId = chosen.sessionId;
        } else {
          result = 'late_signed';
          const sorted = [...hits].sort((a, b) => (a.record.signedAt || 0) - (b.record.signedAt || 0));
          signedAt = sorted[0].record.signedAt;
          attendanceSessionId = sorted[0].sessionId;
        }
      }
    }

    const row: QuizPresenceRow = {
      studentId: responder.studentId,
      name: responder.name || prev?.name || responder.studentId,
      startedAt: responder.startedAt,
      ...(responder.submittedAt ? { submittedAt: responder.submittedAt } : {}),
      result,
      ...(signedAt ? { signedAt } : {}),
      ...(attendanceSessionId ? { attendanceSessionId } : {}),
    };

    if (prev?.mark) {
      row.mark = prev.mark;
      if (prev.markedAt) row.markedAt = prev.markedAt;
      if (prev.markedBy) row.markedBy = prev.markedBy;
    }
    if (prev?.note !== undefined && prev.note !== '') {
      row.note = prev.note;
      if (prev.noteAuto) row.noteAuto = true;
    }
    if (row.mark === 'absent' && result === 'late_signed') {
      row.lateSignedAfterMark = true;
    }
    rows[responder.studentId] = row;
  }

  const dismissed = params.dismissed === true || existing?.dismissed === true;
  const detail: QuizPresenceDetail = {
    sittingId,
    examId,
    classId,
    status,
    legacy,
    openedAt: win.openedAt,
    closedAt: win.closedAt,
    windowStart: win.windowStart,
    windowEnd: win.windowEnd,
    attendanceSessionIds: sessionIds,
    rows,
    checkedAt: now,
    ...(dismissed ? { dismissed: true } : {}),
    ...(existing?.dismissedAt ? { dismissedAt: existing.dismissedAt } : {}),
    ...(postExamSignin ? { postExamSignin: true } : {}),
  };

  return { detail, ...projectPresence(detail) };
}

/**
 * 學生端是否應遮蔽本場分數與詳解。
 * - 只套用在開啟點名功能的課程、正式輪（round === 0）。
 * - 舊場次（legacy）待確認不遮成績，只有教師按〔不在場〕才遮。
 * - 逾時安全網：整理中超過 30 秒、無點名超過 10 分鐘、比對失敗 → 照常顯示成績。
 */
export function presenceStudentBlock(
  presence: QuizPresenceControl | undefined,
  sessionRound: number,
  studentId: string,
  ctx: { attendanceEnabled: boolean; now: number },
): QuizPresenceStudentBlock {
  if (sessionRound !== 0 || !presence) return null;
  // 已標〔不在場〕者，不論點名功能是否開啟都維持不顯示；只有教師取消才恢復。
  if (presence.absentIds?.includes(studentId)) return 'absent';
  if (!ctx.attendanceEnabled) return null;
  if (presence.presentIds?.includes(studentId)) return null;
  if (presence.legacy) return null;
  if (presence.status === 'failed') return null;
  if (presence.status === 'computing') {
    return ctx.now < presence.closedAt + PRESENCE_COMPUTING_TIMEOUT_MS ? 'computing' : null;
  }
  if (presence.status === 'no_attendance') {
    return !presence.dismissed && ctx.now < presence.closedAt + PRESENCE_NO_ATTENDANCE_WAIT_MS
      ? 'waiting_signin'
      : null;
  }
  if (presence.status === 'matched') {
    return presence.pendingIds?.includes(studentId) ? 'pending' : null;
  }
  return null;
}

/**
 * 套用教師在單場頁的標記與／或備註（純函式）。
 * - mark === 'absent'：若無備註且未帶 note，自動填「教師現場點名未到」（noteAuto=true）；已有備註不覆蓋。
 * - mark === 'present'（含取消不採計）：若 noteAuto===true 且未帶 note，一併清除自動備註；自寫備註保留。
 * - 有傳入 note 字串時視為教師明確修改，noteAuto 設為 false。
 */
export function applyPresenceMark(
  prev: QuizPresenceRow,
  input: { mark?: QuizPresenceMark; note?: string },
  byUid: string,
  now: number,
): { next: QuizPresenceRow; changed: boolean } {
  const next: QuizPresenceRow = { ...prev };
  let changed = false;

  if (input.mark !== undefined) {
    if (next.mark !== input.mark) {
      next.mark = input.mark;
      next.markedAt = now;
      next.markedBy = byUid;
      changed = true;
    } else if (!next.markedAt) {
      next.markedAt = now;
      next.markedBy = byUid;
    }
    if (input.mark === 'absent') {
      if (input.note === undefined && !next.note?.trim()) {
        next.note = PRESENCE_AUTO_ABSENT_NOTE;
        next.noteAuto = true;
        changed = true;
      }
      if (next.result === 'late_signed') next.lateSignedAfterMark = true;
    } else {
      // mark === 'present'
      delete next.lateSignedAfterMark;
      if (input.note === undefined && next.noteAuto === true) {
        delete next.note;
        delete next.noteAuto;
        changed = true;
      }
    }
  }

  if (input.note !== undefined) {
    const trimmed = input.note.trim();
    const curNote = prev.note || '';
    if (trimmed !== curNote) {
      changed = true;
      if (trimmed) {
        next.note = trimmed;
        next.noteAuto = false;
      } else {
        delete next.note;
        delete next.noteAuto;
      }
    }
  }

  return { next, changed };
}
