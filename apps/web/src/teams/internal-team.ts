// The internal team: a leader and workers on local models, with the user's
// local memory. It is built with a local model and a memory handle and has no
// way to an external model; importing one here is an error (see eslint).
import type { AgentContext } from '../../../../packages/domain/src/agent';
import {
  INTERNAL_TEAM,
  type InternalRole,
  type Subtask,
  type WorkerResult,
} from '../../../../packages/domain/src/internal-team';
import {
  TEAM_SUBTASKS,
  TEAM_WORKERS,
} from '../../../../packages/domain/src/model-access';
import { runAgent } from '../assistant-api';
import {
  limited,
  onlyOptions,
  pause,
  runPool,
  type TeamProgress,
  type WorkerState,
} from './pool';

/** Reads the memory the user approved. Writing stays with the user. */
export type MemoryHandle = {
  read: () => Promise<{
    global: AgentContext['global']['memory'];
    project: AgentContext['project']['memory'];
  }>;
};
type Answer = Awaited<ReturnType<typeof runAgent>>;
type Ask = (
  task: string,
  context: AgentContext,
  signal: AbortSignal,
  onSending?: () => void,
  onText?: (text: string) => void,
) => Promise<Answer>;
/** What a question brings besides memory, which only the team reads. */
export type TeamContext = Omit<AgentContext, 'global' | 'project' | 'team'> & {
  documents: { global: string; project: string };
};

/** A worker that takes longer is given up; the leader goes on without it. */
const WORKER_TIMEOUT = 5 * 60_000;
/** Characters of all workers' results together. */
const RESULTS = 80_000;

export class InternalTeam {
  readonly kind = 'internal';
  readonly workers: number;
  readonly #ask: Ask;
  readonly #memory: MemoryHandle;
  readonly #retry: number;
  readonly #timeout: number;
  constructor(options: {
    ask: Ask;
    memory: MemoryHandle;
    workers: number;
    /** Milliseconds before a failed worker is started again. */
    retry?: number;
    timeout?: number;
  }) {
    // Nothing else may come in, also not from code the types do not check.
    onlyOptions(options, ['ask', 'memory', 'workers', 'retry', 'timeout']);
    this.#ask = options.ask;
    this.#memory = options.memory;
    this.#retry = options.retry ?? 2_000;
    this.#timeout = options.timeout ?? WORKER_TIMEOUT;
    this.workers = Math.min(
      TEAM_WORKERS.max,
      Math.max(0, Math.floor(options.workers) || 0),
    );
  }

  /**
   * Answers a question. The leader answers most of them itself in one call;
   * it splits a task with independent parts, checks the results and merges.
   */
  async run(options: {
    task: string;
    context: TeamContext;
    signal: AbortSignal;
    onSending?: () => void;
    onText?: (text: string) => void;
    onTeam?: (team: TeamProgress) => void;
  }): Promise<Answer & { team: WorkerResult[] }> {
    const { task, signal, onSending, onText, onTeam } = options;
    const { documents, ...rest } = options.context;
    const memory = await this.#memory.read();
    signal.throwIfAborted();
    const context: AgentContext = {
      ...rest,
      global: { documents: documents.global, memory: memory.global },
      project: { documents: documents.project, memory: memory.project },
    };
    const lead = (team: InternalRole & { role: 'leader' }) => {
      const own: AgentContext = { ...context };
      // A search after the workers would start all of them again.
      if (team.results) delete own.canSearch;
      // A leader alone is a plain agent; nothing to say about a team.
      if (team.workers || team.results) own.team = team;
      // Ends also when the call itself hangs and does not hear the stop.
      return limited(this.#timeout * 2, signal, (stop) =>
        this.#ask(task, own, stop, onSending, onText),
      );
    };
    const results: WorkerResult[] = [];
    let answer = await lead({ role: 'leader', workers: this.workers });
    for (let round = 1; round <= INTERNAL_TEAM.rounds; round++) {
      // A wanted web search comes first; the app runs it and asks again.
      if (!answer.subtasks.length || answer.search || !this.workers) break;
      onText?.('');
      results.push(
        ...(await this.#work(task, answer.subtasks, context, signal, onTeam)),
      );
      onTeam?.([]);
      const share = Math.floor(RESULTS / results.length);
      const merge = () =>
        lead({
          role: 'leader',
          workers: round < INTERNAL_TEAM.rounds ? this.workers : 0,
          results: results.map((result) => ({
            ...result,
            text: result.text.slice(0, share),
          })),
        });
      answer = await merge().catch(async () => {
        // The workers' time is not thrown away for one failed call.
        signal.throwIfAborted();
        await pause(this.#retry, signal);
        return merge();
      });
    }
    return { ...answer, subtasks: [], team: results };
  }

  async #work(
    goal: string,
    subtasks: Subtask[],
    context: AgentContext,
    signal: AbortSignal,
    onTeam?: (team: TeamProgress) => void,
  ): Promise<WorkerResult[]> {
    const tasks = subtasks.slice(0, TEAM_SUBTASKS);
    const team: TeamProgress = tasks.map(({ title, role }) => ({
      title: role ? `${role}: ${title}` : title,
      state: 'waiting',
    }));
    const show = (index: number, state: WorkerState) => {
      team[index] = { ...team[index]!, state };
      onTeam?.([...team]);
    };
    // Workers cannot search, plan projects or fill forms: that is for the
    // leader, whose answer the user sees.
    const { global, project, web, links, today, projects, questions } = context;
    const outcome = await runPool({
      tasks,
      workers: this.workers,
      timeout: this.#timeout,
      signal,
      run: async ({ instructions, role }, own, index) => {
        show(index, 'working');
        const work = () =>
          this.#ask(
            instructions,
            {
              global,
              project,
              ...(web && { web }),
              ...(links && { links }),
              ...(today && { today }),
              ...(projects && { projects }),
              ...(questions && { questions }),
              team: { role: 'worker', goal, ...(role && { as: role }) },
            },
            own,
          );
        try {
          const { answer } = await work().catch(async () => {
            own.throwIfAborted();
            await pause(this.#retry, own);
            return work();
          });
          show(index, 'done');
          return answer;
        } catch (error) {
          if (!signal.aborted) show(index, 'failed');
          throw error;
        }
      },
    });
    return outcome.map((result, index) => ({
      title: tasks[index]!.title,
      ok: result.ok,
      text: result.ok
        ? result.value.slice(0, INTERNAL_TEAM.result)
        : 'This worker failed; its part is missing.',
    }));
  }
}

/** The internal team of an unlocked account. Always local models. */
export const createInternalTeam = (options: {
  account: string;
  key: CryptoKey;
  memory: MemoryHandle;
  workers: number;
}) =>
  new InternalTeam({
    memory: options.memory,
    workers: options.workers,
    ask: (...request) => runAgent(options.account, options.key, ...request),
  });
