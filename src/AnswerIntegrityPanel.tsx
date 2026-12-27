import { useEffect, useState } from 'react';
import type { API } from './service';
import { isTestClass, type IntegrityStatsResponse, type IntegrityRow } from '../shared/answerIntegrity';
const seconds = (n: number | null) => (n === null ? '尚無資料' : `${Number(n.toFixed(1))} 秒`);
export function useStudentIntegrityStats(api: API, courseId: string, classId: string, uid: string) {
  const [data, setData] = useState<IntegrityStatsResponse | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    setData(null);
    setError('');
    setLoading(false);
    if (api.preview || !uid || isTestClass(classId)) return;
    let active = true;
    setLoading(true);
    api
      .call<IntegrityStatsResponse>('getAnswerIntegrityStats', { courseId, classId, uid })
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, courseId, classId, uid, retry]);
  return { data, error, loading, retry: () => setRetry((n) => n + 1) };
}
export function StudentIntegrityLine({ row }: { row: IntegrityRow | undefined }) {
  if (!row) return null;
  return (
    <div className="integrity-time-line">
      <span>
        平均每題 {seconds(row.average)} · 第一次作答平均每題 {seconds(row.firstAverage)}
        {row.leaveCount > 0
          ? ` · 離開畫面 ${row.leaveCount} 次（共 ${Number(row.leaveSeconds.toFixed(1))} 秒）`
          : ''}
      </span>
      {row.invalidCount > 0 && (
        <small>{row.invalidCount} 次作答未列入最高有效分數與達標，練習次數照計。</small>
      )}
    </div>
  );
}
