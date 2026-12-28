// Runs the helpers an agent sent out: a few at the same moment, the others
// wait for a free place. What each does is the same loop as everywhere.
import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import type { Effort } from '../../../packages/domain/src/chat-models';
import { SUBAGENTS } from '../../../packages/domain/src/subagents';

/** A helper as the user sees it. */
export type Helper = {
  title: string;
  state: 'waiting' | 'working' | 'done' | 'failed';
  /** The model it works with now. */
  model: string;
  effort?: Effort;
  /** What it did last. */
  step?: AgentStep;
};
export type Sent = {
  title: string;
  task: string;
  model?: string;
  effort?: Effort;
  /** Its report, once it is done. */
  report?: string;
};

/** Lets every task work and puts its report into it, in any order. */
export async function runHelpers(options: {
  tasks: Sent[];
  signal: AbortSignal;
  work: (
    task: Sent,
    show: (change: Partial<Helper>) => void,
  ) => Promise<string>;
  /** Called with all of them whenever something changes. */
  onHelpers?: (helpers: Helper[]) => void;
  /** Another report is there. */
  onReport?: () => void;
}) {
  const { tasks, signal, work, onHelpers, onReport } = options;
  let helpers = tasks.map(({ title, model = '', report }): Helper => ({
    ...{ title, model, state: report === undefined ? 'waiting' : 'done' },
  }));
  const show = (index: number, change: Partial<Helper>) => {
    if (signal.aborted) return;
    helpers = helpers.map((helper, at) =>
      at === index ? { ...helper, ...change } : helper,
    );
    onHelpers?.(helpers);
  };
  onHelpers?.(helpers);
  const open = tasks.flatMap(({ report }, index) =>
    report === undefined ? [index] : [],
  );
  const place = async () => {
    for (let index; (index = open.shift()) !== undefined;) {
      const at = index;
      const task = tasks[at]!;
      show(at, { state: 'working' });
      try {
        task.report = await work(task, (change) => show(at, change));
        show(at, { state: 'done' });
      } catch (error) {
        signal.throwIfAborted();
        // The others go on; the agent decides what to do about this one.
        task.report = `This subagent failed: ${error instanceof Error ? error.message : String(error)}`;
        show(at, { state: 'failed' });
      }
      signal.throwIfAborted();
      onReport?.();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(SUBAGENTS.atOnce, open.length) }, place),
  );
  onHelpers?.([]);
}
