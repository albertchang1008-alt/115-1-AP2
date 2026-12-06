import type { Firestore } from 'firebase-admin/firestore';
import { liveSignalPath, type LiveSignalKind } from '../../shared/liveSignals';

export function liveSignalRef(db: Firestore, courseId: string, kind: LiveSignalKind) {
  return db.doc(liveSignalPath(courseId, kind));
}

export function nextSignalPayload(
  prev: Record<string, any> | undefined,
  extra: Record<string, any> = {},
  now = Date.now(),
) {
  return {
    ...extra,
    version: (typeof prev?.version === 'number' ? prev.version : 0) + 1,
    updatedAt: now,
  };
}

/**
 * Write or update a live signal inside an active transaction.
 * Callers must read `ref` via `tx.get(ref)` before any transaction writes.
 */
export function writeSignalInTx(
  tx: any,
  ref: any,
  prevSnap: { exists?: boolean; data?: () => Record<string, any> | undefined } | undefined,
  extra: Record<string, any> = {},
  now = Date.now(),
) {
  const prev = prevSnap?.exists ? prevSnap.data?.() : undefined;
  const payload = nextSignalPayload(prev, extra, now);
  if (typeof tx.set === 'function') {
    tx.set(ref, payload);
  } else if (prevSnap?.exists) {
    tx.update(ref, payload);
  } else {
    tx.create(ref, payload);
  }
}

export async function bumpLiveSignal(
  db: Firestore,
  courseId: string,
  kind: LiveSignalKind,
  extra: Record<string, any> = {},
  now = Date.now(),
) {
  const ref = liveSignalRef(db, courseId, kind);
  if (typeof (db as any).runTransaction === 'function') {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      writeSignalInTx(tx, ref, snap, extra, now);
    });
    return;
  }
  const snap = await ref.get();
  await ref.set(nextSignalPayload(snap.data(), extra, now));
}
