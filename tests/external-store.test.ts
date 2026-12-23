// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { ExternalStore } from '../apps/web/src/external-store';
import {
  sendTeamStep,
  teamStatus,
} from '../apps/web/src/teams/external-client';
import type { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import type { TeamStep } from '../packages/domain/src/external-agent';

vi.mock('../apps/web/src/teams/external-client', async (original) => ({
  ...(await original<typeof import('../apps/web/src/teams/external-client')>()),
  teamStatus: vi.fn(),
  sendTeamStep: vi.fn(),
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
const model = (step: TeamStep) =>
  step.role === 'leader' ? step.model : undefined;
const replies = (...texts: { text: string; cost?: number }[]) => {
  const requests: TeamStep[] = [];
  vi.mocked(sendTeamStep).mockImplementation(async (_, request) => {
    const reply = texts[requests.push(request) - 1]!;
    return {
      text: reply.text,
      cut: false,
      usage: { input: 0, output: 0, cost: reply.cost ?? null },
    };
  });
  return requests;
};

it('neither reads nor changes the memory of earlier versions', async () => {
  vi.mocked(teamStatus).mockRejectedValue(new Error('offline'));
  const { store, changes } = setup();
  const requests = replies({
    text: '<remember>New fact</remember><forget id="old"/>Done<done/>',
  });
  await store.send('Question', '2026-12-23', t);
  expect(JSON.stringify(requests)).not.toContain('Known before');
  // It stays stored, for the user to read and delete.
  expect(store.state.memory.map(({ text }) => text)).toEqual(['Known before']);
  expect(changes.some(({ remember, forget }) => remember || forget)).toBe(
    false,
  );
  expect(store.state.chats[0]!.turns[0]).toMatchObject({
    answer: 'Done',
    done: true,
  });
});

it('never starts a paid step that could pass the limit of the task', async () => {
  vi.mocked(teamStatus).mockResolvedValue({
    local: 'local',
    models: [{ id: 'paid', input: 4, output: 20 }],
    credit: { limit: 5, spent: 0, remaining: 5, resetAt: null },
  });
  const { store } = setup();
  const requests = replies(
    // Planning would leave too little of the limit, so it is local too.
    // Planning uses the paid model by itself; then the leader chooses it.
    { text: 'a<model id="paid"/>', cost: 0 },
    { text: 'b<note>n</note>', cost: 0.3 },
    { text: 'c<done/>' },
  );
  await store.send('Question', '2026-12-23', t);
  // One more step could cost over $0.24, but only $0.20 is left.
  expect(requests.map(model)).toEqual(['paid', 'paid', undefined]);
  expect(store.state.chats[0]!.turns[0]!.cost).toBeCloseTo(0.3);
  expect(store.state.status!.credit!.remaining).toBeCloseTo(4.7);
});

it('keeps a deleted chat deleted and forgets everything when locked', async () => {
  vi.mocked(teamStatus).mockRejectedValue(new Error('offline'));
  const { store, vault, changes } = setup();
  vi.mocked(sendTeamStep).mockImplementation(async (_, __, signal) => {
    store.deleteChat(store.state.current.id);
    signal.throwIfAborted();
    return { text: 'late', usage: null, cut: false };
  });
  await store.send('Question', '2026-12-23', t);
  expect(store.state).toMatchObject({ chats: [], running: null, error: '' });
  expect(changes.some((change) => change.chat)).toBe(false);

  vi.mocked(sendTeamStep).mockImplementation(async (_, __, signal) => {
    vault.unlocked = false;
    for (const listener of vault.listeners) listener();
    signal.throwIfAborted();
    return { text: 'late', usage: null, cut: false };
  });
  await store.send('Second', '2026-12-23', t);
  expect(store.state).toMatchObject({ loaded: false, chats: [], memory: [] });
  expect(changes.some((change) => change.chat)).toBe(false);
});
