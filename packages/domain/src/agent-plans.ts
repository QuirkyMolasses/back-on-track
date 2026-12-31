import { z } from 'zod';
import {
  dateSchema,
  everyDaysSchema,
  ROUTINE,
  routineUrlSchema,
  type Project,
} from './model';

/**
 * What the assistant may propose besides memories: a new project with its
 * deliverables and deadlines, and follow-up questions it needs answered.
 * The app shows each proposal; nothing is created until the user agrees.
 */
export const AGENT_PLANS = {
  deliverables: 30,
  /** Per reply, so that one broken reply cannot flood the overview. */
  questions: 30,
  questionChars: 500,
} as const;

export const projectProposalSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  startDate: dateSchema.optional(),
  deadline: dateSchema.nullable().optional(),
  deliverables: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(300),
        due: dateSchema.optional(),
        weight: z.number().min(0.01).max(10_000).optional(),
      }),
    )
    .max(AGENT_PLANS.deliverables)
    .default([]),
  /** Routines: reminders, or websites to check, every day or every few days. */
  routines: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(300),
        urls: z.array(z.string().max(2_000)).max(ROUTINE.urls).default([]),
        note: z.string().trim().max(ROUTINE.note).default(''),
        /** An impossible rhythm does not cost the whole offer. */
        everyDays: everyDaysSchema.optional().catch(undefined),
        agent: z.literal(true).optional().catch(undefined),
      }),
    )
    .max(5)
    .default([]),
});
export type ProjectProposal = z.infer<typeof projectProposalSchema>;

export const agentQuestionSchema = z
  .string()
  .trim()
  .min(1)
  .max(AGENT_PLANS.questionChars);

/** Sent with every agent request, whatever system prompt the user has set. */
export const AGENT_PLANNING_NOTE =
  'reference.today is today\'s date. reference.projects lists the user\'s projects with their deliverables, due dates and deadlines; reference.questions lists questions you asked earlier and the user\'s answers; one with "open": true is not answered yet. The user still sees it and can answer it at any time, so do not repeat it. When the user wants to start something new (a goal, application, course, piece of work), offer a project: return "project": {"name": "...", "startDate": "YYYY-MM-DD", "deadline": "YYYY-MM-DD or null", "deliverables": [{"title": "...", "due": "YYYY-MM-DD", "weight": 1}]} with concrete, checkable deliverables and realistic due dates between today and the deadline. If something should happen again and again while the project runs, add "routines": [{"title": "...", "urls": ["https://..."], "note": "...", "everyDays": 1}] (at most 5; everyDays is the number of days from one time to the next, 1 for daily, 4 for every 4 days, at most 365): with urls (at most 3 public https pages, e.g. job boards or listings) the app reads those pages in that rhythm and you will summarize what is new according to "note" (what to look for); without urls it is a reminder whose text is "note". With "agent": true you work on the project\'s goal yourself in that rhythm (research, drafts, preparation), and "note" says what to concentrate on; offer one such routine whenever your own regular work would bring the goal closer. Choosing the pages is your job: never ask the user which websites, companies or addresses to check. Take them from what the user gave, reference.web and reference.links, or well-known sites whose address you are sure of, and say in the answer which pages you chose so the user can change them. The pages are read without a login, so prefer public listing pages over sites that need an account (such as LinkedIn). Never invent an address; if you have no certain one, use the site\'s public start page or leave the routine out and say so. The user reviews it before anything is created. When you need information to answer or plan well, return "questions": ["..."] (at most 3 short questions, unless the task allows more) instead of guessing, but only about things the user alone knows (goals, preferences, location, dates), never about what you can choose or look up yourself; leave questions out when you do not need anything. You may ask in any reply, also together with search, read or open while you are still working: the user sees the question at once, but do not wait. Go on with the most sensible assumption and say later what you assumed. Answers appear in reference.questions or reference.added as soon as they are given; then use them and correct what you had assumed. Never ask the same thing twice.';

/** A proposal as a project, ready to be added to the workspace. */
export function projectFromProposal(
  proposal: ProjectProposal,
  today: string,
): Project {
  const startDate =
    proposal.startDate && proposal.startDate <= today
      ? proposal.startDate
      : (proposal.startDate ?? today);
  const deadline =
    proposal.deadline && proposal.deadline >= startDate
      ? proposal.deadline
      : null;
  return {
    id: crypto.randomUUID(),
    name: proposal.name.slice(0, 300),
    dates: { startDate, deadline },
    deliverables: proposal.deliverables.map((deliverable) => ({
      id: crypto.randomUUID(),
      title: deliverable.title,
      weight: deliverable.weight ?? 1,
      completedOn: null,
      ...(deliverable.due && { due: deliverable.due }),
    })),
    ...(proposal.routines.length && {
      routines: proposal.routines.map((routine) => ({
        id: crypto.randomUUID(),
        title: routine.title,
        // Addresses that are not public https:// pages are dropped.
        urls: routine.urls.filter(
          (url) => routineUrlSchema.safeParse(url).success,
        ),
        note: routine.note,
        active: true,
        ...(routine.agent && { agent: true as const }),
        ...((routine.everyDays ?? 1) > 1 && { everyDays: routine.everyDays }),
      })),
    }),
  };
}

/** The user's projects as the agent sees them: short and without ids. */
export function projectsForAgent(projects: Project[], today: string) {
  return projects
    .filter(
      (project) =>
        project.deliverables.some((d) => d.completedOn === null) ||
        (project.dates.deadline !== null && project.dates.deadline >= today),
    )
    .slice(0, 30)
    .map((project) => ({
      name: project.name.slice(0, 200),
      startDate: project.dates.startDate,
      deadline: project.dates.deadline,
      deliverables: project.deliverables.slice(0, 40).map((d) => ({
        title: d.title.slice(0, 200),
        ...(d.due && { due: d.due }),
        done: d.completedOn !== null,
      })),
      ...(project.routines?.length && {
        routines: project.routines.slice(0, 10).map((routine) => ({
          title: routine.title.slice(0, 200),
          sites: routine.urls.length,
          active: routine.active,
          ...(routine.everyDays && { everyDays: routine.everyDays }),
        })),
      }),
    }));
}

export const agentProjectSchema = z.strictObject({
  name: z.string().max(200),
  startDate: dateSchema,
  deadline: dateSchema.nullable(),
  deliverables: z
    .array(
      z.strictObject({
        title: z.string().max(200),
        due: dateSchema.optional(),
        done: z.boolean(),
      }),
    )
    .max(40),
  routines: z
    .array(
      z.strictObject({
        title: z.string().max(200),
        sites: z.number().int().min(0).max(3),
        active: z.boolean(),
        everyDays: everyDaysSchema.optional(),
      }),
    )
    .max(10)
    .optional(),
});

export const assistantQuestionSchema = z.strictObject({
  id: z.uuid(),
  scope: z.string().max(100),
  chatId: z.uuid(),
  question: z.string().min(1).max(AGENT_PLANS.questionChars),
  askedAt: z.iso.datetime(),
  answer: z.string().max(4_000).nullable(),
  answeredAt: z.iso.datetime().nullable(),
});
export type AssistantQuestion = z.infer<typeof assistantQuestionSchema>;

export type AgendaItem = {
  kind: 'deliverable' | 'deadline';
  projectId: string;
  project: string;
  title: string;
  date: string;
  /** Days from today; negative when overdue. */
  days: number;
};

/**
 * The daily check-in: open deliverables that are overdue or due within a
 * week, and project deadlines within two weeks, soonest first.
 */
export function dailyAgenda(projects: Project[], today: string): AgendaItem[] {
  const days = (date: string) =>
    Math.round(
      (Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) /
        86_400_000,
    );
  const items: AgendaItem[] = [];
  for (const project of projects) {
    const open = project.deliverables.filter((d) => d.completedOn === null);
    for (const deliverable of open)
      if (deliverable.due && days(deliverable.due) <= 7)
        items.push({
          kind: 'deliverable',
          projectId: project.id,
          project: project.name,
          title: deliverable.title,
          date: deliverable.due,
          days: days(deliverable.due),
        });
    const deadline = project.dates.deadline;
    if (
      deadline &&
      (open.length > 0 || project.deliverables.length === 0) &&
      days(deadline) <= 14
    )
      items.push({
        kind: 'deadline',
        projectId: project.id,
        project: project.name,
        title: project.name,
        date: deadline,
        days: days(deadline),
      });
  }
  return items.sort(
    (a, b) => a.days - b.days || a.project.localeCompare(b.project),
  );
}
