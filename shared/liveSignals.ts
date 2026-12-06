export type LiveSignalKind = 'mood' | 'course' | 'assessments';

export interface MoodSignal {
  active: boolean;
  sittingId: string;
  examId: string;
  classIds: string[];
  closesAt: number;
  version: number;
  updatedAt: number;
}

export interface VersionSignal {
  version: number;
  updatedAt: number;
}

export interface AssessmentsSignal extends VersionSignal {
  lastExamId?: string;
  lastState?: string;
}

export const LIVE_SIGNAL_KINDS: readonly LiveSignalKind[] = ['mood', 'course', 'assessments'];

export function liveSignalPath(courseId: string, kind: LiveSignalKind): string {
  return `courses/${courseId}/liveSignals/${kind}`;
}
