// 學生開啟平台的紀錄（完成度看板第三階段）。每位學生一份文件，學生端讀不到；不更新成績進度。
import { HttpsError } from 'firebase-functions/v2/https';
import { Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { onCall } from './callable';
import { statsRoster } from './statsRoster';
import { dayStart, taipeiDay } from '../../shared/usageStats';
import {
  RESEND_MS, USAGE_MAX_BYTES, USAGE_WARN_BYTES, addOpen, deviceCode, recentDays, usageSummary,
  type ClassUsage, type StudentUsage, type UsageDetail,
} from '../../shared/studentUsage';

const DAY = 86400000;
export const DETAIL_DAYS = 28;
const DETAIL_ATTEMPTS = 1000;
const fail = (message: string): never => { throw new HttpsError('invalid-argument', message); };

export function createStudentUsageHandlers(
  db: Firestore,
  /** 學生用的權限檢查可用短期快取。 */
  access: (req: any, id: string, teacher?: boolean, cached?: boolean) => Promise<any>,
  rosterQuery: (id: string, c: any) => Query,
  options: any,
) {
  const collection = (cid: string) => db.collection(`courses/${cid}/studentUsage`);
  /** 本課程最早的一筆就是起算日；1 讀，不另外存設定。 */
  const startedAt = async (cid: string) =>
    ((await collection(cid).orderBy('firstAt').limit(1).get()).docs[0]?.data().firstAt as number | undefined) ?? null;

  return {
    recordPlatformOpen: onCall('recordPlatformOpen', options, async (req) => {
      const { courseId, eventId, elapsed } = req.data || {};
      if (typeof eventId !== 'string' || !/^[\w-]{16,64}$/.test(eventId)) fail('開啟紀錄格式錯誤');
      const { p } = await access(req, courseId, false, true);
      if (p.teacher) return { recorded: false };
      // 重送時學生端附上距離開啟過了多久，跨過午夜仍算在原本那天。
      const late = Number.isFinite(elapsed) && elapsed > 0 ? Number(elapsed) : 0;
      if (late > RESEND_MS) return { recorded: false };
      const now = Date.now(), ref = collection(courseId).doc(p.uid);
      const recorded = await db.runTransaction(async (tx) => {
        const next = addOpen((await tx.get(ref)).data() as StudentUsage | undefined, {
          uid: p.uid, classId: p.classId, eventId, device: deviceCode(req.data.device), at: now - late,
        }, now);
        if (!next) return false;
        const bytes = Buffer.byteLength(JSON.stringify(next));
        if (bytes > USAGE_WARN_BYTES) console.warn('studentUsage.size', JSON.stringify({ bytes }));
        if (bytes > USAGE_MAX_BYTES) return false;
        tx.set(ref, next);
        return true;
      });
      return { recorded };
    }),

    /** 班級近七天摘要：每名學生 1 讀，另加起算日 1 讀。 */
    getClassPlatformUsage: onCall('getClassPlatformUsage', options, async (req): Promise<ClassUsage> => {
      const { courseId, classId } = req.data || {};
      const { c } = await access(req, courseId, true);
      if (!c.published?.classIds.includes(classId)) fail('班級不存在');
      const roster = await statsRoster(db, rosterQuery, courseId, c, classId);
      const uids = [...new Set(Object.values(roster.emailToUid || {}) as string[])];
      const [started, docs] = await Promise.all([
        startedAt(courseId),
        uids.length ? db.getAll(...uids.map((uid) => collection(courseId).doc(uid))) : [],
      ]);
      const now = Date.now(), students: ClassUsage['students'] = {};
      for (const d of docs) {
        const summary = usageSummary(d.data() as StudentUsage | undefined, now);
        if (summary) students[d.id] = summary;
      }
      return { now, startedAt: started, students };
    }),

    /** 一位學生逐日的開啟次數與作答題數，一次四週，可往前看整學期。 */
    getStudentPlatformUsage: onCall('getStudentPlatformUsage', options, async (req): Promise<UsageDetail> => {
      const { courseId, classId, uid, until } = req.data || {};
      const { c } = await access(req, courseId, true);
      if (!c.published?.classIds.includes(classId)) fail('班級不存在');
      if (typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid)) fail('學生格式錯誤');
      const now = Date.now(), today = taipeiDay(now);
      if (until !== undefined && (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || !Number.isFinite(dayStart(until)) || until > today)) fail('日期格式錯誤');
      const last = dayStart(until ?? today), dates = recentDays(last, DETAIL_DAYS), from = dayStart(dates[0]);
      const attempts = db.collection(`courses/${courseId}/attempts`)
        .where('classId', '==', classId).where('uid', '==', uid);
      const [started, doc, rows, older] = await Promise.all([
        startedAt(courseId),
        collection(courseId).doc(uid).get(),
        attempts.where('receivedAt', '>=', Timestamp.fromMillis(from)).where('receivedAt', '<', Timestamp.fromMillis(last + DAY))
          .orderBy('receivedAt', 'desc').select('answers', 'receivedAt').limit(DETAIL_ATTEMPTS + 1).get(),
        attempts.where('receivedAt', '<', Timestamp.fromMillis(from)).orderBy('receivedAt', 'desc').select('receivedAt').limit(1).get(),
      ]);
      const usage = doc.data() as StudentUsage | undefined, answered = new Map<string, number>();
      for (const d of rows.docs.slice(0, DETAIL_ATTEMPTS)) {
        const a = d.data(), date = taipeiDay(a.receivedAt.toMillis());
        answered.set(date, (answered.get(date) || 0) + (Array.isArray(a.answers) ? a.answers.length : 0));
      }
      const firstDay = started === null ? null : taipeiDay(started);
      return {
        startedAt: started,
        days: dates.map((date) => ({
          date,
          opens: firstDay === null || date < firstDay ? null : usage?.days?.[date]?.count || 0,
          answered: answered.get(date) || 0,
        })),
        devices: usageSummary(usage, now)?.devices || {},
        earlier: older.size || Object.keys(usage?.days || {}).some((date) => date < dates[0]) ? taipeiDay(from - DAY) : null,
        truncated: rows.size > DETAIL_ATTEMPTS,
      };
    }),
  };
}
