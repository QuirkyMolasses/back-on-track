import { quoted, unquoted } from '../apps/web/src/Quoted';
import { chatTitle } from '../packages/domain/src/assistant-chats';
import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_CHAT_BUDGET,
  keepChats,
  toReadFirst,
  type AssistantChat,
} from '../packages/domain/src/assistant-chats';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import {
  chatRecord,
  conversation,
  conversationKey,
  closeConversations,
  dismissAssistantNotices,
  leaveSide,
  openChat,
  runTurn,
  sideKey,
  showConversation,
  assistantNotices,
} from '../apps/web/src/assistant-runs';

const account = '00000000-0000-4000-8000-000000000001';
function chat(id: number, updated: string, answer = 'Answer'): AssistantChat {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    scope: 'personal',
    title: `Chat ${id}`,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: updated,
    turns: [
      { question: 'Q', answer, sources: [], at: '2026-12-01T10:00:00.000Z' },
    ],
  };
}

describe('recorded assistant chats in the encrypted vault', () => {
  it('keeps marks apart from the chats and lists chats to read first', async () => {
    const database = new PrivateContentDatabase(account, {
      version: 1,
      tables: {},
    });
    const api = (path: string, method: string, body?: unknown) =>
      privateContentApi(database, `/api/assistant/${path}`, method, body);
    const chats = [3, 2, 1].map((n) => chat(n, `2026-12-0${n}T10:00:00.000Z`));
    for (const one of chats) await api('chats', 'PUT', one);
    const mark = (id: string, toRead: boolean, minute: number) =>
      api('chat-marks', 'PUT', [
        { id, toRead, changedAt: `2026-12-05T10:0${minute}:00.000Z` },
      ]);
    const listed = async () => {
      const saved = (await api('chats', 'GET')) as { chats: AssistantChat[] };
      // Unchanged, so an earlier version can still read them.
      expect(saved.chats).toEqual(chats);
      const { marks } = (await api('chat-marks', 'GET')) as {
        marks: Parameters<typeof toReadFirst>[1];
      };
      return toReadFirst(saved.chats, marks).map(({ title }) => title);
    };
    await mark(chats[2]!.id, true, 0);
    expect(await listed()).toEqual(['Chat 1', 'Chat 3', 'Chat 2']);
    await mark(chats[2]!.id, false, 1);
    expect(await listed()).toEqual(['Chat 3', 'Chat 2', 'Chat 1']);
  });
  it('stores, lists newest first, replaces and deletes chats', async () => {
    const database = new PrivateContentDatabase(account, {
      version: 1,
      tables: {},
    });
    const api = (method: string, body?: unknown) =>
      privateContentApi(database, '/api/assistant/chats', method, body);
    await api('PUT', chat(1, '2026-12-01T10:00:00.000Z'));
    await api('PUT', chat(2, '2026-12-02T10:00:00.000Z'));
    await api('PUT', { ...chat(1, '2026-12-03T10:00:00.000Z'), title: 'New' });
    const listed = (await api('GET')) as { chats: AssistantChat[] };
    expect(listed.chats.map((c) => c.title)).toEqual(['New', 'Chat 2']);
    await api('DELETE', { id: chat(2, '').id });
    expect(database.rows('assistant_chats')).toHaveLength(1);
    await expect(api('PUT', { ...chat(3, 'x') })).rejects.toThrow();
  });

  it('drops the least recently used chats beyond the budget, never the newest', () => {
    const big = 'x'.repeat(20_000);
    const chats = Array.from({ length: 200 }, (_, i) =>
      chat(i + 1, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), big),
    );
    const kept = keepChats(chats);
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(
      ASSISTANT_CHAT_BUDGET + 1_000,
    );
    expect(kept[0]!.id).toBe(chats.at(-1)!.id);
    expect(kept.length).toBeLessThan(200);
    const huge = chat(999, '2027-01-01T00:00:00.000Z', 'y'.repeat(24_000));
    expect(
      keepChats([{ ...huge, turns: Array(100).fill(huge.turns[0]) }]),
    ).toHaveLength(1);
  });
});

describe('assistant runs outside the page', () => {
  const notices = assistantNotices;

  it('finishes and records a question after the page was left, then announces it', async () => {
    const key = conversationKey(account, 'personal');
    showConversation(key);
    let finish!: () => void;
    const recorded: AssistantChat[] = [];
    const run = runTurn(key, {
      question: 'Long question',
      recording: null,
      scopeName: 'Personal',
      record: async (current) => {
        recorded.push(chatRecord('personal', current));
      },
      work: async (_signal, progress) => {
        progress.phase('waiting');
        await new Promise<void>((resolve) => (finish = resolve));
        return {
          question: 'Long question',
          answer: 'Long answer',
          sources: [],
          proposals: [],
        };
      },
    });
    expect(conversation(key).phase).toBe('waiting');
    // The user opens another page while the model is still answering.
    showConversation(null);
    finish();
    await run;
    expect(conversation(key).phase).toBe('idle');
    expect(conversation(key).turns.map((t) => t.reply.text)).toEqual([
      'Long answer',
    ]);
    expect(recorded[0]).toMatchObject({
      scope: 'personal',
      title: 'Long question',
      turns: [{ question: 'Long question', answer: 'Long answer' }],
    });
    expect(notices()).toEqual([
      {
        key,
        chatId: conversation(key).chatId,
        scopeName: 'Personal',
        ok: true,
      },
    ]);
    showConversation(key);
    expect(notices()).toEqual([]);
  });

  it('does not announce an answer that was seen before its chat was closed', async () => {
    const key = conversationKey(account, 'personal');
    const side = sideKey(key);
    const ask = async (saving: () => Promise<void>) => {
      showConversation(key);
      let recording = () => {};
      const started = new Promise<void>((done) => (recording = done));
      let saved = () => {};
      const slow = new Promise<void>((done) => (saved = done));
      const run = runTurn(side, {
        question: 'Aside',
        recording: null,
        scopeName: 'Personal',
        work: async () => ({
          ...{ question: 'Aside', answer: 'Seen', sources: [], proposals: [] },
        }),
        record: async () => {
          recording();
          await slow;
          await saving();
        },
      });
      await started;
      // The answer is on screen; it is closed while it is still being saved.
      leaveSide(key);
      saved();
      await run;
    };
    await ask(async () => {});
    expect(notices()).toEqual([]);
    // That it could not be saved is news.
    await ask(() => Promise.reject(new Error('Offline')));
    expect(notices()).toHaveLength(1);
    dismissAssistantNotices();
    showConversation(null);
  });

  it('hands a failed transcript back and continues an opened chat', async () => {
    const key = conversationKey(
      account,
      'course:00000000-0000-4000-8000-0000000000aa',
    );
    openChat(key, {
      ...chat(7, '2026-12-01T10:00:00.000Z'),
      scope: 'personal',
    });
    await runTurn(key, {
      question: null,
      recording: new Blob(['audio']),
      scopeName: 'Course',
      record: async () => {},
      work: async (_signal, progress) => {
        progress.draft('Spoken text', '');
        throw new Error('Provider down');
      },
    });
    expect(conversation(key)).toMatchObject({
      chatId: chat(7, '').id,
      error: 'Provider down',
      failed: { question: 'Spoken text', recording: null, spoken: true },
    });
    expect(conversation(key).turns).toHaveLength(1);
    dismissAssistantNotices();
    closeConversations(account);
    expect(conversation(key).turns).toHaveLength(0);
  });
});

it('keeps picked text as a quote and names the chat after the question', () => {
  const message = `${quoted('First line\n\nsecond')}\n\nWhat is this?`;
  expect(unquoted(message)).toEqual({
    quote: 'First line\n\nsecond',
    text: 'What is this?',
  });
  expect(unquoted('Just asked')).toEqual({ quote: '', text: 'Just asked' });
  expect(chatTitle(message)).toBe('What is this?');
  expect(chatTitle('> only a quote')).toBe('> only a quote');
});
