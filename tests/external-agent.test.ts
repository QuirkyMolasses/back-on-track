import { expect, it } from 'vitest';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import {
  DEFAULT_EXTERNAL_SETTINGS,
  type ExternalChat,
} from '../packages/domain/src/external-agent';

const at = '2026-12-23T10:00:00.000Z';
const chat = (): ExternalChat => ({
  id: crypto.randomUUID(),
  title: 'Batteries',
  created_at: at,
  updated_at: at,
  turns: [
    {
      question: 'Write a thesis',
      answer: '',
      at,
      done: false,
      cost: 0,
      models: [],
      log: [],
    },
  ],
  notes: [],
  document: { title: '', sections: [] },
  sources: [],
});

it('stores its chats, memory and settings apart from everything else', async () => {
  const database = new PrivateContentDatabase('account', {
    version: 1,
    tables: {},
  });
  const call = (method: string, body?: unknown) =>
    privateContentApi(database, '/api/external', method, body);
  const first = chat();
  const memory = [{ id: 'a', text: 'Studies chemistry', savedAt: at }];
  await call('PUT', { chat: first });
  await call('PUT', { remember: memory });
  // Another device adds and removes single entries.
  await call('PUT', { remember: [{ id: 'b', text: 'Old', savedAt: at }] });
  await call('PUT', { forget: ['b'] });
  await call('PUT', { settings: DEFAULT_EXTERNAL_SETTINGS });
  expect(await call('GET')).toEqual({
    chats: [first],
    memory,
    settings: DEFAULT_EXTERNAL_SETTINGS,
  });
  expect(
    await privateContentApi(database, '/api/assistant/chats', 'GET'),
  ).toMatchObject({ chats: [] });
  await call('PUT', { deleteChat: first.id });
  expect(await call('GET')).toMatchObject({ chats: [], memory });
});
