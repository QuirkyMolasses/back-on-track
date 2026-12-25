// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { ExternalStore } from '../apps/web/src/external-store';
import {
  ExternalError,
  externalStatus,
  runExternalStep,
} from '../apps/web/src/assistant-api';
import type { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import type { ExternalRequest } from '../packages/domain/src/external-agent';

vi.mock('../apps/web/src/assistant-api', async (original) => ({
  ...(await original<typeof import('../apps/web/src/assistant-api')>()),
  externalStatus: vi.fn(),
  runExternalStep: vi.fn(),
}));

const t = ((key: string) => key) as never;
const stored = {
  chats: [],
  memory: [
    { id: 'old', text: 'Known before', savedAt: '2026-12-01T10:00:00Z' },
  ],
  settings: null,
};
function setup() {
  const changes: Record<string, unknown>[] = [];
  let content = stored;
  const vault = {
    account: 'account',
    unlocked: true,
    revision: 1,
    listeners: new Set<() => void>(),
    peek: async (path: string): Promise<unknown> =>
      path === '/api/external' ? content : { connections: [] },
    api: async (_: string, method: string, body: Record<string, unknown>) => {
      if (method === 'GET') return content;
      changes.push(body);
      const added = (body.remember ?? []) as typeof stored.memory;
      content = { ...content, memory: [...content.memory, ...added] };
    },
  };
  return {
    store: new ExternalStore(vault as unknown as PrivateVaultController),
    vault,
    changes,
  };
}
const replies = (...texts: { text: string; cost?: number }[]) => {
  const requests: ExternalRequest[] = [];
  vi.mocked(runExternalStep).mockImplementation(async (_, request) => {
    const reply = texts[requests.push(request) - 1]!;
    return {
      text: reply.text,
      cut: false,
      usage: { input: 0, output: 0, cost: reply.cost ?? null },
    };
  });
  return requests;
};

beforeEach(() => localStorage.clear());

it('waits for its stored memory and adds to it without replacing it', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store, changes } = setup();
  const requests = replies({
    text: '<remember>New fact</remember>Done<done/>',
  });
  await store.send('Question', '2026-12-23', t);
  expect(requests[0]!.prompt).toContain('Known before');
  expect(store.state.memory.map(({ text }) => text)).toEqual([
    'Known before',
    'New fact',
  ]);
  const remembered = changes.find((change) => change.remember);
  expect(remembered).toMatchObject({
    remember: [{ text: 'New fact' }],
    forget: [],
  });
  expect(store.state.chats[0]!.turns[0]).toMatchObject({
    answer: 'Done',
    done: true,
  });
});

it('never starts a paid step that could pass the limit of the task', async () => {
  vi.mocked(externalStatus).mockResolvedValue({
    local: 'local',
    models: [{ id: 'paid', input: 4, output: 20 }],
    credit: { limit: 5, spent: 0, remaining: 5, resetAt: null },
  });
  const { store } = setup();
  const requests = replies(
    { text: 'a<model id="paid"/>' },
    { text: 'b<note>n</note>', cost: 0.3 },
    { text: 'c<done/>' },
  );
  await store.send('Question', '2026-12-23', t);
  // One more step could cost over $0.24, but only $0.20 is left.
  expect(requests.map(({ model }) => model)).toEqual([
    undefined,
    'paid',
    undefined,
  ]);
  expect(store.state.chats[0]!.turns[0]!.cost).toBeCloseTo(0.3);
  expect(store.state.status!.credit!.remaining).toBeCloseTo(4.7);
});

it('keeps a deleted chat deleted and forgets everything when locked', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store, vault, changes } = setup();
  vi.mocked(runExternalStep).mockImplementation(async (_, __, signal) => {
    store.deleteChat(store.state.current.id);
    signal.throwIfAborted();
    return { text: 'late', usage: null, cut: false };
  });
  await store.send('Question', '2026-12-23', t);
  expect(store.state).toMatchObject({ chats: [], running: null, error: '' });
  // Saved when it began, and nothing brings it back after it was deleted.
  const kinds = () => changes.flatMap((change) => Object.keys(change));
  expect(kinds()).toEqual(['chat', 'deleteChat']);
  expect(localStorage).toHaveLength(0);

  vi.mocked(runExternalStep).mockImplementation(async (_, __, signal) => {
    vault.unlocked = false;
    for (const listener of vault.listeners) listener();
    signal.throwIfAborted();
    return { text: 'late', usage: null, cut: false };
  });
  await store.send('Second', '2026-12-23', t);
  expect(store.state).toMatchObject({ loaded: false, chats: [], memory: [] });
  expect(kinds()).toEqual(['chat', 'deleteChat', 'chat']);
});

it('shows a chat another device continued while the page stays open', async () => {
  const { store, vault } = setup();
  await store.load();
  const chat = {
    ...store.state.current,
    title: 'Elsewhere',
    updated_at: '2099-01-01T00:00:00.000Z',
  };
  vault.peek = async () => ({ ...stored, chats: [chat] });
  vault.revision++;
  for (const listener of vault.listeners) listener();
  await vi.waitFor(() => expect(store.state.chats).toEqual([chat]));
  expect(store.state.current).toEqual(chat);
});

it('keeps what it just learned when the vault changes before that is stored', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store, vault } = setup();
  await store.load();
  const put = vault.api;
  let stores = () => {};
  const slow = new Promise<void>((resolve) => (stores = resolve));
  vault.api = async (path, method, body) => {
    if (method === 'PUT' && body.remember) await slow;
    return put(path, method, body);
  };
  const texts = () => store.state.memory.map(({ text }) => text);
  const requests: ExternalRequest[] = [];
  vi.mocked(runExternalStep).mockImplementation(async (_, request) => {
    if (requests.push(request) === 1)
      return {
        text: '<remember>New fact</remember><note>n</note>',
        cut: false,
        usage: null,
      };
    // Another change arrives while the new fact is still on its way.
    vault.revision++;
    for (const listener of vault.listeners) listener();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(texts()).toEqual(['Known before', 'New fact']);
    stores();
    return { text: 'Done<done/>', cut: false, usage: null };
  });
  await store.send('Question', '2026-12-23', t);
  expect(store.state.error).toBe('');
  expect(requests).toHaveLength(2);
  await vi.waitFor(() => expect(texts()).toEqual(['Known before', 'New fact']));
});

it('goes on with the same task once the account is unlocked again', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store, vault, changes } = setup();
  vi.mocked(runExternalStep).mockImplementation(async (_, __, signal) => {
    vault.unlocked = false;
    for (const listener of vault.listeners) listener();
    signal.throwIfAborted();
    throw new Error('not reached');
  });
  await store.send('Long task', '2026-12-23', t);
  const saved = changes.find((change) => change.chat)!.chat;
  vault.unlocked = true;
  vault.peek = async (path) =>
    path === '/api/external'
      ? { ...stored, chats: [saved] }
      : { connections: [] };
  const put = vault.api;
  vault.api = async (path, method, body) =>
    method === 'GET'
      ? ({ ...stored, chats: [saved] } as never)
      : put(path, method, body);
  const requests = replies({ text: 'Finished<done/>' });
  store.resume('2026-12-23', t);
  await vi.waitFor(() =>
    expect(store.state.chats[0]?.turns).toMatchObject([
      { question: 'Long task', answer: 'Finished', done: true },
    ]),
  );
  expect(requests[0]!.prompt).toContain('You were interrupted');
  await vi.waitFor(() => expect(store.state.running).toBeNull());
  store.resume('2026-12-23', t);
  expect(requests).toHaveLength(1);
});

it('stays stopped when the user stops it, and continues on request', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store } = setup();
  vi.mocked(runExternalStep).mockImplementation(async (_, __, signal) => {
    store.stop();
    signal.throwIfAborted();
    throw new Error('not reached');
  });
  await store.send('Task', '2026-12-23', t);
  expect(store.state).toMatchObject({ running: null, error: '' });
  expect(localStorage).toHaveLength(0);
  replies({ text: 'Finished<done/>' });
  await store.continue('2026-12-23', t);
  expect(store.state.current.turns).toMatchObject([
    { question: 'Task', answer: 'Finished', done: true },
  ]);
});

it('tells an agent that goes round in circles to finish, then stops', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store } = setup();
  const requests = replies(
    ...Array.from({ length: 100 }, () => ({ text: '<open title="x"/>' })),
  );
  await store.send('Task', '2026-12-23', t);
  expect(requests).toHaveLength(40);
  expect(requests[19]!.prompt).not.toContain('Finish now');
  expect(requests[20]!.prompt).toContain('Finish now');
  expect(store.state.error).toBe('externalStalled');
});

it('leaves out results that are too long for the model instead of ending', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store } = setup();
  let step = 0;
  vi.mocked(runExternalStep).mockImplementation(async (_, request) => {
    if (++step === 2) throw new ExternalError('Too long', 413);
    if (step === 3) expect(request.prompt).toContain('were left out');
    return {
      text: step === 1 ? '<note>n</note>' : 'Finished<done/>',
      cut: false,
      usage: null,
    };
  });
  await store.send('Task', '2026-12-23', t);
  expect(store.state.error).toBe('');
  expect(store.state.current.turns[0]).toMatchObject({ done: true });
});

it('takes what the user adds while it works and does not end before', async () => {
  vi.mocked(externalStatus).mockRejectedValue(new Error('offline'));
  const { store, changes } = setup();
  const prompts: string[] = [];
  const texts = [
    '<note>First finding</note>',
    'Final without tables<done/>',
    'Final with tables<done/>',
  ];
  vi.mocked(runExternalStep).mockImplementation(async (_, { prompt }) => {
    prompts.push(prompt);
    if (prompts.length === 1)
      expect(store.add('Focus on Europe')).toBe('added');
    if (prompts.length === 2) {
      expect(store.state.unread).toBe(false);
      expect(store.add('x'.repeat(20_000))).toBe('full');
      expect(store.add('Use tables')).toBe('added');
    }
    return { text: texts[prompts.length - 1]!, cut: false, usage: null };
  });
  await store.send('Task', '2026-12-23', t);
  expect(prompts).toHaveLength(3);
  expect(prompts[0]).not.toContain('New from the user');
  expect(prompts[1]).toMatch(/New from the user[^\n]*\nFocus on Europe/);
  expect(prompts[1]).toContain('First finding');
  expect(prompts[2]).toMatch(/New from the user[^\n]*\nUse tables/);
  expect(prompts[2]).toContain('Final without tables');
  expect(store.state.chats[0]!.turns).toMatchObject([
    {
      question: 'Task\n\nFocus on Europe\n\nUse tables',
      answer: 'Final with tables',
      done: true,
    },
  ]);
  expect(changes.at(-1)).toMatchObject({
    chat: { turns: [{ question: 'Task\n\nFocus on Europe\n\nUse tables' }] },
  });
  expect(store.add('Too late')).toBe('closed');
});
