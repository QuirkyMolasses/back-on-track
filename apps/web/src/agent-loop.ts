// The one way the assistant works, in every chat and in goal sessions: it is
// asked, may search the web, open pages or things from its table of contents,
// and is asked again with what was found, until it answers. What differs between chats is only the memory
// they may reach (inReach in packages/domain/src/memory.ts).
import {
  stepLog,
  type StepLog,
} from '../../../packages/domain/src/agent-steps';
import {
  reportId,
  runLine,
  SUBAGENTS,
  subagentTask,
  type KeptReport,
  type SubagentRun,
} from '../../../packages/domain/src/subagents';
import { helperCrew, type Helper, type Sent } from './subagents';
import {
  AGENT_LOOP,
  type AgentContext,
} from '../../../packages/domain/src/agent';
import {
  changeSections,
  joinSections,
  type Section,
} from '../../../packages/domain/src/long-document';
import {
  sumUp,
  type RequestMeasure,
} from '../../../packages/domain/src/measure';
import type { ContextPlan } from '../../../packages/domain/src/context-plan';
import type { HelperHandover } from './handover';
import type { ModelChoice } from './chat-models';
import type { Effort } from '../../../packages/domain/src/chat-models';
import type { WorkingQuestions } from './assistant-questions';
import { untilStopped } from '../../../packages/domain/src/until-stopped';
import { joinChanges, type NoteBox } from './memory';
import type { NoteChange } from '../../../packages/domain/src/memory';
import {
  pageWords,
  searchQueryFrom,
  type WebSource,
} from '../../../packages/domain/src/web-search';
import {
  linksInText,
  WEB_LINKS,
  type LinkedPage,
  type PageLink,
} from '../../../packages/domain/src/web-links';
import {
  readBrief,
  type Brief,
  type Opened,
} from '../../../packages/domain/src/agent-brief';
import { ServiceDown } from './service-down';
import { textParts, type AgentDesk, type Openable } from './agent-desk';
import { searchWithExtension, WebSearchProblem } from './web-search';
import type { runAgent } from './assistant-api';

/** What the user adds to a question while it is being answered. */
export type Additions = {
  /** Everything added so far; it counts as read from now on. */
  take: () => string[];
  /** Ends the adding; false if something has not been read yet. */
  close: () => boolean;
};
type Reply = Awaited<ReturnType<typeof runAgent>>;
/** Everything at hand between two requests, to go on exactly there. */
export type LoopState = {
  web: WebSource[];
  links: (LinkedPage & { links?: PageLink[] })[];
  opened: string[];
  seen: string[];
  searched: string[];
  /** How often each page came up in searches. */
  hits?: [url: string, title: string, times: number][];
  found: string[];
  looked: string[];
  desk: Opened;
  about: string;
  problem: string;
  unsent: string;
  brief?: Brief;
  writing: { title: string; sections: Section[] };
  wrote: boolean;
  idle: number;
  endless: boolean;
  report: Reply | null;
  last: Reply;
  kept: Pick<Reply, 'emails' | 'applications' | 'reminders'>;
  remembered: NoteChange[];
  /** The model it changed to. */
  model?: string;
  effort?: Effort;
  /** Its subagents, those of now among them, and the pages they read. */
  sent?: Sent[];
  theirs?: Theirs;
  /** Why its last reply did not arrive. */
  lastFailure?: string;
};
type Theirs = {
  web: WebSource[];
  links: (LinkedPage & { links?: PageLink[] })[];
};
/** Who is asked, when it is not the agent itself but one it sent out. */
export type AskedHelper = {
  /** As the agent knows it: 'subagent:1'. */
  id: string;
  title: string;
  task: string;
  /** Handed over instead of what the agent has. */
  context?: AgentContext;
  steps: StepLog;
  models?: ModelChoice;
  signal: AbortSignal;
  /** Told what each of its requests took. */
  measure: (entry: RequestMeasure) => void;
};
type Found = Pick<
  AgentContext,
  | 'web'
  | 'links'
  | 'addresses'
  | 'canSearch'
  | 'searchProblem'
  | 'canOpen'
  | 'contents'
  | 'opened'
  | 'brief'
  | 'added'
  | 'unsent'
  | 'memory'
  | 'questions'
  | 'writing'
  | 'untilStopped'
  | 'report'
  | 'models'
  | 'canDelegate'
  | 'subagents'
  | 'crew'
  | 'lastFailure'
>;
type Pages = {
  pages: (LinkedPage & { links?: PageLink[] })[];
  failed: { url: string; reason: string }[];
};

/** Told to the model, so it does not claim to have no search at all. */
const PROBLEMS = {
  extension:
    'The app cannot search on this device: it has no connected browser extension and is not the current Android app. With either of them it can.',
  permission:
    'The browser extension is not allowed to read websites yet; the user can allow it in the extension.',
  failed: 'The web could not be read this time.',
} as const;

/** The newest pages that fit; older ones make room. */
function newest<P extends { text: string }>(pages: P[], room: number) {
  const kept: P[] = [];
  for (const page of [...pages].reverse()) {
    room -= page.text.length;
    if (room < 0 && kept.length) break;
    kept.unshift(page);
  }
  return kept;
}

type Work = {
  extensions: string[];
  /** Pages the user linked to, already read. */
  pages: (LinkedPage & { links?: PageLink[] })[];
  /** What the user wrote; only these words reach the search engine. */
  typed: string[];
  additions?: Additions;
  /** Searched when none of the agent's words are the user's. */
  fallback: string;
  /** What this chat may open besides the web. */
  desk: AgentDesk;
  steps: StepLog;
  signal: AbortSignal;
  read: (urls: string[]) => Promise<Pages>;
  phase?: (phase: 'searching' | 'reading' | 'sending') => void;
  ask: (found: Found, helper?: AskedHelper) => Promise<Reply>;
  /** Shows the subagents at work; an empty list when they are done. */
  helpers?: (helpers: Helper[]) => void;
  /** How requests are put together; missing: as always. */
  plan?: ContextPlan;
  /** What a subagent is handed over, if that is chosen by its task. */
  forHelper?: (
    task: string,
    brief: Brief | undefined,
    team: string[],
  ) => HelperHandover;
  /** Keeps the report of a subagent for later questions. */
  reported?: (report: Omit<KeptReport, 'scope' | 'chatId' | 'at'>) => void;
  /** For a subagent: the task its notes are chosen by. */
  subject?: string;
  /** For a subagent: what the agent that sent it has seen. */
  from?: {
    found: Iterable<string>;
    addresses: Map<string, string>;
    /** What the others know by now, and whether one of them saw a page. */
    team?: () => Openable[];
    saw?: (url: string) => boolean;
  };
  /** The long document it goes on with. */
  writing?: { title: string; sections: Section[] };
  /** The models it may use, and the one at work. */
  models?: ModelChoice | null;
  /** Called whenever there is more to lose. */
  progress?: (state: {
    brief?: Brief;
    writing: { title: string; sections: Section[] };
  }) => void;
  /** Interrupted work it goes on with, and where its state is kept. */
  resume?: LoopState;
  /** It was begun before, even if there is no state of it. */
  resumed?: boolean;
  save?: (state: LoopState) => void;
  /**
   * Told why the AI service cannot be used, and null when it can again. Work
   * that has begun then waits for it, however long that takes.
   */
  waiting?: (reason: string | null) => void;
  /** What it may ask without waiting for the answer. */
  questions?: Pick<WorkingQuestions, 'ask' | 'current'> | null;
  /** Its linked notes, which it may add to. */
  notes?: NoteBox | null;
  /** What the user is asking now, to see whether only they end it. */
  asked?: string;
  /** Resolves when the user stops work that has no other end. */
  ended?: Promise<void>;
  /** Called when only the user ends it. */
  endless?: () => void;
  /** How long to wait after a failed request in long work. */
  pause?: (attempt: number) => Promise<void>;
};
type Outcome = {
  result: Reply;
  web: WebSource[];
  links: (LinkedPage & { links?: PageLink[] })[];
  failure: WebSearchProblem | null;
  added: string[];
  remembered: NoteChange[];
};

/** The work broke off for good, with something to show for it. */
export class Unfinished extends Error {
  constructor(
    reason: unknown,
    readonly outcome: Outcome,
    readonly reports: { title: string; text: string }[],
  ) {
    super(reason instanceof Error ? reason.message : String(reason), {
      cause: reason,
    });
  }
}

export async function workInSteps(options: Work): Promise<Outcome> {
  const { extensions, desk, steps, signal, phase, notes, questions } = options;
  const pause =
    options.pause ??
    ((attempt: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          globalThis.removeEventListener?.('online', done);
          resolve();
        };
        // After half an hour only every five minutes.
        const timer = setTimeout(
          done,
          attempt > 30 ? 300_000 : Math.min(attempt * 5_000, 60_000),
        );
        signal.addEventListener('abort', done);
        globalThis.addEventListener?.('online', done);
      }));
  const { resume, models } = options;
  let added: string[] = [];
  let unsent = resume?.unsent ?? '';
  let typed = options.typed;
  const web: WebSource[] = [...(resume?.web ?? [])];
  const links = [
    ...options.pages.filter(
      ({ url }) => !resume?.links.some((known) => known.url === url),
    ),
    ...(resume?.links ?? []),
  ];
  const searched: string[] = [...(resume?.searched ?? [])];
  const hits = new Map(
    resume?.hits?.map(([url, title, times]) => [url, { title, times }]),
  );
  const opened = new Set([
    ...links.map(({ url }) => url),
    ...(resume?.opened ?? []),
  ]);
  /** Every page seen, also those that made room for newer ones. */
  const seen = new Set([...opened, ...(resume?.seen ?? [])]);
  const found = new Set<string>([
    ...(options.from?.found ?? []),
    ...(resume?.found ?? []),
  ]);
  const learn = (pages: { url: string; title: string; text: string }[]) => {
    for (const { url, title, text } of pages) {
      seen.add(url);
      for (const word of pageWords(`${title} ${text}`)) found.add(word);
    }
  };
  learn(links);
  /** What it is about right now, to pick the notes that fit. */
  let about = resume?.about ?? '';
  let failure: WebSearchProblem | null = null;
  let problem = extensions.length
    ? (resume?.problem ?? '')
    : PROBLEMS.extension;
  let able = extensions.length > 0;
  let opens = true;
  // Work from before an update may have one in an earlier form.
  let brief: Brief | undefined = readBrief(resume?.brief);
  let writing = resume?.writing ??
    options.writing ?? { title: '', sections: [] };
  let wrote = resume?.wrote ?? false;
  /** Everything opened so far, also what made room for newer things. */
  const looked = new Set<string>(resume?.looked);
  /** Replies in a row that brought nothing new. */
  let idle = resume?.idle ?? 0;
  let endless = resume?.endless ?? false;
  let over = false;
  /** The latest full answer in work without an end. */
  let report: Reply | null = resume?.report ?? null;
  let last: Reply | null = resume?.last ?? null;
  /** What it changed in its memory. */
  let remembered: NoteChange[] = resume?.remembered ?? [];
  /** What came along with earlier reports. */
  const kept: Pick<Reply, 'emails' | 'applications' | 'reminders'> = {
    ...{ emails: [], applications: [], reminders: [] },
    ...resume?.kept,
  };
  /** Every subagent sent out so far, with its report once it is done. */
  let sent: Sent[] = resume?.sent ?? [];
  const theirs: Theirs = resume?.theirs ?? { web: [], links: [] };
  let delegates = !options.from;
  let lastFailure = resume?.lastFailure ?? '';
  /** Ends the subagents when the user stops work without another end. */
  const crewSignal = new AbortController();
  const endCrew = () => crewSignal.abort(signal.reason);
  signal.addEventListener('abort', endCrew);
  if (resume?.model) models?.change(resume.model);
  if (resume?.effort) models?.think(resume.effort);
  /** The model at work, as a step says it. */
  const atWork = () =>
    [models!.now(), models!.effort()].filter(Boolean).join(' · ');
  if (resume) desk.restore(resume.desk);
  if (brief) desk.rewrite(brief);
  // There is something to keep already when the user stops it.
  if (endless && last) options.endless?.();
  const together = <E>(first: E[] = [], second: E[] = []) => [
    ...new Map(
      [...first, ...second].map((entry) => [JSON.stringify(entry), entry]),
    ).values(),
  ];
  const keep = (reply: Reply) => {
    kept.emails = together(kept.emails, reply.emails);
    kept.applications = together(kept.applications, reply.applications);
    kept.reminders = together(kept.reminders, reply.reminders);
  };
  const outcome = (result: Reply): Outcome => ({
    // The newest summary counts, also one from the middle of the work.
    result: {
      ...result,
      // What came with earlier reports or from subagents counts as well.
      emails: together(kept.emails, result.emails),
      applications: together(kept.applications, result.applications),
      reminders: together(kept.reminders, result.reminders),
      brief: result.brief ?? brief,
      ...(wrote &&
        writing.sections.length && {
          document: {
            title: (
              writing.title ||
              writing.sections.find(({ title }) => title)?.title ||
              'Document'
            ).slice(0, 200),
            markdown: joinSections(writing.title, writing.sections),
          },
        }),
    },
    web: [...web, ...theirs.web],
    links: [...links, ...theirs.links],
    failure: failure as WebSearchProblem | null,
    added,
    remembered,
  });
  if (desk.prepared.length) steps.add('opened', desk.prepared.join(', '));
  /** Only addresses from the user or from pages: none the agent made up. */
  const addresses = () => {
    const known = new Map<string, string>(options.from?.addresses);
    for (const url of typed.flatMap((text) => linksInText(text)))
      known.set(url, '');
    for (const { url, title } of [...web, ...theirs.web, ...theirs.links])
      known.set(url, title);
    for (const page of [...links, ...theirs.links])
      for (const { url, text } of page.links ?? [])
        if (!known.has(url)) known.set(url, text);
    for (const url of opened) known.delete(url);
    return known;
  };
  /** Failures of the web in a row, in work without an end. */
  let outages = 0;
  const failed = async (error: unknown) => {
    signal.throwIfAborted();
    if (!(error instanceof WebSearchProblem)) throw error;
    failure = error;
    problem = PROBLEMS[error.reason];
    // The extension may only be asleep or restarting: work without an end
    // waits for it, about an hour, instead of ending there.
    if (endless && ++outages < 65) {
      problem = PROBLEMS.failed;
      await pause(outages);
      signal.throwIfAborted();
      return;
    }
    // Missing or not allowed: no use in trying again.
    if (error.reason !== 'failed') able = false;
  };
  const save = () => {
    if (last)
      options.save?.({
        ...{ web, links, searched, about, problem, unsent, brief, writing },
        ...{ wrote, idle, endless, report, last, kept, remembered },
        hits: [...hits].map(([url, { title, times }]) => [url, title, times]),
        ...{ opened: [...opened], seen: [...seen], found: [...found] },
        ...{ looked: [...looked], desk: desk.onDesk(), sent, theirs },
        ...(lastFailure && { lastFailure }),
        ...(models && { model: models.now(), effort: models.effort() }),
      });
  };
  /** Draft and reports, to open like everything else on the desk. */
  const sections = (name: string) =>
    writing.sections.map(({ title, markdown }, index) => ({
      id: `${name}:${index + 1}`,
      title: `§ ${title}`.slice(0, 160),
      parts: textParts(markdown),
    }));
  const reports = () =>
    sent.flatMap(({ id, title, report, run }, index) =>
      report === undefined
        ? []
        : [
            {
              // Work from before they had one is counted.
              id: id ? reportId(id) : `report:${index + 1}`,
              ...{ title, text: report },
              ...(run && { run }),
            },
          ],
    );
  const subagentId = (task: Sent) => `subagent:${sent.indexOf(task) + 1}`;
  /** What each subagent has at hand, for the agent to look at. */
  type Inside = {
    state?: LoopState;
    log: StepLog;
    /** When it did something last. */
    moved: number;
    requests: RequestMeasure[];
  };
  const inside = new Map<Sent, Inside>();
  /** The pages it has, each once: the opened ones and those only found. */
  const pagesOf = (state?: LoopState) => {
    const line = ({ title, url }: { title: string; url: string }) =>
      `- ${title} — ${url}`;
    const read = new Map(state?.links.map((page) => [page.url, line(page)]));
    const only = new Map(
      state?.web
        .filter(({ url }) => !read.has(url))
        .map((page) => [page.url, line(page)]),
    );
    return { read: [...read.values()], found: [...only.values()] };
  };
  const progressOf = (task: Sent) => {
    const { state, log } = inside.get(task) ?? {};
    const pages = pagesOf(state);
    const part = (name: string, lines: string[] = []) =>
      lines.length ? [`${name}:\n${lines.join('\n')}`] : [];
    return [
      ...part(
        'Steps',
        // What was found stands below, with its addresses.
        log
          ?.list()
          .filter(({ kind }) => kind !== 'found')
          .map(({ kind, text }) => `- ${kind}: ${text}`),
      ),
      ...part('Known', state?.brief?.known),
      ...part('Next', state?.brief?.next),
      ...part('Pages opened', pages.read),
      ...part('Other pages its searches found', pages.found),
      ...part('Last reply', state?.last.answer ? [state.last.answer] : []),
      ...part(
        'Written',
        state?.writing.sections.length
          ? [joinSections(state.writing.title, state.writing.sections)]
          : [],
      ),
    ].join('\n\n');
  };
  /** The agent may open these pages itself to check them. */
  const takeOver = (
    done: Pick<Outcome, 'web' | 'links' | 'remembered'> | undefined,
  ) => {
    if (!done) return;
    learn([...done.web, ...done.links]);
    theirs.web = [...theirs.web, ...done.web].slice(-200);
    theirs.links = [...theirs.links, ...done.links].slice(-100);
    remembered = joinChanges(remembered, done.remembered);
  };
  /** What one took; the app counts it, the model is not asked. */
  const runOf = (
    { report = '' }: Sent,
    ended: SubagentRun['ended'],
    since: number,
    { state, requests }: Partial<Inside> = {},
  ): SubagentRun => {
    const plain = (url: string) =>
      url.replace(/^https:\/\/(www\.)?|[#?].*$|\/+$/g, '');
    const read = new Set(state?.opened.map(plain));
    const unchecked = (state?.hits ?? [])
      .filter(
        ([url, , times]) =>
          times > 1 && !read.has(plain(url)) && !report.includes(plain(url)),
      )
      .sort(([, , one], [, , other]) => other - one)
      .slice(0, SUBAGENTS.unchecked)
      .map(([url, title]) => `${title.slice(0, 300)} — ${url}`);
    const took = sumUp(requests ?? []);
    return {
      ...{ ended, ...took },
      minutes: since ? Math.round((Date.now() - since) / 60_000) : 0,
      searches: state?.searched.length ?? 0,
      pages: state?.links.length ?? 0,
      ...(unchecked.length && { unchecked }),
    };
  };
  /** What the others sent out know, for one of them. */
  const teamOf = (own: Sent): Openable[] => [
    ...crew.open().flatMap(({ task }) => {
      const state = inside.get(task)?.state;
      const known = state?.brief?.known ?? [];
      const pages = pagesOf(state);
      const lines = [
        ...known.map((line) => `- ${line}`),
        ...pages.read,
        ...pages.found,
      ];
      return task === own || !lines.length
        ? []
        : [
            {
              id: subagentId(task),
              title: `Known so far to: ${task.title}`.slice(0, 160),
              parts: textParts(lines.join('\n')),
              changes: true as const,
            },
          ];
    }),
    ...reportThings([]),
  ];
  /** Finished reports; `shown` are in the reference already. */
  const reportThings = (shown: { id?: string }[]): Openable[] =>
    reports().map(({ id, title, text }) => {
      const parts = textParts(text);
      let end = 0;
      const there = parts.flatMap((part, index) =>
        (end += part.length) <= SUBAGENTS.report ? [index + 1] : [],
      );
      return {
        ...{ id, parts, title: `Report: ${title}`.slice(0, 160) },
        ...(shown.some((entry) => entry.id === id) && { shown: there }),
      };
    });
  const down = new Map<Sent, string>();
  /** What was known when they were sent: the same for all of them. */
  const briefed = new Map<Sent, { brief: Brief | undefined; team: string[] }>();
  const crew = helperCrew({
    signal: crewSignal.signal,
    onHelpers: options.helpers,
    onReport: (task, ended, since) => {
      task.run = runOf(task, ended, since, inside.get(task));
      inside.delete(task);
      steps.add('reported', `${task.title}: ${runLine(task.run)}`);
      save();
      const { id, title, report, run } = task;
      if (id && report?.trim())
        options.reported?.({
          ...{ id, title, run },
          task: task.task.slice(0, SUBAGENTS.keptTask),
          text: report.slice(0, SUBAGENTS.report),
        });
    },
    unfinished: (task, why) => {
      const had = progressOf(task);
      takeOver(inside.get(task)?.state);
      return (had ? `${why} What it had until then:\n\n${had}` : why).slice(
        0,
        100_000,
      );
    },
    work: async (task, show, ownSignal) => {
      const own = models?.fork(task, ({ model, effort }) =>
        show({ model, effort }),
      );
      show({ model: own?.now() ?? '', effort: own?.effort() });
      const log = stepLog((list) => {
        mine.moved = Date.now();
        show({ step: list.at(-1) });
      });
      const mine: Inside = { log, moved: Date.now(), requests: [] };
      inside.set(task, mine);
      const known = new Map([
        ...addresses(),
        ...links.map(({ url, title }) => [url, title] as const),
      ]);
      const handed = options.forHelper?.(
        task.task,
        briefed.has(task) ? briefed.get(task)!.brief : brief,
        briefed.get(task)?.team ?? sent.map(({ title }) => title),
      );
      const done = await workInSteps({
        ...{ extensions, typed, notes, pause: options.pause },
        ...{ fallback: options.fallback, read: options.read },
        ...{ pages: [], desk: desk.fork(sections('draft'), handed?.things) },
        ...{ steps: log, plan: options.plan },
        ...(handed && { subject: task.task }),
        ...{ signal: ownSignal, models: own, resumed: true },
        from: {
          ...{ found, addresses: known },
          // Without a summary for all they know nothing of each other.
          ...(handed && {
            team: () => teamOf(task),
            saw: (url: string) =>
              [theirs, ...[...inside.values()].map(({ state }) => state)].some(
                (place) =>
                  [...(place?.links ?? []), ...(place?.web ?? [])].some(
                    (page) => page.url === url,
                  ),
              ),
          }),
        },
        save: (state) => (mine.state = state),
        ...(options.waiting && {
          waiting: (reason: string | null) => {
            if (reason === null) down.delete(task);
            else down.set(task, reason);
            options.waiting!([...down.values()][0] ?? null);
          },
        }),
        ask: (request) =>
          options.ask(request, {
            ...{ id: subagentId(task), title: task.title },
            task: subagentTask(task.task),
            ...(handed && { context: handed.context }),
            ...{ steps: log, models: own, signal: ownSignal },
            measure: (entry) => void mine.requests.push(entry),
          }),
      }).finally(() => {
        if (down.delete(task) && !down.size) options.waiting?.(null);
      });
      ownSignal.throwIfAborted();
      const { result } = done;
      takeOver(done);
      keep(result);
      return [result.answer, result.document?.markdown]
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 100_000);
    },
  });
  /** Waits for the subagents, but looks after them now and then. */
  const rest = async (minutes?: number) => {
    phase?.('sending');
    save();
    const came = () => (options.additions?.take().length ?? 0) > added.length;
    const begun = Date.now();
    for (;;) {
      const since = Date.now();
      await crew.rest((minutes ?? SUBAGENTS.check) * 60_000, came);
      // Each look costs a whole request: none while all of them get on.
      if (
        minutes !== undefined ||
        signal.aborted ||
        over ||
        came() ||
        !crew.open().length ||
        Date.now() - begun >= SUBAGENTS.quiet * 60_000 ||
        crew
          .open()
          .some(
            ({ task, helper }) =>
              helper.state === 'working' &&
              (inside.get(task)?.moved ?? 0) <= since,
          )
      )
        break;
    }
    signal.throwIfAborted();
    if (over) throw new Error('Stopped');
    idle = 0;
    opens = true;
  };
  /** Searches at the same time; whether there was anything new to search. */
  const search = async (wanted: string[]) => {
    const asked = [
      ...new Set(
        wanted.map((query) =>
          searchQueryFrom(query, typed, options.fallback, found),
        ),
      ),
    ];
    // The same words again would find the same pages.
    const again = asked.filter((query) => searched.includes(query));
    const queries = asked.filter((query) => !searched.includes(query));
    const quoted = (list: string[]) =>
      list.map((query) => `"${query}"`).join(', ');
    const problems: string[] = [];
    if (again.length)
      problems.push(
        `The app already searched for ${quoted(again)}; only words the user wrote or that are on pages you read can be searched.`,
      );
    if (asked.length < new Set(wanted).size)
      problems.push(
        `Without the words that neither the user wrote nor a page you read has, some searches were the same; the app searched only for ${quoted(asked)}.`,
      );
    if (queries.length) {
      phase?.('searching');
      steps.add('search', queries.join('; '));
      const replies = await Promise.allSettled(
        queries.map((query) => searchWithExtension(extensions, query, signal)),
      );
      signal.throwIfAborted();
      const pages = replies.flatMap((reply) =>
        reply.status === 'fulfilled' ? reply.value : [],
      );
      const fresh = [
        ...new Map(pages.map((page) => [page.url, page])).values(),
      ].filter(({ url }) => !seen.has(url));
      for (const { url, title } of pages)
        hits.set(url, { title, times: (hits.get(url)?.times ?? 0) + 1 });
      learn(fresh);
      web.push(...fresh);
      about += `\n${fresh.map(({ title }) => title).join('\n')}`;
      steps.add(
        'found',
        [...new Set(pages.map(({ title, url }) => title || url))].join(', ') ||
          '–',
      );
      const which = (test: (reply: (typeof replies)[number]) => boolean) =>
        queries.filter((_, index) => test(replies[index]!));
      const empty = which(
        (reply) => reply.status === 'fulfilled' && !reply.value.length,
      );
      const broken = which(({ status }) => status === 'rejected');
      // The same search may work once the web is back.
      searched.push(
        ...queries.filter((query) => !endless || !broken.includes(query)),
      );
      if (empty.length)
        problems.push(
          `The app searched the web for ${quoted(empty)}. It found no pages.`,
        );
      if (broken.length < queries.length) {
        outages = 0;
        if (broken.length)
          problems.push(`The search for ${quoted(broken)} failed.`);
      } else
        await failed(
          replies.find((reply) => reply.status === 'rejected')!.reason,
        );
    }
    if (problems.length) problem = problems.join(' ');
    return queries.length > 0;
  };
  /** Searches and opens pages; whether any of it was new. */
  const lookUp = async (queries: string[], wanted: string[]) => {
    const progressed = queries.length > 0 && (await search(queries));
    if (!wanted.length || !able) return progressed;
    phase?.('reading');
    const urls = wanted.slice(0, WEB_LINKS.count);
    try {
      const { pages, failed: unread } = await options.read(urls);
      outages = 0;
      learn(pages);
      links.push(...pages);
      about += `\n${pages.map(({ title }) => title).join('\n')}`;
      for (const page of pages) {
        opened.add(page.url);
        steps.add('read', page.title || page.url);
      }
      urls.forEach((url) => opened.add(url));
      if (unread.length)
        problem = `Not readable: ${unread
          .map(({ url, reason }) => `${url} (${reason})`)
          .join(', ')}`;
    } catch (error) {
      if (!endless) urls.forEach((url) => opened.add(url));
      await failed(error);
    }
    return true;
  };
  const form =
    options.subject !== undefined
      ? ('read' as const)
      : options.plan?.memory
        ? ('listed' as const)
        : undefined;
  const loop = async (): Promise<Outcome> => {
    // Those that were at work when it was interrupted.
    const left = sent.filter(({ report }) => report === undefined);
    if (left.length) {
      crew.send(left);
      await rest();
    }
    for (let round = 1; ; round++) {
      if (over) throw new Error('Stopped');
      const now = options.additions?.take() ?? [];
      if (now.length > added.length) {
        added = now;
        typed = [...options.typed, ...added];
        // Like a new question, it may need searches and pages of its own.
        idle = 0;
        opens = true;
      }
      // Without the web there is nothing to go on with.
      if (
        !endless &&
        able &&
        untilStopped([options.asked ?? '', ...added].join('\n'))
      ) {
        endless = true;
        // Asked for in the middle of the work: there is something to keep.
        if (last) options.endless?.();
      }
      save();
      const on = endless && able;
      // Nothing new for a while: it goes on, but not at full speed.
      if (on && idle > AGENT_LOOP.idle) await pause(idle);
      const shownLinks = newest(links, AGENT_LOOP.pages).slice(
        -AGENT_LOOP.links,
      );
      const shownWeb = newest(web, AGENT_LOOP.pages).slice(-AGENT_LOOP.web);
      // The newest pages lead on; in short work all of them fit anyway.
      const list = [...addresses()].slice(-AGENT_LOOP.addresses);
      const canGoOn = on || (able && idle < AGENT_LOOP.idle);
      // A choice that stays the same is found again by the service.
      const known = form
        ? notes?.look(
            options.subject ?? typed.slice(-3 - added.length).join('\n'),
            ...([desk.elements, form] as const),
          )
        : notes?.look([about, ...typed].join('\n'), desk.elements);
      if (round === 1 && known?.context.notes.length)
        steps.add('memory', String(known.context.notes.length));
      const shownReports = newest(
        reports().map((report) => ({
          ...report,
          text: report.text.slice(0, SUBAGENTS.report),
        })),
        SUBAGENTS.reports,
      );
      desk.lay(
        [
          ...(known?.things ?? []),
          ...sections('section'),
          ...crew.open().map(({ task }) => ({
            id: subagentId(task),
            title: `Subagent at work: ${task.title}`.slice(0, 160),
            parts: textParts(`Task:\n${task.task}\n\n${progressOf(task)}`),
            changes: true as const,
          })),
          ...reportThings(shownReports),
          ...(options.from?.team?.() ?? []),
        ],
        known?.about,
      );
      const canOpen = opens && desk.available();
      // Changing and sending alone do not lead on forever either.
      const choices = idle < AGENT_LOOP.idle && models?.context();
      const canDelegate = delegates && idle < AGENT_LOOP.idle;
      const crewNow = crew
        .open()
        .sort(
          (a, b) =>
            Number(b.helper.state === 'working') -
            Number(a.helper.state === 'working'),
        )
        .slice(0, SUBAGENTS.listed)
        .map(({ task, helper, since }) => {
          const steps = inside.get(task)?.log.list().slice(-SUBAGENTS.steps);
          const working = helper.state === 'working';
          return {
            id: subagentId(task),
            title: task.title,
            state: working ? ('working' as const) : ('waiting' as const),
            ...(working && {
              minutes: Math.max(0, Math.round((Date.now() - since) / 60_000)),
            }),
            ...(helper.model && { model: helper.model }),
            ...(steps?.length && {
              steps: steps.map(({ kind, text }) =>
                `${kind}: ${text}`.slice(0, 300),
              ),
            }),
          };
        });
      const request: Found = {
        ...(choices && { models: choices }),
        ...(canDelegate && {
          canDelegate: options.forHelper
            ? ('briefed' as const)
            : (true as const),
        }),
        ...(shownReports.length && { subagents: shownReports }),
        ...(crewNow.length && { crew: crewNow }),
        ...(lastFailure && { lastFailure: lastFailure.slice(0, 500) }),
        ...desk.context(),
        ...(known && {
          memory: { ...known.context, ...(desk.here && { here: desk.here }) },
        }),
        ...(writing.sections.length && {
          writing: {
            title: writing.title,
            sections: writing.sections.map(({ title, markdown }) => ({
              title,
              words: markdown.split(/\s+/).filter(Boolean).length,
              ends: markdown.slice(-200).replace(/\s+/g, ' '),
            })),
          },
        }),
        ...(questions && { questions: await questions.current() }),
        ...(added.length && { added }),
        ...(unsent && { unsent }),
        ...(on && { untilStopped: true as const }),
        ...(on && report && { report: report.answer.slice(0, 24_000) }),
        ...(canOpen && { canOpen: true as const }),
        ...(shownWeb.length && { web: shownWeb }),
        ...(shownLinks.length && {
          links: shownLinks.map(({ title, url, text }) => ({
            title,
            url,
            text,
          })),
        }),
        ...(canGoOn && { canSearch: true as const }),
        ...(canGoOn &&
          list.length && {
            addresses: list.map(([url, text]) => ({ url, text })),
          }),
        ...(problem && { searchProblem: problem.slice(0, 500) }),
      };
      let result: Reply;
      const begun = Boolean(last ?? options.resumed);
      let down = 0;
      for (let attempt = 1; ; attempt++)
        try {
          result = await options.ask(request);
          if (down) options.waiting?.(null);
          break;
        } catch (error) {
          signal.throwIfAborted();
          // When a paid model or one it changed to fails, another goes on.
          if (models?.failed(error instanceof ServiceDown)) {
            steps.add('model', atWork());
            attempt--;
            continue;
          }
          // Nothing is wrong with the work: it goes on when the service is back.
          if (begun && options.waiting && error instanceof ServiceDown) {
            if (!down++) steps.add('retry', error.message);
            options.waiting(error.message);
            await pause(down);
            signal.throwIfAborted();
            if (over) throw new Error('Stopped');
            attempt--;
            continue;
          }
          // One failed request does not throw away long work; a service that
          // is down is waited for: about an hour in work that only the user
          // ends, else a few minutes.
          // At its start only briefly, so that a real problem is shown.
          const attempts =
            round > 2 || resume || options.from || sent.length
              ? on
                ? 65
                : 10
              : on
                ? 5
                : 1;
          lastFailure = error instanceof Error ? error.message : String(error);
          if (attempt >= attempts) {
            save();
            // What there is by now is worth more than nothing.
            if (last)
              throw new Unfinished(
                error,
                outcome((report ?? last) as Reply),
                reports(),
              );
            throw error;
          }
          request.lastFailure = lastFailure.slice(0, 500);
          steps.add('retry', lastFailure);
          await pause(attempt);
          signal.throwIfAborted();
        }
      signal.throwIfAborted();
      if (over) throw new Error('Stopped');
      // From here on there is something to keep when the user stops it.
      if (endless && !last) options.endless?.();
      last = result;
      lastFailure = '';
      if (result.brief) desk.rewrite((brief = result.brief));
      let working = false;
      if (result.sections?.length || result.documentTitle) {
        const sections = changeSections(
          writing.sections,
          result.sections ?? [],
        );
        working = JSON.stringify(sections) !== JSON.stringify(writing.sections);
        writing = { title: result.documentTitle || writing.title, sections };
        wrote = true;
        // Changed parts are worth opening again.
        if (working) looked.clear();
        if (working)
          steps.add(
            'wrote',
            result.sections.map(({ title }) => title).join(', '),
          );
      }
      if (result.brief || result.sections?.length)
        options.progress?.({ ...(brief && { brief }), writing });
      if (notes && result.notes?.length) {
        const { changes, saved } = notes.save(
          result.notes,
          seen,
          desk.elements,
          desk.here,
        );
        // The vault keeps what it could not send yet.
        saved.catch(() => {});
        remembered = joinChanges(remembered, changes);
        const titles = joinChanges([], changes).map(({ after }) => after.title);
        if (titles.length) steps.add('noted', titles.join(', '));
      }
      const switched =
        !!choices && !!result.model && models!.change(result.model);
      const rethought =
        !!choices && !!result.effort && models!.think(result.effort);
      const changed = switched || rethought;
      if (changed) steps.add('model', atWork());
      const tasks = canDelegate
        ? (result.subagents ?? [])
            .map(({ report, task, ...rest }) => ({
              ...rest,
              task: report ? `${task}\n\nYour report: ${report}` : task,
            }))
            .filter(
              ({ task }) => !sent.some((earlier) => earlier.task === task),
            )
        : [];
      about = `${result.answer}\n${result.notes?.map(({ title = '' }) => title).join('\n') ?? ''}`;
      const wanted = (result.read ?? []).filter(
        (url) =>
          addresses().has(url) ||
          (!opened.has(url) && options.from?.saw?.(url)),
      );
      const queries = result.search ?? [];
      const online = canGoOn && (queries.length || result.read?.length);
      const busy = crew.open();
      if (
        canDelegate &&
        result.subagents?.length &&
        !tasks.length &&
        !busy.length
      )
        delegates = false;
      const ending = busy.filter(
        ({ task }) =>
          result.stopSubagents?.includes('all') ||
          result.stopSubagents?.includes(subagentId(task)),
      );
      if (ending.length) {
        steps.add('stopped', ending.map(({ task }) => task.title).join(', '));
        crew.stop(ending.map(({ task }) => task));
      }
      if (
        !online &&
        !(canOpen && result.open?.length) &&
        !working &&
        !changed &&
        !ending.length &&
        !(canDelegate && result.subagents?.length)
      ) {
        // Not the end while some are at work: it waits for them.
        if (busy.length) {
          if (result.questions?.length) questions?.ask(result.questions);
          await rest(result.checkAfter);
          continue;
        }
        if (on && !result.stop) {
          // A report, not the end: the user decides about that.
          report = result;
          keep(result);
          if (result.questions?.length) questions?.ask(result.questions);
          idle++;
          opens = true;
          problem =
            `You ended, but the user wants you to go on until they stop you. Take a new angle or topic now. Searched last: ${searched.slice(-12).join('; ')}`.slice(
              0,
              500,
            );
          phase?.('sending');
          continue;
        }
        // Something was added while this answer was written: once more.
        if (options.additions && !options.additions.close()) {
          unsent = result.answer.slice(0, 24_000);
          phase?.('sending');
          continue;
        }
        return outcome(result);
      }
      if (result.questions?.length) questions?.ask(result.questions);
      if (canOpen && result.open?.length) {
        const found = desk.open(result.open);
        if (found.length) {
          steps.add('opened', found.join(', '));
          // The same few things in turns: after a few times it has to answer.
          if (found.some((title) => !looked.has(title))) idle = 0;
          else if (++idle >= AGENT_LOOP.idle) opens = false;
          found.forEach((title) => looked.add(title));
        }
        // Nothing there that it does not have already.
        else opens = false;
      }
      if (tasks.length) {
        sent = [
          ...sent,
          ...tasks.map(({ title, task, model, effort }) => ({
            id: crypto.randomUUID(),
            title: title || task.replace(/\s+/g, ' ').slice(0, 80),
            task,
            ...(model && { model }),
            ...(effort && { effort }),
          })),
        ];
        const added = sent.slice(-tasks.length);
        steps.add(
          'subagents',
          `${added.length} (${added.map(({ title }) => title).join(', ')})`,
        );
        const team = sent.map(({ title }) => title);
        for (const task of added) briefed.set(task, { brief, team });
        crew.send(added);
      }
      if (online) problem = '';
      // What one reply asks for does not wait for each other.
      const progressed = online ? await lookUp(queries, wanted) : false;
      if (tasks.length) await rest(result.checkAfter);
      else if (ending.length) idle = 0;
      else if (changed && !working && !online && !result.open?.length) idle++;
      if (!online) continue;
      if (result.read?.length && !wanted.length)
        problem ||=
          'These addresses were already read or are not in reference.addresses.';
      // Going round in circles: after a few times it has to answer.
      idle = progressed || tasks.length || ending.length ? 0 : idle + 1;
      // Hours of work must not fill the memory of the device.
      web.splice(0, web.length - 60);
      links.splice(0, links.length - 40);
      phase?.('sending');
    }
  };
  const work = loop().finally(() => {
    signal.removeEventListener('abort', endCrew);
    // Nobody waits for their reports any more, if a search ended it.
    crewSignal.abort();
  });
  if (!options.ended) return work;
  const stopped = options.ended.then(() => {
    over = true;
    crewSignal.abort();
    options.helpers?.([]);
    // The latest report; before there is one, what it was doing.
    return outcome((report ?? last)!);
  });
  work.catch(() => {});
  return Promise.race([work, stopped]);
}
