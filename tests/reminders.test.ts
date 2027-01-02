import { expect, it } from 'vitest';
import { agentResultSchema } from '../packages/domain/src/agent';
import { readAgentReply } from '../packages/domain/src/agent-reply';
import {
  changedReminders,
  reminderDone,
  reminderSchema,
  remindersDue,
  remindersForAgent,
  type OfferedReminder,
  type Reminder,
} from '../packages/domain/src/reminders';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';

const today = '2027-01-02';
const now = '2027-01-02T09:00:00.000Z';
const chatId = '11111111-1111-4111-8111-111111111111';
const from = { scope: 'personal', chatId };
const set = (
  offers: OfferedReminder[],
  known: Reminder[] = [],
  scope = 'personal',
) => changedReminders(offers, known, { scope, chatId }, today, now);

it('sets a reminder without any project, today or later', () => {
  const made = set([
    { text: 'Call the bank' },
    { text: 'Renew the ticket', on: '2027-01-09' },
    { text: 'Too late', on: '2026-12-01' },
    { text: 'call  the BANK' },
  ]);
  made.forEach((reminder) => reminderSchema.parse(reminder));
  expect(made.map(({ text, date }) => [text, date])).toEqual([
    ['Call the bank', today],
    ['Renew the ticket', '2027-01-09'],
    ['Too late', today],
  ]);
  expect(remindersDue(made, today)).toHaveLength(2);
  expect(remindersDue(made, '2027-01-09')).toHaveLength(3);
});

it('comes back in its rhythm and ends when done', () => {
  const [weekly] = set([{ text: 'Water', on: today, everyDays: 7 }]);
  expect(reminderDone(weekly!, today, now)).toMatchObject({
    ...{ date: '2027-01-09', doneAt: null },
  });
  // Missed for a while: the next day of the same rhythm.
  expect(reminderDone(weekly!, '2027-01-20', now).date).toBe('2027-01-23');
  const [once] = set([{ text: 'Once' }]);
  expect(reminderDone(once!, today, now).doneAt).toBe(now);
});

it('lets the assistant change and take off what it can reach', () => {
  const known = [
    ...set([{ text: 'Water', everyDays: 7 }]),
    ...set([{ text: 'Thesis' }], [], 'project:x'),
  ];
  const [water, thesis] = remindersForAgent(known, 'personal');
  expect(water).toMatchObject({ text: 'Water', on: today, everyDays: 7 });
  const [moved] = set([{ id: water!.id, on: '2027-01-05' }], known);
  expect(moved).toEqual({ ...known[0], date: '2027-01-05' });
  const [single] = set([{ id: water!.id, everyDays: 0 }], known);
  expect(single).not.toHaveProperty('everyDays');
  expect(set([{ id: thesis!.id, done: true }], known)[0]!.doneAt).toBe(now);
  // A project reaches only its own; unknown ids set nothing new.
  expect(remindersForAgent(known, 'project:x')).toHaveLength(1);
  expect(set([{ id: water!.id, done: true }], known, 'project:x')).toEqual([]);
  expect(set([{ id: '99999999', text: 'Ghost' }], known)).toEqual([]);
});

it('counts in a reply only where reminders are possible', () => {
  const raw = JSON.stringify({
    answer: 'I will remind you.',
    reminders: [
      { text: 'Call', on: 'someday', everyDays: 900 },
      { on: today },
      'text',
    ],
  });
  const context = {
    global: { documents: '' },
    project: { documents: '' },
  };
  expect(readAgentReply(raw, { context })).not.toHaveProperty('reminders');
  expect(
    readAgentReply(raw, { context: { ...context, reminders: [] } })!.reminders,
  ).toEqual([{ text: 'Call' }]);
  expect(
    agentResultSchema.parse({
      answer: 'x',
      reminders: [{ text: 'word '.repeat(300) }],
    }).reminders![0]!.text!.length,
  ).toBeLessThanOrEqual(500);
});

it('is stored in the vault', async () => {
  const database = new PrivateContentDatabase(chatId, {
    ...{ version: 1, tables: {} },
  });
  const path = '/api/assistant/reminders';
  const [reminder] = changedReminders(
    ...([
      [{ text: 'Call' }],
      [],
      from,
      today,
      now,
    ] as const satisfies Parameters<typeof changedReminders>),
  );
  await privateContentApi(database, path, 'PUT', [reminder]);
  expect(await privateContentApi(database, path, 'GET')).toEqual({
    reminders: [reminder],
  });
});
