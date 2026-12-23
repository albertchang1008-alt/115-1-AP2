import { HttpsError } from 'firebase-functions/v2/https';
import { Feature, featureEnabled, withoutDisabledActivities } from '../../shared/features';
import type { Course } from '../../shared/model';
export function requireFeature(c: any, feature: Feature) {
  if (!featureEnabled(c, feature)) throw new HttpsError('permission-denied', '此課程尚未開放此功能');
}
export function featureAccess(access: (req: any, id: string, teacher?: boolean) => Promise<any>, feature: Feature) {
  return async (req: any, id: string, teacher = false) => {
    const result = await access(req, id, teacher);
    requireFeature(result.c, feature);
    return result;
  };
}
/** 計算完成度用的已發布課程：依課程紀錄最上層的 features 去掉未開放的作業活動。不可用於編輯、保存或發布。 */
export function completionCourse(c: any): Course {
  return c.published && withoutDisabledActivities(c.published, c.features);
}
