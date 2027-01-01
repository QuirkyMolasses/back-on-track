// What the assistant did for an answer, step by step. The app notes what
// really happened (memory given, pages read, words searched); only the
// `thought` lines are written by the model.
import { z } from 'zod';

export const AGENT_STEPS = { count: 40, chars: 600 } as const;

export const agentStepSchema = z.strictObject({
  kind: z.enum([
    'thought',
    'memory',
    'documents',
    'library',
    'read',
    'search',
    'found',
    'retry',
    'part',
    'opened',
    'trimmed',
  ]),
  text: z.string().max(AGENT_STEPS.chars),
});
/** Shown until the chat is left, not stored: stored chats keep their format. */
export type AgentStep =
  | z.infer<typeof agentStepSchema>
  | {
      kind: 'noted' | 'wrote' | 'model' | 'subagents' | 'stopped';
      text: string;
    };
type StoredStep = z.infer<typeof agentStepSchema>;
export const storedSteps = (steps: AgentStep[]) =>
  steps.filter(
    (step): step is StoredStep => agentStepSchema.safeParse(step).success,
  );
export const agentStepsSchema = z.array(agentStepSchema).max(AGENT_STEPS.count);

/** Sent when the user sees the steps, whatever system prompt is set. */
export const AGENT_STEPS_NOTE =
  'Begin the JSON object with approach (a string), before answer: one to three short sentences in the first person and in the task’s language that let the user follow your thinking: how you understand the task, what in the reference matters for it, and what you decided to do. When you return search, say what you want to find out and why. Say only what is true of this reply; never claim to have read, searched or done anything the reference does not show. Do not repeat the answer in it.';

/** Collects steps; `changed` gets a new list each time. */
export function stepLog(changed: (steps: AgentStep[]) => void = () => {}) {
  let steps: AgentStep[] = [];
  /** The last line is a thought that is still being written. */
  let open = false;
  /** All of them, also those that made room; one may stand for several. */
  const counts: Partial<Record<AgentStep['kind'], number>> = {};
  const put = (kind: AgentStep['kind'], text: string, replace: boolean) => {
    const line = {
      kind,
      text: text.replace(/\s+/g, ' ').trim().slice(0, AGENT_STEPS.chars),
    };
    steps = [...(replace ? steps.slice(0, -1) : steps), line].slice(
      -AGENT_STEPS.count,
    );
    changed(steps);
  };
  return {
    add(kind: Exclude<AgentStep['kind'], 'thought'>, text = '', times = 1) {
      counts[kind] = (counts[kind] ?? 0) + times;
      put(kind, text, false);
      open = false;
    },
    /** The thought so far; it grows until the next step begins. */
    thought(text: string) {
      if (!text.trim()) return;
      put('thought', text, open);
      open = true;
    },
    /** A new request begins: its thought is a line of its own. */
    next() {
      open = false;
    },
    list: () => steps,
    counts: () => ({ ...counts }),
    /** Goes on after the steps of interrupted work. */
    restore(earlier: AgentStep[]) {
      steps = [...earlier, ...steps].slice(-AGENT_STEPS.count);
      open = false;
      changed(steps);
    },
  };
}
export type StepLog = ReturnType<typeof stepLog>;
