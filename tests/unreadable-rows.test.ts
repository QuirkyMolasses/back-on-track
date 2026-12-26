import { expect, it } from 'vitest';
import { assistantContentApi } from '../apps/web/src/assistant-content-api';
import { memoryNote } from '../packages/domain/src/memory';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';

const at = '2026-12-26T12:00:00.000Z';
const id = (number: number) => `${number}0000000-0000-4000-8000-000000000000`;
const chat = (number: number, more: object = {}) => ({
  ...{ id: id(number), scope: 'personal', title: `Chat ${number}` },
  ...{ created_at: at, updated_at: at },
  turns: [{ question: 'q', answer: 'a', sources: [], at }],
  ...more,
});
const note = (number: number, more: object = {}) => ({
  ...memoryNote({
    ...{ id: id(number), place: 'global', title: `Note ${number}` },
    ...{ text: 'Text', savedAt: at },
  }),
  ...more,
});
/** Saved by a version that knows more than this one. */
const newer = { added_later: { by: 'a newer version' } };

const start = (tables: Record<string, object[]>) => {
  const database = new PrivateContentDatabase('owner', { version: 1, tables });
  const call = (route: string, method: string, body?: unknown) =>
    assistantContentApi(database, route, method, body);
  return { database, call };
};

it('keeps what a newer version saved through every kind of change', () => {
  const { database, call } = start({
    assistant_chats: [chat(1, newer), chat(2)],
    memory_notes: [note(3, newer), note(4)],
  });
  // Not shown, but not lost either.
  expect(call('/api/assistant/chats', 'GET')!.chats).toHaveLength(1);
  call('/api/assistant/chats', 'PUT', chat(5));
  call('/api/assistant/chats', 'DELETE', { id: id(2) });
  call('/api/memory', 'PUT', [note(6)]);
  call('/api/memory', 'DELETE', { id: id(4) });
  expect(database.peekRows('assistant_chats')).toContainEqual(chat(1, newer));
  expect(database.peekRows('memory_notes')).toContainEqual(note(3, newer));
  expect(database.peekRows('assistant_chats')).toHaveLength(2);
});

it('deletes on request also what it cannot read', () => {
  const { database, call } = start({ assistant_chats: [chat(1, newer)] });
  call('/api/assistant/chats', 'DELETE', { id: id(1) });
  expect(database.peekRows('assistant_chats')).toHaveLength(0);
});
