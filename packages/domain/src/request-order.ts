// Puts a request in an order in which services can reuse what they have read:
// what never changes first, then what is the same for the whole question, then
// a log that only grows, and last what is different with every step.
import { z } from 'zod';
import type { AgentContext } from './agent';

/** How one request continues the earlier ones of the same agent. */
export const requestOrderSchema = z.strictObject({
  /** Rules from the first request, by name; later ones are in the log. */
  rules: z.array(z.string().max(40)).max(60),
  /** Entries of the table of contents from the first request. */
  contents: z.array(z.number().int().nonnegative()).max(400),
  /** "web:3" is the fourth of reference.web; "rules:links" a rule. */
  log: z.array(z.string().max(60)).max(2_000),
});
export type RequestOrder = z.infer<typeof requestOrderSchema>;

/** Lists of the reference that grow while it works. */
const GROWING = ['contents', 'web', 'links', 'opened', 'subagents', 'added'];
/** The same for the whole question, in this order. */
const STEADY = [
  ...['today', 'memoryPlaces', 'listed', 'projects', 'shared', 'library'],
  ...[
    'mail',
    'reminders',
    'work',
    'form',
    'memory',
    'global',
    'project',
    'history',
  ],
];
/** Rules about something that is only there for a moment. */
const MOMENTARY = new Set(['noResults', 'failure', 'crew']);
/** Comes and goes with the subagents. */
const passing = (entry: unknown) =>
  /^subagent:/.test((entry as { id?: string }).id ?? '');

const ORDER_NOTE =
  'The reference has three parts. "reference" holds what is the same for the whole task. "log" goes on with it, oldest first: each entry belongs to the part of the reference its "in" names ("web", "links", "opened", "subagents", "added", "contents" are the lists the rules call reference.web and so on; "rules" adds a rule). "now" is the rest of the reference as it is at this moment, with what you may do in this reply: without canSearch, canOpen or canDelegate there, you cannot do that now.';

type Rules = Record<string, unknown>;
const listOf = (context: AgentContext, name: string) =>
  ((context as Record<string, unknown>)[name] as unknown[] | undefined) ?? [];

/** Remembers one agent's requests, to continue them. */
export function orderKeeper() {
  let first: { rules: string[]; contents: string[] } | null = null;
  let log: string[] = [];
  return (rules: Rules, context: AgentContext): RequestOrder => {
    /** What can be in the log, by its content, and where it is now. */
    const there = new Map<string, string>();
    for (const name of Object.keys(rules))
      if (!MOMENTARY.has(name)) there.set(`rules ${name}`, `rules:${name}`);
    for (const name of GROWING)
      listOf(context, name).forEach((entry, index) => {
        if (!passing(entry))
          there.set(`${name} ${JSON.stringify(entry)}`, `${name}:${index}`);
      });
    const keys = [...there.keys()];
    first ??= {
      rules: keys.filter((key) => key.startsWith('rules ')),
      contents: keys.filter((key) => key.startsWith('contents ')),
    };
    const head = new Set([...first.rules, ...first.contents]);
    // A rule stays even if its occasion has passed for now.
    log = log.filter((key) => key.startsWith('rules ') || there.has(key));
    const logged = new Set(log);
    log.push(...keys.filter((key) => !head.has(key) && !logged.has(key)));
    return {
      rules: first.rules.map((key) => key.slice('rules '.length)),
      contents: first.contents.flatMap((key) => {
        const place = there.get(key);
        return place ? [Number(place.split(':')[1])] : [];
      }),
      log: log.map((key) => there.get(key) ?? key.replace(' ', ':')),
    };
  };
}

/** The message of a request in that order. */
export function inOrder(
  { rules: kept, contents, log }: RequestOrder,
  input: {
    instructions: string;
    task: string;
    rules: Rules;
    /** Any rule, also one whose occasion has passed. */
    text: (name: string) => string;
    context: AgentContext;
  },
) {
  const { rules, text, context } = input;
  const all = context as Record<string, unknown>;
  const placed = new Set([
    ...contents.map((index) => `contents:${index}`),
    ...log,
  ]);
  const headRules = new Set(kept);
  const steady = Object.fromEntries(
    STEADY.flatMap((name) => {
      if (all[name] === undefined) return [];
      if (name !== 'memory') return [[name, all[name]]];
      // The pinned notes are the same for every question.
      const { pinned, notes, ...rest } = context.memory!;
      return [[name, { pinned, notes, ...rest }]];
    }),
  );
  const now: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(all)) {
    if (STEADY.includes(name) || value === undefined) continue;
    if (!GROWING.includes(name)) now[name] = value;
    else {
      const rest = listOf(context, name).filter(
        (_, index) => !placed.has(`${name}:${index}`),
      );
      if (rest.length) now[name] = rest;
    }
  }
  const late = Object.entries(rules).filter(
    ([name]) => !headRules.has(name) && !placed.has(`rules:${name}`),
  );
  return {
    order: ORDER_NOTE,
    rules: Object.fromEntries(kept.map((name) => [name, text(name)])),
    instructions: input.instructions,
    reference: {
      ...steady,
      ...(contents.length && {
        contents: contents.map((index) => listOf(context, 'contents')[index]),
      }),
    },
    task: input.task,
    log: log.map((entry) => {
      const [name = '', at = ''] = entry.split(':');
      if (name === 'rules') return { in: name, [at]: text(at) };
      const value = listOf(context, name)[Number(at)];
      return typeof value === 'string'
        ? { in: name, text: value }
        : { in: name, ...(value as object) };
    }),
    now: { ...(late.length && { rules: Object.fromEntries(late) }), ...now },
  };
}
