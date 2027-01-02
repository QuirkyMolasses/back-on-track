// Reminders the assistant sets by itself. They belong to no project: each has
// a day, a text and perhaps a rhythm, and is on the overview from that day on
// until it is done.
import { z } from 'zod';
import { addDays, dayNumber } from './dates';
import { dateSchema, everyDaysSchema } from './model';
import { shorten } from './shorten';

export const REMINDERS = {
  text: 500,
  /** Per reply. */
  offers: 20,
  kept: 500,
  /** Waiting ones the assistant is told about. */
  told: 50,
  /** Characters of an id the assistant sees. */
  id: 8,
} as const;

const reminderText = z
  .string()
  .trim()
  .min(1)
  .transform((text) => shorten(text, REMINDERS.text));
/** A new reminder, or with an id a change to one. */
export const offeredReminderSchema = z
  .object({
    id: z.string().min(REMINDERS.id).max(40).optional().catch(undefined),
    text: reminderText.optional().catch(undefined),
    on: dateSchema.optional().catch(undefined),
    /** 0 ends the rhythm of an existing one. */
    everyDays: z
      .union([everyDaysSchema, z.literal(0)])
      .optional()
      .catch(undefined),
    done: z.literal(true).optional().catch(undefined),
  })
  .refine(({ id, text }) => id || text);
export type OfferedReminder = z.infer<typeof offeredReminderSchema>;

export const reminderSchema = z.strictObject({
  id: z.uuid(),
  /** The chat or session it comes from. */
  scope: z.string().max(100),
  chatId: z.uuid(),
  text: z.string().min(1).max(REMINDERS.text),
  /** The next day it is shown. */
  date: dateSchema,
  everyDays: everyDaysSchema.optional(),
  createdAt: z.iso.datetime(),
  doneAt: z.iso.datetime().nullable(),
});
export type Reminder = z.infer<typeof reminderSchema>;

/** What the assistant is told; there when it may set reminders. */
export const agentRemindersSchema = z
  .array(
    z.strictObject({
      id: z.string().max(REMINDERS.id),
      text: z.string().max(REMINDERS.text),
      on: dateSchema,
      everyDays: everyDaysSchema.optional(),
    }),
  )
  .max(REMINDERS.told);

/** Sent when the assistant may set reminders. */
export const AGENT_REMINDERS_NOTE =
  'You can set reminders yourself; they need no project, deliverable or routine. Return "reminders": [{"text": "...", "on": "YYYY-MM-DD", "everyDays": 7}] with your final answer. From the day "on" (today if left out) the reminder is on the user\'s overview until the user marks it as done; with "everyDays" (1 to 365) it comes back that many days later, leave it out for a reminder that comes once. Set one whenever the user asks to be reminded of something, and do not offer a project for that. Without being asked, set one only if something the user would want to know on a certain day would otherwise be missed. Write the text in the user\'s language so that it can be understood without this chat. A reminder has a day but no time and does not ring: put a time that matters into the text, and if the user wants to be alerted at that time, say that you cannot do that. reference.reminders lists those that are waiting; never set the same one again. To change one, return its "id" with what is different ("everyDays": 0 stops the repetition); to take one off, return its "id" with "done": true, but only if the user wants that or said that it is done.';

const waiting = (reminders: Reminder[]) =>
  reminders
    .filter(({ doneAt }) => doneAt === null)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt),
    );
/** The assistant knows all of them, a project or course only its own. */
const reachable = (reminders: Reminder[], scope: string) =>
  waiting(reminders).filter(
    (reminder) => scope === 'personal' || reminder.scope === scope,
  );

export const remindersForAgent = (reminders: Reminder[], scope: string) =>
  reachable(reminders, scope)
    .slice(0, REMINDERS.told)
    .map(({ id, text, date, everyDays }) => ({
      ...{ id: id.slice(0, REMINDERS.id), text, on: date },
      ...(everyDays && { everyDays }),
    }));

/** Those to show today, the longest waiting first. */
export const remindersDue = (reminders: Reminder[], today: string) =>
  waiting(reminders).filter(({ date }) => date <= today);
/** Those a chat has set, also for later days. */
export const remindersOfChat = (reminders: Reminder[], chatId: string) =>
  waiting(reminders).filter((reminder) => reminder.chatId === chatId);

/** Done for today: a repeated one waits for its next day. */
export function reminderDone(
  reminder: Reminder,
  today: string,
  now: string,
): Reminder {
  const { date, everyDays } = reminder;
  if (!everyDays) return { ...reminder, doneAt: now };
  const passed = Math.max(0, dayNumber(today) - dayNumber(date));
  const rounds = Math.floor(passed / everyDays) + 1;
  return { ...reminder, date: addDays(date, rounds * everyDays) };
}

/** The reminders that are new or different after a reply. */
export function changedReminders(
  offers: OfferedReminder[],
  reminders: Reminder[],
  from: Pick<Reminder, 'scope' | 'chatId'>,
  today: string,
  now: string,
): Reminder[] {
  const known = new Map(
    reachable(reminders, from.scope).map((reminder) => [reminder.id, reminder]),
  );
  const changed = new Map<string, Reminder>();
  const plain = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
  for (const { id, text, on, everyDays, done } of offers) {
    const day = on && on > today ? on : today;
    const before =
      id && [...known.values()].find((reminder) => reminder.id.startsWith(id));
    // An unknown id is no reason to set another one.
    if (id && !before) continue;
    if (!before) {
      if (!text || done) continue;
      const twice = [...known.values()].some(
        (reminder) =>
          plain(reminder.text) === plain(text) && reminder.date === day,
      );
      if (twice) continue;
    }
    const { everyDays: rhythm, ...rest } = before || {
      ...{ id: crypto.randomUUID(), ...from, text: '', date: day },
      ...{ createdAt: now, doneAt: null, everyDays: undefined },
    };
    const repeats = everyDays ?? rhythm;
    const next: Reminder = {
      ...rest,
      ...(text && { text }),
      ...(on && { date: day }),
      ...(repeats && { everyDays: repeats }),
      ...(done && { doneAt: now }),
    };
    known.set(next.id, next);
    changed.set(next.id, next);
  }
  return [...changed.values()];
}
