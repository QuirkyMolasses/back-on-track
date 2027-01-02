// How a request is put together: one loop for all, and parts that can be
// switched one by one.
import type { Brief } from './agent-brief';
import { shorten } from './shorten';

export const CONTEXT_PARTS = [
  /** The last messages word for word; the brief stands for the rest. */
  'summary',
  /** The core note and the few notes that fit; the others are listed. */
  'memory',
  /** A few document excerpts; researches, mails and projects are listed. */
  'excerpts',
  /** From what never changes to what changes with every step. */
  'order',
  /** Subagents get what fits their task, and one summary for all of them. */
  'subagents',
] as const;
export type ContextPart = (typeof CONTEXT_PARTS)[number];
export type ContextPlan = Record<ContextPart, boolean>;
const all = (on: boolean) =>
  Object.fromEntries(CONTEXT_PARTS.map((part) => [part, on])) as ContextPlan;
/** Hands over as much as fits. */
export const FULL: ContextPlan = all(false);
/** Hands over little and lists the rest to be opened. */
export const LEAN: ContextPlan = all(true);

/** How every chat and session works. Switching: swap these two. */
export const CURRENT: ContextPlan = LEAN;
/** What the experimental chat beside the assistant tries out. */
export const EXPERIMENTAL: ContextPlan = FULL;

export const LEAN_SIZE = {
  /** Messages kept word for word. */
  turns: 3,
  /** Notes besides the pinned ones, and their characters. */
  notes: 6,
  noteChars: 9_000,
  /** Document excerpts: always the first number, more only if they fit. */
  excerpts: { least: 3, most: 5 },
  /** Mails that stay in the request; the others are listed. */
  mails: 3,
  shared: 8_000,
} as const;

/** What is only listed, by its id in the table of contents. */
export const LISTED = { projects: 'projects', check: 'memory-check' } as const;

/** Sent when parts the rules describe are only listed. */
export const LISTED_NOTE =
  'To keep this request small, parts of the reference that the rules describe are only listed in reference.contents, and "listed" names them: "projects" is what the rules call reference.projects, "library" the external agent\'s researches ("research:..."), "mail" older emails ("mail:..."). Nothing is missing because it does not exist: open what the task needs, or look for it with "find:", before you say that you do not know it.';

/** Sent to a subagent with the summary all of them share. */
export const SHARED_NOTE =
  'reference.shared is what the agent that sent you knows about the whole work; all its subagents have the same. It is background for your task, not another task. Notes and documents were picked by your task; everything else within reach can be opened or found. The others sent for the same work are named in it. What they know and have read so far is in reference.contents as "subagent:...", what they reported as "report:...", and "find:" looks into both: look there before you search for something that another part covers. If what you find contradicts one of them, say so in your report.';

/** The same for all subagents sent at the same time. */
export const sharedSummary = (
  question: string,
  brief: Brief | undefined,
  /** The titles of all of them. */
  team: string[] = [],
) => {
  const pointers = [...(brief?.now ?? []), ...(brief?.later ?? [])].flatMap(
    ({ what, ids }) => (ids.length ? [`- ${what}: ${ids.join(', ')}`] : []),
  );
  return shorten(
    [
      `The user asked: ${shorten(question, 3_000)}`,
      ...(brief?.goal ? [`Goal: ${brief.goal}`] : []),
      ...(brief?.known.length
        ? [`Known:\n${brief.known.map((line) => `- ${line}`).join('\n')}`]
        : []),
      ...(brief?.questions.length
        ? [`Open:\n${brief.questions.map((line) => `- ${line}`).join('\n')}`]
        : []),
      ...(brief?.dropped.length
        ? [
            `Ruled out already:\n${brief.dropped
              .map(({ what, why }) => `- ${what}: ${why}`)
              .join('\n')}`,
          ]
        : []),
      ...(pointers.length
        ? [`Where it stands, to open:\n${pointers.join('\n')}`]
        : []),
      ...(team.length > 1
        ? [
            `Sent out for this, you are one of them:\n${team
              .map((title) => `- ${title}`)
              .join('\n')}`,
          ]
        : []),
    ].join('\n\n'),
    LEAN_SIZE.shared,
  );
};
