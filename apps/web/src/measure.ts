// Notes what the answers of this tab took. Real answers are only kept in
// memory; the runs of an experiment are stored with it.
import { useSyncExternalStore } from 'react';
import type { StepLog } from '../../../packages/domain/src/agent-steps';
import type {
  Measured,
  RequestMeasure,
} from '../../../packages/domain/src/measure';

export type Meter = {
  /** The one that is asked from here on. */
  of: (who: string) => (entry: Omit<RequestMeasure, 'who'>) => void;
  /** Whose steps count, and what it is called. */
  watch: (who: string, title: string, steps: StepLog) => void;
  done: () => Measured;
};
export function meter(
  now = () => performance.now(),
  onRequest?: (request: RequestMeasure) => void,
): Meter {
  const begun = now();
  const requests: RequestMeasure[] = [];
  const work = new Map<string, { title: string; steps: StepLog }>();
  return {
    of: (who) => (entry) => {
      const request = { ...entry, who };
      requests.push(request);
      onRequest?.(request);
    },
    watch: (who, title, steps) => void work.set(who, { title, steps }),
    done: () => ({
      ms: Math.round(now() - begun),
      requests: [...requests],
      work: [...work].map(([who, { title, steps }]) => ({
        ...{ who, title: title.slice(0, 200), steps: steps.counts() },
      })),
    }),
  };
}

export type MeasuredAnswer = {
  id: string;
  question: string;
  place: string;
  at: string;
  /** It went on after an interruption: what came before is missing. */
  partly?: true;
  measured: Measured;
};
const KEPT = 20;
let answers: { account: string; list: MeasuredAnswer[] } = {
  ...{ account: '', list: [] },
};
const none: MeasuredAnswer[] = [];
const listeners = new Set<() => void>();
export function keepMeasured(account: string, answer: MeasuredAnswer) {
  if (!answer.measured.requests.length) return;
  const before = answers.account === account ? answers.list : [];
  answers = { account, list: [answer, ...before].slice(0, KEPT) };
  listeners.forEach((listener) => listener());
}
/** Locked: nothing readable stays in memory. */
export function forgetMeasured() {
  answers = { account: '', list: [] };
  listeners.forEach((listener) => listener());
}
export const useMeasured = (account: string) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => (answers.account === account ? answers.list : none),
  );
