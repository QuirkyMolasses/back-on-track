// What a question is handed over with from the start, and what is only listed
// to be opened. Which of it, says the plan (packages/domain/src/context-plan.ts).
import type { AgentContext } from '../../../packages/domain/src/agent';
import {
  CURRENT,
  LEAN_SIZE,
  LISTED,
  sharedSummary,
  type ContextPlan,
} from '../../../packages/domain/src/context-plan';
import type { Brief } from '../../../packages/domain/src/agent-brief';
import { matchScores } from '../../../packages/domain/src/memory';
import {
  orderKeeper,
  type RequestOrder,
} from '../../../packages/domain/src/request-order';
import { openableDocuments, textParts, type Openable } from './agent-desk';
import type { readLibrary } from './agent-library';
import {
  documentContext,
  startingExcerpts,
  type Excerpt,
} from './course-context';

/** The documents of a place, and how many characters of them fit. */
export type DocumentReach = {
  excerpts: Excerpt[];
  names: Map<number, string>;
  ids: Map<number, string>;
  limit: number;
};

/** The few excerpts that share the most telling words with a text. */
export function bestExcerpts(
  { excerpts, names }: Pick<DocumentReach, 'excerpts' | 'names'>,
  about: string,
) {
  const { least, most } = LEAN_SIZE.excerpts;
  const scores = matchScores(
    excerpts.map(({ text, source }) => ({
      ...{ title: names.get(source) ?? '', text },
    })),
    about.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [],
  );
  return (
    excerpts
      .map((excerpt, index) => ({ excerpt, index, score: scores[index]! }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, most)
      .filter(({ score }, rank) => rank < least || score > 0)
      // Chosen by how well they fit, but read in their own order.
      .sort((a, b) => a.index - b.index)
      .map(({ excerpt }) => excerpt)
  );
}

/** What a subagent gets instead of what the agent has. */
export type HelperHandover = {
  things: Openable[];
  context: AgentContext;
};

export function handOver(options: {
  plan?: ContextPlan;
  /** For the subagents, if not the same. */
  helperPlan?: ContextPlan;
  reach: DocumentReach;
  /** What the documents are chosen by. */
  about: string;
  /** What the user asked for, for the summary subagents share. */
  question: string;
  context: Pick<AgentContext, 'memoryPlaces' | 'today' | 'projects'>;
  research: Awaited<ReturnType<typeof readLibrary>>;
  mail: AgentContext['mail'] | null;
  chats: Openable[];
}) {
  const { plan = CURRENT, reach, about, context, research, mail } = options;
  const { helperPlan = plan } = options;
  const { projects, ...place } = context;
  const documents = (selected: Excerpt[]) =>
    openableDocuments(reach.excerpts, selected, reach.names, reach.ids);
  /** What is otherwise part of every request. */
  const listing = (mails: NonNullable<typeof mail>['messages']): Openable[] => [
    ...(projects?.length
      ? [
          {
            id: LISTED.projects,
            title: `Projects with deliverables and dates: ${projects
              .map(({ name }) => name)
              .join(', ')}`.slice(0, 160),
            parts: textParts(JSON.stringify(projects, null, 1)),
          },
        ]
      : []),
    ...mails.map((message) => ({
      id: `mail:${message.id}`,
      title:
        `Email to ${message.organization || message.to}, ${message.date}, ${message.status}: ${message.subject}`.slice(
          0,
          160,
        ),
      parts: textParts(JSON.stringify(message, null, 1)),
    })),
    ...(research?.library.memory
      ? [
          {
            id: 'library-memory',
            title: 'What the external agent remembers about the user',
            parts: textParts(research.library.memory),
          },
        ]
      : []),
  ];
  const named = (mails: unknown[]) => [
    ...(projects?.length ? ['projects'] : []),
    ...(research ? ['library'] : []),
    ...(mails.length ? ['mail'] : []),
  ];
  const mails = mail?.messages ?? [];
  const older = mails.slice(LEAN_SIZE.mails);
  const names = named(older);
  // None of their text is in the request.
  const unread = (research?.things ?? []).map((thing) => ({
    ...thing,
    shown: [],
  }));
  const selected = plan.excerpts
    ? bestExcerpts(reach, about)
    : startingExcerpts(reach.excerpts, about, reach.names, reach.limit);
  return {
    /** Sources whose text is there from the start. */
    sources: [...new Set(selected.map(({ source }) => source))].sort(
      (a, b) => a - b,
    ),
    used: plan.excerpts ? [] : (research?.used ?? []),
    things: [
      ...documents(selected),
      ...(plan.excerpts
        ? [...listing(older), ...unread]
        : (research?.things ?? [])),
      ...options.chats,
    ],
    context: {
      ...documentContext(selected),
      ...place,
      ...(plan.excerpts
        ? {
            ...(names.length && { listed: names }),
            ...(mail && {
              mail: {
                ...mail,
                messages: mails.slice(0, LEAN_SIZE.mails),
              },
            }),
          }
        : {
            ...(projects && { projects }),
            ...(research && { library: research.library }),
            ...(mail && { mail }),
          }),
    } satisfies AgentContext,
    forHelper: helperPlan.subagents
      ? (task: string, brief: Brief | undefined): HelperHandover => {
          const chosen = bestExcerpts(reach, task);
          const all = named(mails);
          return {
            things: [
              ...documents(chosen),
              ...listing(mails),
              ...unread,
              ...options.chats,
            ],
            context: {
              ...documentContext(chosen),
              ...place,
              ...(all.length && { listed: all }),
              shared: sharedSummary(options.question, brief),
            },
          };
        }
      : undefined,
  };
}

/** The order of requests, for the agent and each subagent by itself. */
export function requestOrders(plan: ContextPlan = CURRENT, helperPlan = plan) {
  const keepers = new Map<string, ReturnType<typeof orderKeeper>>();
  return (who: string) => {
    if (!(who ? helperPlan : plan).order) return undefined;
    const keeper = keepers.get(who) ?? orderKeeper();
    keepers.set(who, keeper);
    return keeper;
  };
}
export type OrderRequest = (
  ...request: Parameters<ReturnType<typeof orderKeeper>>
) => RequestOrder;
