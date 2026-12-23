// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { ExternalStore } from '../apps/web/src/external-store';
import { externalStatus, runExternalStep } from '../apps/web/src/assistant-api';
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
  const vault = {
    account: 'account',
    unlocked: true,
    listeners: new Set<() => void>(),
    peek: async (path: string) =>
      path === '/api/external' ? stored : { connections: [] },
    api: async (_: string, method: string, body: Record<string, unknown>) => {
      if (method === 'GET') return stored;
      changes.push(body);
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
  expect(changes.some((change) => change.chat)).toBe(false);

  vi.mocked(runExternalStep).mockImplementation(async (_, __, signal) => {
    vault.unlocked = false;
    for (const listener of vault.listeners) listener();
    signal.throwIfAborted();
    return { text: 'late', usage: null, cut: false };
  });
  await store.send('Second', '2026-12-23', t);
  expect(store.state).toMatchObject({ loaded: false, chats: [], memory: [] });
  expect(changes.some((change) => change.chat)).toBe(false);
});
