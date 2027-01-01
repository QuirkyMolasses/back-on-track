// Runs experiments: the same tasks with each way of working, in turns, from
// the same saved state, through the very loop real questions go through. It
// belongs to this module, not to a page, so leaving the page does not stop it.
import { useSyncExternalStore } from 'react';
import {
  stepLog,
  type AgentStep,
} from '../../../packages/domain/src/agent-steps';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import {
  experimentRunSchema,
  experimentSchema,
  isBuiltIn,
  joinVerdicts,
  judgeMaterial,
  judgeTask,
  ratingId,
  ratingSchema,
  readVerdict,
  remaining,
  runId,
  spending,
  testTaskSchema,
  variantSchema,
  type Arm,
  type Experiment,
  type ExperimentRun,
  type Pair,
  type Planned,
  type Rating,
  type TestTask,
} from '../../../packages/domain/src/experiment';
import type { ModelPrice } from '../../../packages/domain/src/measure';
import { ASSISTANT_CHAT_ANSWER } from '../../../packages/domain/src/assistant-chats';
import { answerInChat, gatherForQuestion, webOf } from './chat-answer';
import { contextOf, documentReach, within } from './ask';
import { modelChoice, modelsAt } from './chat-models';
import {
  documentsOf,
  emptyTape,
  forgetState,
  keepState,
  keepTape,
  onTape,
  savedState,
  throwawayVault,
  type SavedState,
  type WebAccess,
  type WebTape,
} from './experiment-state';
import { meter } from './measure';
import { answering, keepAwake } from './native-app';
import { readQuestions } from './assistant-questions';
import { readAgentSettings } from './assistant-store';
import { runAgent } from './assistant-api';
import { alone } from './pending-work';
import type { PrivateVaultController } from './private-vault-controller';
import { ServiceDown } from './service-down';
import type { RunProgress } from './assistant-runs';
import { errorText, type T } from './ui';
import { vaultList } from './vault-list';

const none = () => null;
export const taskList = vaultList(
  ...(['/api/experiments/tasks', 'tasks', testTaskSchema, none] as const),
);
export const variantList = vaultList(
  ...(['/api/experiments/variants', 'variants', variantSchema, none] as const),
);
export const experimentList = vaultList(
  ...(['/api/experiments', 'experiments', experimentSchema, none] as const),
);
export const runList = vaultList(
  ...(['/api/experiments/runs', 'runs', experimentRunSchema, none] as const),
);
export const ratingList = vaultList(
  ...(['/api/experiments/ratings', 'ratings', ratingSchema, none] as const),
);
export const forgetTask = (vault: PrivateVaultController, id: string) =>
  vault.api('/api/experiments/tasks', 'DELETE', { id });
export async function forgetVariant(vault: PrivateVaultController, id: string) {
  if (!isBuiltIn(id))
    await vault.api('/api/experiments/variants', 'DELETE', { id });
}
/** With its runs, ratings and what it started from. */
export async function forgetExperiment(
  vault: PrivateVaultController,
  id: string,
) {
  const [runs, ratings] = await Promise.all([
    runList.read(vault),
    ratingList.read(vault),
  ]);
  for (const one of runs)
    if (one.experiment === id)
      await vault.api('/api/experiments/runs', 'DELETE', { id: one.id });
  for (const one of ratings)
    if (one.experiment === id)
      await vault.api('/api/experiments/ratings', 'DELETE', { id: one.id });
  await forgetState(vault, id);
  await vault.api('/api/experiments', 'DELETE', { id });
}

export type Running = {
  experiment: string;
  done: number;
  all: number;
  /** What it does now, without naming the variant. */
  step: AgentStep | null;
  waiting: string;
};
let running: Running | null = null;
let controller: AbortController | null = null;
const listeners = new Set<() => void>();
const show = (change: Partial<Running> | null) => {
  running = change && { ...running!, ...change };
  listeners.forEach((listener) => listener());
};
export const useRunning = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => running,
  );
export const stopExperiment = () =>
  controller?.abort(new DOMException('Stopped', 'AbortError'));
class LimitReached extends Error {}

type Setting = {
  vault: PrivateVaultController;
  key: CryptoKey;
  t: T;
};
/** One run, from a fresh copy of the saved state. */
async function runTask(
  { vault, key, t }: Setting,
  options: {
    task: TestTask;
    arm: Arm;
    state: SavedState;
    web: WebAccess;
    signal: AbortSignal;
    /** Asked before each request; throws to end the run. */
    allow: Parameters<typeof runAgent>[5]['allow'];
    taken: ReturnType<typeof meter>;
    onStep?: (step: AgentStep | null) => void;
    onWaiting?: (reason: string | null) => void;
  },
) {
  const { task, arm, state, web, signal, allow, taken } = options;
  const { account } = vault;
  const { scope, question } = task;
  const own = throwawayVault(account, state, task);
  const documents = documentsOf(state, task);
  if (!documents) throw new Error(t('experimentNoDocuments'));
  const steps = stepLog((list) => options.onStep?.(list.at(-1) ?? null));
  taken.watch('', '', steps);
  const progress: RunProgress = {
    steps,
    phase: () => {},
    draft: () => {},
    models: () => {},
    helpers: () => {},
    // What it asks stays in the copy; it goes on with what it assumes.
    asked: () => {},
    endless: () => {},
    ended: new Promise(() => {}),
    waiting: (reason) => options.onWaiting?.(reason),
    additions: {
      ...{ watch: () => {}, open: () => {} },
      ...{ take: () => [], close: () => true },
    },
  };
  // The same for every run of a task, as it is part of the request.
  const chatId = task.source?.chat ?? task.id;
  const typedBefore = task.before.map(({ question }) => question);
  const reach = within(scope, {
    projects: state.projects,
    workspaces: state.workspaces,
    questions: await readQuestions(own).catch((): AssistantQuestion[] => []),
  });
  const [settings, gathered, models] = await Promise.all([
    readAgentSettings(account, key),
    gatherForQuestion({
      ...{ vault: own, scope, chatId, question, typedBefore },
      places: reach.workspaces.map(({ scope }) => scope as never),
      ...{ signal, progress, t, web },
      // Notes due for a review are else picked by chance.
      random: () => 0.5,
    }),
    modelChoice({
      ...{ account, key, vault: own, scopes: [scope] },
      pinned: {
        model: arm.model,
        ...(arm.helperModel && { helperModel: arm.helperModel }),
        ...(arm.effort && { effort: arm.effort }),
      },
    }),
  ]);
  return answerInChat({
    ...{ account, encryptionKey: key, vault: own, scope, chatId, question },
    ...{ typedBefore, gathered, signal, progress, t, models },
    place: task.place,
    earlier: task.before,
    reach: documentReach(documents, settings.contextLimit),
    context: contextOf({
      ...{ scope, scopeName: task.place, t, today: state.today },
      ...{ projects: reach.projects, workspaces: reach.workspaces },
    }),
    questions: reach.questions,
    projects: reach.projects.map(({ id, name }) => ({ id, name })),
    ...(task.brief && { brief: task.brief }),
    plan: arm.variant.plan,
    meter: taken,
    allow,
  });
}

const noWeb: WebAccess = {
  ids: [],
  search: async () => [],
  read: async () => ({ pages: [], failed: [] }),
};
class Probed extends Error {
  constructor(readonly characters: number) {
    super('Probed');
  }
}
/** How large the first request of a run would be; nothing is sent. */
export async function firstRequest(
  setting: Setting,
  state: SavedState,
  task: TestTask,
  arm: Arm,
) {
  const stop = new AbortController();
  try {
    await runTask(setting, {
      ...{ task, arm, state, web: noWeb, signal: stop.signal },
      taken: meter(),
      allow: (_model, characters) => {
        const probe = new Probed(characters);
        stop.abort(probe);
        throw probe;
      },
    });
  } catch (error) {
    if (error instanceof Probed) return Math.ceil(error.characters / 3);
    throw error;
  }
  throw new Error('Nothing would be asked.');
}

/** Models that may be used for all of these places; see mayUsePaid. */
export function modelsForAll(account: string, scopes: TestTask['scope'][]) {
  const lists = scopes.map((scope) => modelsAt(account, [scope]).offered);
  return (lists[0] ?? []).filter(({ id }) =>
    lists.every((list) => list.some((one) => one.id === id)),
  );
}

const states = new Map<string, { state: SavedState; tape: WebTape }>();
/** Begins an experiment, or goes on with one that broke off. */
export function startExperiment(
  setting: Setting,
  experiment: Experiment,
  from: {
    prices: ModelPrice[];
    runs: ExperimentRun[];
    /** Missing when it goes on. */
    state?: SavedState;
  },
) {
  if (running) return;
  const { vault, t } = setting;
  controller = new AbortController();
  const { signal } = controller;
  const earlier = from.runs.filter((run) => run.experiment === experiment.id);
  const queue = remaining(experiment, earlier);
  const all =
    queue.length + earlier.filter((run) => run.status !== 'stopped').length;
  running = {
    ...{ experiment: experiment.id, all, done: all - queue.length },
    ...{ step: null, waiting: '' },
  };
  const keep = (change: Partial<Experiment>) => {
    experiment = {
      ...experiment,
      ...{ updatedAt: new Date().toISOString() },
      ...change,
    };
    return experimentList.save(vault, [experiment]);
  };
  show({});
  // Locked in the middle, nothing more is sent.
  const locked = () => {
    if (!vault.unlocked) stopExperiment();
  };
  vault.listeners.add(locked);
  keepAwake('experiment', answering);
  void alone(vault.account, 'experiment', async () => {
    signal.throwIfAborted();
    if (from.state) {
      states.set(experiment.id, { state: from.state, tape: emptyTape() });
      await keepState(vault, experiment.id, from.state);
    }
    const begun =
      states.get(experiment.id) ?? (await savedState(vault, experiment.id));
    if (!begun) throw new Error(t('experimentNoState'));
    states.set(experiment.id, begun);
    await keep({ status: 'running', problem: undefined });
    const guard = spending(
      experiment.limit,
      from.prices,
      earlier.flatMap(({ measured }) => measured.requests),
    );
    const web = await webOf(vault, t);
    let failures = 0;
    for (const one of queue) {
      signal.throwIfAborted();
      const run = await work(one, begun, guard, web);
      await runList.save(vault, [run]);
      if (run.web.fresh) await keepTape(vault, experiment.id, begun.tape);
      signal.throwIfAborted();
      show({ done: running!.done + 1, step: null, waiting: '' });
      failures = run.status === 'failed' ? failures + 1 : 0;
      // Something is wrong that the next run would meet as well.
      if (failures >= 3) throw new Error(run.error);
    }
    await keep({ status: 'done' });
  })
    .catch(async (error: unknown) => {
      if (!vault.unlocked) return;
      await keep(
        error instanceof LimitReached
          ? { status: 'limit', problem: error.message }
          : signal.aborted
            ? { status: 'stopped' }
            : { status: 'failed', problem: errorText(error).slice(0, 500) },
      );
    })
    .catch(() => {})
    .finally(() => {
      vault.listeners.delete(locked);
      controller = null;
      keepAwake('experiment', null);
      show(null);
    });

  async function work(
    one: Planned,
    { state, tape }: { state: SavedState; tape: WebTape },
    guard: ReturnType<typeof spending>,
    web: WebAccess,
  ): Promise<ExperimentRun> {
    const task = experiment.tasks[one.task]!;
    const arm = experiment.arms[one.arm]!;
    const ending = new AbortController();
    const own = AbortSignal.any([signal, ending.signal]);
    const taped = onTape(tape, web);
    const taken = meter(undefined, guard.add);
    let waited = false;
    let limit: LimitReached | null = null;
    const at = new Date().toISOString();
    const result = await runTask(setting, {
      ...{ task, arm, state, signal: own, taken, web: taped.access },
      allow: (model, characters, tokens) => {
        const free = guard.reserve(model, characters, tokens);
        if (free) return free;
        // Also what its subagents are doing ends with it.
        limit = new LimitReached(t('experimentLimitReached'));
        ending.abort(limit);
        throw limit;
      },
      onStep: (step) => show({ step }),
      onWaiting: (reason) => {
        if (reason) waited = true;
        show({ waiting: reason ?? '' });
      },
    }).then(
      (answer) => ({ answer, error: null }),
      (error: unknown) => ({ answer: null, error }),
    );
    ending.abort();
    const measured = taken.done();
    const other = measured.requests.some(
      ({ who, model }) => model !== ((who && arm.helperModel) || arm.model),
    );
    const { answer, error } = result;
    const run: ExperimentRun = {
      ...{ id: runId(experiment.id, one), experiment: experiment.id, ...one },
      at,
      status: answer && !answer.unfinished ? 'done' : 'failed',
      answer: [
        answer?.answer ?? '',
        ...(answer?.questions?.map(({ text }) => `- ${text}`) ?? []),
      ]
        .join('\n')
        .trim()
        .slice(0, ASSISTANT_CHAT_ANSWER),
      ...(answer?.document && { document: answer.document }),
      sources: answer?.sources ?? [],
      ...(error !== null && { error: errorText(error).slice(0, 500) }),
      measured: { ...measured, requests: measured.requests.slice(0, 2_000) },
      web: taped.count,
      incomparable: [
        ...(other ? (['otherModel'] as const) : []),
        ...(waited ? (['waited'] as const) : []),
      ],
    };
    // KIT is paused or away: the same run is done again when it goes on.
    const end = limit ?? (error instanceof ServiceDown ? error : null);
    if (end || signal.aborted) {
      // Kept under a name of its own: what it took still counts.
      run.id += `#${Date.now()}`;
      run.status = 'stopped';
      if (vault.unlocked) await runList.save(vault, [run]);
      throw end ?? signal.reason;
    }
    return run;
  }
}

/** Lets a model compare two answers, twice with the order swapped. */
export async function judge(
  { vault, key, t }: Setting,
  options: {
    model: string;
    task: TestTask;
    pair: Pair;
    runs: [ExperimentRun, ExperimentRun];
    signal: AbortSignal;
  },
): Promise<Rating> {
  const { model, task, pair, runs, signal } = options;
  if (!modelsForAll(vault.account, [task.scope]).some(({ id }) => id === model))
    throw new Error(t('experimentJudgeModel'));
  const ask = async (answers: [ExperimentRun, ExperimentRun]) => {
    const models = await modelChoice({
      ...{ account: vault.account, key, vault, scopes: [task.scope] },
      pinned: { model, plain: true },
    });
    const { answer } = await runAgent(
      ...([vault.account, key, judgeTask(task)] as const),
      {
        global: { documents: judgeMaterial(task, answers) },
        project: { documents: '' },
      },
      signal,
      { models },
    );
    if (models.now() !== model) throw new Error(t('experimentJudgeModel'));
    const verdict = readVerdict(answer);
    if (!verdict) throw new Error(t('experimentJudgeForm'));
    return verdict;
  };
  const [first, swapped] = await Promise.all([
    ask(runs),
    ask([runs[1], runs[0]]),
  ]);
  return {
    ...{ id: ratingId(pair, model), experiment: runs[0].experiment },
    ...{ runs: pair.runs, by: model, at: new Date().toISOString() },
    ...joinVerdicts(first, swapped),
  };
}
