// The helpers an agent sent out: a few work at the same moment, the others
// wait for a free place. The agent that sent them may look at them, stop them
// and send others meanwhile. What each does is the same loop as everywhere.
import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import type { Effort } from '../../../packages/domain/src/chat-models';
import {
  SUBAGENTS,
  type SubagentRun,
} from '../../../packages/domain/src/subagents';

/** A helper as the user sees it. */
export type Helper = {
  title: string;
  state: 'waiting' | 'working' | 'done' | 'failed' | 'stopped';
  /** The model it works with now. */
  model: string;
  effort?: Effort;
  /** What it did last. */
  step?: AgentStep;
};
export type Sent = {
  /** Its report is found under it, also with later questions. */
  id?: string;
  title: string;
  task: string;
  model?: string;
  effort?: Effort;
  /** Its report, once it is done. */
  report?: string;
  /** What it took, as the app counted it. */
  run?: SubagentRun;
};
type Member = {
  task: Sent;
  helper: Helper;
  controller: AbortController;
  /** When it began to work. */
  since: number;
};

export function helperCrew(options: {
  signal: AbortSignal;
  work: (
    task: Sent,
    show: (change: Partial<Helper>) => void,
    signal: AbortSignal,
  ) => Promise<string>;
  /** The report of one that did not finish: why, and what it had. */
  unfinished: (task: Sent, why: string) => string;
  /** Called with all of them whenever something changes. */
  onHelpers?: (helpers: Helper[]) => void;
  /** Another report is there. */
  onReport?: (task: Sent, ended: SubagentRun['ended'], since: number) => void;
}) {
  const { signal, work, unfinished, onHelpers, onReport } = options;
  /** Those sent since the last time all were done. */
  let members: Member[] = [];
  const resting = new Set<() => void>();
  const tell = () => {
    if (!signal.aborted) onHelpers?.(members.map(({ helper }) => helper));
  };
  const show = (member: Member, change: Partial<Helper>) => {
    member.helper = { ...member.helper, ...change };
    tell();
  };
  const open = () => members.filter(({ task }) => task.report === undefined);
  const finish = (
    member: Member,
    state: SubagentRun['ended'],
    report: string,
  ) => {
    // One that was stopped may still answer.
    if (signal.aborted || member.task.report !== undefined) return;
    member.task.report = report;
    show(member, { state });
    onReport?.(member.task, state, member.since);
    fill();
    if (open().length) return;
    members = [];
    tell();
    resting.forEach((wake) => wake());
  };
  const start = (member: Member) => {
    member.since = Date.now();
    show(member, { state: 'working' });
    work(
      member.task,
      (change) => {
        if (member.task.report === undefined) show(member, change);
      },
      AbortSignal.any([signal, member.controller.signal]),
    ).then(
      (report) => finish(member, 'done', report),
      // The others go on; the agent decides what to do about this one.
      (error: unknown) => {
        if (signal.aborted || member.task.report !== undefined) return;
        const why = error instanceof Error ? error.message : String(error);
        finish(
          member,
          'failed',
          unfinished(member.task, `This subagent failed: ${why}`),
        );
      },
    );
  };
  const fill = () => {
    const working = open().filter(({ helper }) => helper.state === 'working');
    open()
      .filter(({ helper }) => helper.state === 'waiting')
      .slice(0, Math.max(0, SUBAGENTS.atOnce - working.length))
      .forEach(start);
  };
  return {
    send(tasks: Sent[]) {
      members = [
        ...members,
        ...tasks.map((task) => ({
          task,
          helper: {
            ...{ title: task.title, model: task.model ?? '' },
            state: 'waiting' as const,
          },
          controller: new AbortController(),
          since: 0,
        })),
      ];
      tell();
      fill();
    },
    /** Those without a report, in the order they were sent. */
    open: () =>
      open().map(({ task, helper, since }) => ({ task, helper, since })),
    stop(tasks: Sent[]) {
      const ending = open().filter(({ task }) => tasks.includes(task));
      // Those that wait come first, so that none of them begins now.
      ending.sort((a, b) => a.since - b.since);
      for (const member of ending) {
        const report = unfinished(member.task, 'You stopped this subagent.');
        finish(member, 'stopped', report);
        member.controller.abort(new Error('Stopped'));
      }
    },
    /** Until all are done, the time is over or something else has come up. */
    rest: (milliseconds: number, came: () => boolean) =>
      new Promise<void>((resolve) => {
        if (!open().length || signal.aborted) return resolve();
        const wake = () => {
          clearTimeout(timer);
          clearInterval(look);
          resting.delete(wake);
          signal.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, milliseconds);
        const look = setInterval(() => came() && wake(), 1_000);
        resting.add(wake);
        signal.addEventListener('abort', wake);
      }),
  };
}
