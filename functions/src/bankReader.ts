import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import type { Question } from '../../shared/model';

/** 讀單一凍結版題庫的 manifest 與 chunks（不讀 grading）。 */
export type BankRead =
  | { status: 'ok'; questions: Question[] }
  | { status: 'missing' | 'mismatch' | 'incomplete' };

export async function readBankQuestions(db: Firestore, courseId: string, unitId: string, version: string): Promise<BankRead> {
  const ref = db.doc(`banks/${courseId}_${unitId}_${version}`);
  const man = await ref.get();
  if (!man.exists) return { status: 'missing' };
  const m = man.data()!;
  if (m.unitId !== unitId || m.version !== version || (m.courseId !== undefined && m.courseId !== courseId)) return { status: 'mismatch' };
  const chunks = await Promise.all((m.chunks || []).map((c: string) => ref.collection('chunks').doc(c).get()));
  if (chunks.some((c: any) => !c.exists)) return { status: 'incomplete' };
  return { status: 'ok', questions: chunks.flatMap((c: any) => c.data()?.questions || []) };
}

/** 匯入卷情境圖片，與題目放在同一個私有題庫底下。 */
export const sceneImageRef = (db: Firestore, courseId: string, item: { unitId: string; version: string }, group: number) =>
  db.doc(`banks/${courseId}_${item.unitId}_${item.version}/images/${group}`);
export async function readSceneImage(db: Firestore, courseId: string, item: { unitId: string; version: string }, group: number): Promise<{ data: string }> {
  const data = (await sceneImageRef(db, courseId, item, group).get()).data()?.data;
  if (typeof data !== 'string') throw new HttpsError('not-found', '找不到這張圖片');
  return { data };
}
