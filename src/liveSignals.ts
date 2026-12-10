import { doc, onSnapshot } from 'firebase/firestore';
import { firestore } from './service';
import { liveSignalPath, type LiveSignalKind } from '../shared/liveSignals';

export type SignalListener<T> = (
  next: (value: T | null) => void,
  fail: (error: Error) => void,
) => () => void;

export interface LiveSignalTransport {
  available(): boolean;
  watch<T>(courseId: string, kind: LiveSignalKind): SignalListener<T>;
}

export const firestoreSignals: LiveSignalTransport = {
  available: () => Boolean(firestore),
  watch:
    <T,>(courseId: string, kind: LiveSignalKind): SignalListener<T> =>
    (next, fail) => {
      if (!firestore) return () => {};
      return onSnapshot(
        doc(firestore, liveSignalPath(courseId, kind)),
        (snap) => next(snap.exists() ? (snap.data() as T) : null),
        fail,
      );
    },
};

export function watchLiveSignal<T>(
  courseId: string,
  kind: LiveSignalKind,
  onValue: (value: T | null) => void,
  onError?: (error: Error) => void,
  transport: LiveSignalTransport = firestoreSignals,
): () => void {
  if (!transport.available()) return () => {};
  let terminated = false;
  return transport.watch<T>(courseId, kind)(
    (value) => {
      if (!terminated) onValue(value);
    },
    (err) => {
      if (terminated) return;
      terminated = true;
      onError?.(err);
    },
  );
}
