// Daily tasks of projects: reminders, and websites read once a day and
// compared with the day before. Everything runs in the user's browser (the
// browser extension reads the pages); results live in the encrypted vault.
import { z } from 'zod';
import type { PageLink } from './web-links';
import { dateSchema, type Project, type Routine } from './model';

export const ROUTINE_RUNS = {
  /** Characters of new text kept per page and run. */
  newChars: 4_000,
  /** Characters of a page kept to compare with the next day. */
  pageChars: 20_000,
  /** Runs kept in the vault, newest first. */
  kept: 300,
} as const;

export const routineRunPageSchema = z.strictObject({
  url: z.string().max(2_000),
  title: z.string().max(300),
  /** Lines that were not on the page at the last check. */
  newText: z.string().max(ROUTINE_RUNS.newChars),
  /** The first check has nothing to compare with. */
  first: z.boolean(),
  error: z.string().max(300).optional(),
});
export type RoutineRunPage = z.infer<typeof routineRunPageSchema>;

export const routineRunSchema = z.strictObject({
  id: z.uuid(),
  projectId: z.uuid(),
  routineId: z.uuid(),
  date: dateSchema,
  project: z.string().max(300),
  title: z.string().max(300),
  /** For reminders: the reminder text; for websites: what to look for. */
  note: z.string().max(1_000),
  pages: z.array(routineRunPageSchema).max(3),
  /** The assistant's summary of the new text, when it could be asked. */
  summary: z.string().max(8_000).nullable(),
  ranAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
});
export type RoutineRun = z.infer<typeof routineRunSchema>;

/** The text a page had at the last check. */
export const routinePageSchema = z.strictObject({
  id: z.string().min(1).max(2_100),
  text: z.string().max(ROUTINE_RUNS.pageChars),
  checkedAt: z.iso.datetime(),
});
export type RoutinePage = z.infer<typeof routinePageSchema>;
export const routinePageId = (routineId: string, url: string) =>
  `${routineId} ${url}`;

/** A project is ongoing from its start until its deadline. */
const ongoing = (project: Project, today: string) =>
  project.dates.startDate <= today &&
  (project.dates.deadline === null || project.dates.deadline >= today);

/** Active daily tasks of ongoing projects that have not run today. */
export function routinesDue(
  projects: Project[],
  runs: Pick<RoutineRun, 'routineId' | 'date'>[],
  today: string,
) {
  const ran = new Set(
    runs.filter(({ date }) => date === today).map(({ routineId }) => routineId),
  );
  return projects
    .filter((project) => ongoing(project, today))
    .flatMap((project) =>
      (project.routines ?? [])
        .filter((routine) => routine.active && !ran.has(routine.id))
        .map((routine) => ({ project, routine })),
    );
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 3);

/**
 * What is new on a page since the last check: lines that were not there
 * before, in page order. The first check returns the start of the page.
 */
export function newPageText(previous: string | undefined, current: string) {
  if (previous === undefined)
    return {
      first: true,
      newText: lines(current).join('\n').slice(0, ROUTINE_RUNS.newChars),
    };
  const seen = new Set(lines(previous));
  const added = [...new Set(lines(current))].filter((line) => !seen.has(line));
  return {
    first: false,
    newText: added.join('\n').slice(0, ROUTINE_RUNS.newChars),
  };
}

/** The assistant's task for summarizing one daily check. */
export function routineSummaryTask(project: Project, routine: Routine) {
  return [
    `Daily check "${routine.title}" for the project "${project.name}".`,
    routine.note
      ? `What the user is looking for: ${routine.note}`
      : 'Summarize what is new.',
    "reference.links holds, for each page, only the lines that are new since the last check (the whole start of the page on the first check). Reply with a short summary in the user's language: the relevant new items as a list with their links where available, or one sentence saying that nothing relevant is new. Ignore navigation, ads and unrelated text.",
    'A line may end with its link in angle brackets. If new items are something the user wants to apply to (jobs, internships, scholarships, flats…) and fit what the user is looking for, return the best of them (at most 5) as "applications": [{"title": "...", "organization": "...", "url": "the item\'s own link, copied exactly", "reason": "one sentence on why it fits"}]; the app asks the user about each. Never build a link yourself: without its own link, an item only goes into the summary. Do not repeat items from applications in the summary.',
    'If nothing in the new lines is relevant to the user, or everything relevant is already in applications, also return "nothingNew": true.',
  ].join('\n');
}

/** New lines with the link each one belongs to, for the assistant. */
export function linesWithLinks(newText: string, links: PageLink[]) {
  const texts = links.map(({ text, url }) => ({
    text: text.replace(/\s+/g, ' ').trim(),
    url,
  }));
  const used = new Set<string>();
  return newText
    .split('\n')
    .map((line) => {
      const link =
        texts.find(({ text }) => text === line) ??
        texts.find(
          ({ text }) =>
            (line.length >= 5 && text.includes(line)) ||
            (text.length >= 5 && line.includes(text)),
        );
      if (!link || used.has(link.url)) return line;
      used.add(link.url);
      return `${line} <${link.url}>`;
    })
    .join('\n');
}

/** A website check that found nothing and had no problem: not shown. */
export const quietRun = (run: Pick<RoutineRun, 'pages'>) =>
  run.pages.length > 0 &&
  run.pages.every((page) => !page.newText && !page.error);
