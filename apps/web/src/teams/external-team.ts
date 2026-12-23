// The external team: a leader that may think with paid models, and workers on
// the local one. It gets its question and nothing else from the app: no
// vault, no memory, no storage; importing those here is an error (see eslint).
import {
  applyToChat,
  EXTERNAL,
  externalPrompt,
  externalProtocol,
  externalWorkerProtocol,
  readExternalReply,
  type ExternalAction,
  type ExternalChat,
  type ExternalStatus,
  type ExternalTurn,
} from '../../../../packages/domain/src/external-agent';
import {
  TEAM_SUBTASKS,
  TEAM_WORKERS,
} from '../../../../packages/domain/src/model-access';
import { errorText, type T } from '../ui';
import type { ExternalModels, LocalModel, StepReply } from './external-client';
import {
  limited,
  onlyOptions,
  runPool,
  type TeamProgress,
  type WorkerState,
} from './pool';
import type { WebSource, WebTool } from './web-tool';

export type TeamLive = {
  step: number;
  model: string | null;
  phase: 'thinking' | 'writing' | 'searching' | 'reading' | 'team';
  detail: string;
  text: string;
  team: TeamProgress;
};
type Delegate = Extract<ExternalAction, { type: 'delegate' }>;
/** What one worker has done so far; it is kept even if the worker fails. */
type Part = {
  actions: ExternalAction[];
  sources: WebSource[];
  log: string[];
  report: string;
};

/** A worker that takes longer is given up, but its work so far is kept. */
const WORKER_TIMEOUT = 10 * 60_000;
/** Steps every worker gets, also when the others are done sooner. */
const FEW_STEPS = 3;
/** Steps with searches; the rest of a worker's steps is for writing. */
const WORKER_SEARCHES = 3;

export class ExternalTeam {
  readonly kind = 'external';
  readonly workers: number;
  readonly #local: LocalModel;
  readonly #external: ExternalModels | null;
  readonly #web: WebTool;
  readonly #instructions: string;
  readonly #status: ExternalStatus | null;
  readonly #t: T;
  readonly #timeout: number;

  constructor(options: {
    local: LocalModel;
    /** For the leader only; null: everything runs locally. */
    external: ExternalModels | null;
    web: WebTool;
    workers: number;
    /** The user's instructions for the leader. */
    instructions: string;
    /** Models and credit, to tell the leader. */
    status: ExternalStatus | null;
    t: T;
    timeout?: number;
  }) {
    // Nothing else may come in, also not from code the types do not check.
    onlyOptions(options, [
      'local',
      'external',
      'web',
      'workers',
      'instructions',
      'status',
      't',
      'timeout',
    ]);
    if (options.local.kind !== 'local')
      throw new Error('Workers of the external team need the local model.');
    this.#local = options.local;
    this.#external = options.external;
    this.#web = options.web;
    this.#instructions = options.instructions;
    this.#status = options.status;
    this.#t = options.t;
    this.#timeout = options.timeout ?? WORKER_TIMEOUT;
    this.workers = Math.min(
      TEAM_WORKERS.max,
      Math.max(0, Math.floor(options.workers) || 0),
    );
  }

  /** Works on the last turn of the chat; `onChat` gets every change. */
  async run(options: {
    chat: ExternalChat;
    today: string;
    signal: AbortSignal;
    onChat: (chat: ExternalChat) => void;
    onLive: (live: TeamLive, streaming: boolean) => void;
  }): Promise<ExternalChat> {
    for (const { url } of options.chat.sources) this.#web.allow(url);
    for (const { question } of options.chat.turns) this.#web.allow(question);
    return this.#work({ ...options, worker: null });
  }

  async #work(o: {
    chat: ExternalChat;
    today: string;
    signal: AbortSignal;
    /** null: the leader. */
    worker: {
      goal: string;
      role: string;
      part: Part;
      /** All others are done and the leader waits only for this one. */
      last: () => boolean;
    } | null;
    onChat: (chat: ExternalChat) => void;
    onLive: (live: TeamLive, streaming: boolean) => void;
  }): Promise<ExternalChat> {
    const { signal, worker, today } = o;
    let { chat } = o;
    const external = worker ? null : this.#external;
    const system = worker
      ? externalWorkerProtocol(worker.role)
      : `${this.#instructions}\n\n${externalProtocol(this.workers)}`;
    let steps: number = worker ? EXTERNAL.workerSteps : EXTERNAL.steps;
    const change = (next: Partial<ExternalTurn>) => {
      chat = changeTurn(chat, next);
    };
    const log = (...lines: string[]) => {
      chat = addLog(chat, lines);
      worker?.part.log.push(...lines);
    };
    let results: string[] = [];
    /** The paid model the leader chose for itself. */
    let chosen: string | null = null;
    /** Planning, splitting and judging: worth a better model. */
    let reasoning = true;
    /** Pages this agent was given before. */
    const given = new Set<string>();
    /** Rounds of searches in a row that found nothing new. */
    let stale = 0;
    let searches = 0;
    let empty = 0;
    /** It was asked whether a reply without any tag was the end. */
    let asked = false;
    let hurried = false;

    for (let step = 1; step <= steps; step++) {
      signal.throwIfAborted();
      // Two more steps to round it off; its part can be continued later.
      if (worker?.last() && !hurried) {
        hurried = true;
        steps = Math.min(steps, Math.max(step, FEW_STEPS) + 1);
      }
      const spent = chat.turns.at(-1)!.cost;
      const live: TeamLive = {
        step,
        model: null,
        phase: 'thinking',
        detail: '',
        text: '',
        team: [],
      };
      const build = (model: string | null) =>
        externalPrompt({
          chat,
          ...(worker && { goal: worker.goal }),
          steps,
          status: this.#status,
          models: external?.usable() ?? [],
          model,
          spent,
          left: external?.left ?? 0,
          web: this.#web.available,
          step,
          today,
          results,
        });
      let prompt = build(null);
      const length = system.length + prompt.length;
      if (chosen && !external?.affords(chosen, length)) {
        log(`${chosen}: ${this.#t('externalLogTooExpensive')}`);
        results = [
          ...results.slice(-1),
          `${chosen} cannot be used any more for this task. The local model continues.`,
        ];
        chosen = null;
        prompt = build(null);
      }
      const onText = (text: string) => {
        const partial = readExternalReply(text);
        o.onLive(
          {
            ...live,
            phase: partial.writing ? 'writing' : 'thinking',
            detail: partial.writing ?? '',
            text: partial.text,
          },
          true,
        );
      };
      let reply: (StepReply & { cost?: number }) | null = null;
      const model =
        chosen ?? (reasoning ? (external?.best(length) ?? null) : null);
      if (model && external) {
        live.model = model;
        o.onLive(live, false);
        try {
          reply = await external.ask(
            model,
            system,
            build(model),
            signal,
            onText,
          );
        } catch (error) {
          signal.throwIfAborted();
          // No key, no credit, too many requests, an outage: the same step
          // goes on with the local model.
          log(`${model}: ${errorText(error)}`);
          chosen = null;
          live.model = null;
          prompt = build(null);
        }
      }
      if (!reply) {
        o.onLive(live, false);
        const role = worker ? 'worker' : 'leader';
        // Ends also when the call itself hangs and does not hear the stop.
        reply = await limited(this.#timeout, signal, (stop) =>
          this.#local.ask(role, system, prompt, stop, onText),
        );
      }
      signal.throwIfAborted();
      const cost = reply.cost ?? 0;
      const { text, actions } = readExternalReply(reply.text);
      if (!text && !actions.length) {
        change({ cost: spent + cost });
        // An empty reply of a paid model is not bought a second time.
        chosen = null;
        reasoning = false;
        if (empty++ < 2) {
          step--;
          continue;
        }
        throw new Error(this.#t('externalEmptyReply'));
      }
      empty = 0;
      reasoning = false;
      chat = applyToChat(chat, actions);
      worker?.part.actions.push(...actions);
      const used = live.model ?? this.#status?.local ?? 'local';
      change({
        cost: spent + cost,
        models: [...new Set([...chat.turns.at(-1)!.models, used])].slice(-20),
        ...(text && { answer: text.slice(0, EXTERNAL.answer) }),
      });
      if (worker && text) worker.part.report = text;
      const texts = (type: 'search' | 'read') =>
        actions.flatMap((action) => (action.type === type ? action.text : []));
      // A worker that searches in circles is stopped; the leader decides.
      const closed = !!worker && (stale >= 2 || searches >= WORKER_SEARCHES);
      const web = await this.#web.run(
        closed ? [] : texts('search'),
        texts('read'),
        signal,
        (phase, detail) => o.onLive({ ...live, text, phase, detail }, false),
      );
      log(...web.log);
      if (closed && texts('search').length)
        web.results.push(
          'Searching has ended for your part. Write your result now with what you have, and say what is missing.',
        );
      else if (texts('search').length) {
        const found = web.sources.some(({ url }) => !given.has(url));
        stale = found ? 0 : stale + 1;
        searches++;
        if (!found && web.sources.length)
          web.results.push(
            'These searches found only pages you already had. Do not search for this again; work with what you have and say what is missing.',
          );
      }
      for (const { url } of web.sources) given.add(url);
      chat = addSources(chat, web.sources);
      worker?.part.sources.push(...web.sources);
      for (const action of actions) {
        if (action.type === 'section' || action.type === 'append')
          log(`${this.#t('externalLogWrote')}: ${action.title}`);
        if (action.type === 'open')
          web.results.push(openSection(chat, action.title));
        if (action.type === 'model' && external)
          if (action.id === 'local' || action.id === this.#status?.local)
            chosen = null;
          else if (external.usable().some(({ id }) => id === action.id)) {
            chosen = action.id;
            log(`→ ${chosen}`);
          } else
            web.results.push(
              `The model "${action.id}" cannot be used now; continuing locally.`,
            );
      }
      const tasks = worker
        ? []
        : actions.filter((action) => action.type === 'delegate');
      if (tasks.length && !this.workers)
        web.results.push('There are no workers. Do these parts yourself.');
      else if (tasks.length) {
        const team = await this.#delegate(chat, tasks.slice(0, TEAM_SUBTASKS), {
          today,
          signal,
          onChat: o.onChat,
          onTeam: (progress) =>
            o.onLive({ ...live, text, phase: 'team', team: progress }, true),
        });
        chat = team.chat;
        web.results.push(
          ...team.results,
          'All workers are back. Check their results against each other. If they are good, put right what needs it, write what is missing yourself, and finish, all in one reply.',
        );
        if (tasks.length > TEAM_SUBTASKS)
          web.results.push(
            `Only the first ${TEAM_SUBTASKS} parts were given out. Delegate the rest now.`,
          );
        // The results have to be judged and merged.
        reasoning = true;
      }
      if (reply.cut)
        web.results.push(
          'Your last reply was cut off. Everything before the cut was kept; continue exactly there.',
        );
      // "I will start with …" and nothing else is an announcement, no answer.
      const announced = !actions.length && !reply.cut && !asked;
      if (announced) {
        asked = true;
        web.results.push(
          `Your last reply had no tag, so nothing happened. It was: "${text.slice(0, 2_000)}". If it was your final answer, reply with <done/> only. If not, do the next step now.`,
        );
      }
      results = [...results.slice(-1), fairShare(web.results).join('\n\n')];
      const finished =
        !reply.cut &&
        !tasks.length &&
        !announced &&
        (actions.some(({ type }) => type === 'done') || !actions.length);
      if (finished) change({ done: true });
      o.onChat(chat);
      if (finished) break;
    }
    return chat;
  }

  async #delegate(
    base: ExternalChat,
    tasks: Delegate[],
    o: {
      today: string;
      signal: AbortSignal;
      onChat: (chat: ExternalChat) => void;
      onTeam: (team: TeamProgress) => void;
    },
  ) {
    const goal = base.turns.at(-1)!.question;
    const parts: Part[] = tasks.map(() => ({
      actions: [],
      sources: [],
      log: [],
      report: '',
    }));
    const team: TeamProgress = tasks.map(({ title, role }) => ({
      title: role ? `${role}: ${title}` : title,
      state: 'waiting',
    }));
    const show = (index: number, state: WorkerState) => {
      team[index] = { ...team[index]!, state };
      o.onTeam([...team]);
    };
    const outcome = await runPool({
      tasks,
      workers: this.workers,
      timeout: this.#timeout,
      signal: o.signal,
      run: async ({ text, role }, signal, index) => {
        show(index, 'working');
        const part = parts[index]!;
        try {
          const done = await this.#work({
            // Its own copy: the task, the notes and the document so far.
            chat: { ...base, turns: [{ ...emptyTurn(base), question: text }] },
            today: o.today,
            signal,
            worker: {
              goal,
              role,
              part,
              last: () =>
                tasks.length > 1 &&
                team.every(
                  ({ state }, other) =>
                    other === index || state === 'done' || state === 'failed',
                ),
            },
            onLive: () => {},
            onChat: () => {
              // One that was given up may still be ending its last step.
              if (!signal.aborted) o.onChat(merge(base, tasks, parts));
            },
          });
          if (!signal.aborted) show(index, 'done');
          return done.turns.at(-1)!.done;
        } catch (error) {
          if (!o.signal.aborted) show(index, 'failed');
          throw error;
        }
      },
    });
    const chat = merge(base, tasks, parts);
    o.onChat(chat);
    return {
      chat,
      results: outcome.map((result, index) => {
        const { report, actions } = parts[index]!;
        const count = (type: ExternalAction['type']) =>
          actions.filter((action) => action.type === type).length;
        const state = !result.ok
          ? `failed (${errorText(result.error)}); what it did before is kept`
          : result.value
            ? 'finished'
            : 'ran out of steps; what it did is kept';
        return `Worker "${tasks[index]!.title}" ${state}. Notes: ${count('note')}, sections written: ${count('section') + count('append')}. Report:\n${report || '(none)'}`;
      }),
    };
  }
}

const emptyTurn = (chat: ExternalChat): ExternalTurn => ({
  ...chat.turns.at(-1)!,
  answer: '',
  done: false,
  cost: 0,
  models: [],
  log: [],
});
const changeTurn = (
  chat: ExternalChat,
  change: Partial<ExternalTurn>,
): ExternalChat => ({
  ...chat,
  turns: [...chat.turns.slice(0, -1), { ...chat.turns.at(-1)!, ...change }],
});
const addLog = (chat: ExternalChat, lines: string[]) =>
  lines.length
    ? changeTurn(chat, {
        log: [
          ...chat.turns.at(-1)!.log,
          ...lines.map((line) => line.replace(/\s+/g, ' ').slice(0, 300)),
        ].slice(-300),
      })
    : chat;
function addSources(chat: ExternalChat, sources: WebSource[]): ExternalChat {
  const known = new Set(chat.sources.map(({ url }) => url));
  const added = sources.filter(({ url }) => !known.has(url) && known.add(url));
  return added.length
    ? { ...chat, sources: [...chat.sources, ...added].slice(-EXTERNAL.sources) }
    : chat;
}
function openSection(chat: ExternalChat, title: string) {
  const section = chat.document.sections.find(
    (item) => item.title.toLowerCase() === title.toLowerCase(),
  );
  return section
    ? `Section "${section.title}":\n${section.markdown}`
    : `There is no section "${title}".`;
}
/** Every result keeps a fair share when they are too long together. */
function fairShare(results: string[]) {
  const share = Math.floor(EXTERNAL.results / Math.max(1, results.length));
  return results.map((text) =>
    text.length > share ? `${text.slice(0, share)}\n[… shortened]` : text,
  );
}

/**
 * The leader's chat with what its workers did, in the order of the tasks and
 * not in the order they happened to finish. Two workers that wrote a section
 * with the same title both keep theirs.
 */
export function merge(
  base: ExternalChat,
  tasks: { title: string }[],
  parts: Part[],
): ExternalChat {
  const owner = new Map<string, number>();
  let chat = base;
  parts.forEach((part, index) => {
    const name = tasks[index]!.title;
    const titled = (title: string) => {
      const by = owner.get(title.toLowerCase());
      return by === undefined || by === index
        ? title
        : `${title} (${name})`.slice(0, 200);
    };
    const actions = part.actions.flatMap((action): ExternalAction[] => {
      if (action.type === 'note') return [action];
      if (action.type === 'section') {
        const title = titled(action.title);
        if (!owner.has(title.toLowerCase()))
          owner.set(title.toLowerCase(), index);
        return [{ ...action, title }];
      }
      if (action.type === 'append')
        return [{ ...action, title: titled(action.title) }];
      return [];
    });
    chat = applyToChat(chat, actions);
    chat = addSources(chat, part.sources);
    chat = addLog(
      chat,
      part.log.map((line) => `${name} · ${line}`),
    );
  });
  return chat;
}
