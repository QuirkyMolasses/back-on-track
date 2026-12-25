import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import {
  rankMemory,
  startingMemory,
  listAgentMemory,
  moveAgentMemory,
  promoteProjectMemory,
  saveProjectMemory,
  undoMemoryMove,
} from '../apps/web/src/agent-memory';
import { unlockAssistant } from '../apps/web/src/assistant-store';
import {
  agentContextSchema,
  agentScopeSchema,
  memoryMoves,
  OTHER_MEMORY,
  projectProposals,
  type AgentScope,
} from '../packages/domain/src/agent';

const project = () => agentScopeSchema.parse(`project:${crypto.randomUUID()}`);
const signal = new AbortController().signal;
const fact = (text: string) => ({
  ...{ action: 'create' as const, kind: 'fact' as const, text },
});
async function setup() {
  const account = crypto.randomUUID();
  const key = await unlockAssistant(account, 'storage test password');
  const texts = async (scope: AgentScope | 'global') =>
    (await listAgentMemory(account, scope, key)).map(
      ({ revision, text }) => `${revision} ${text}`,
    );
  return { account, key, texts };
}

it('moves an entry with its versions and puts it back exactly', async () => {
  const { account, key, texts } = await setup();
  const [from, to] = [project(), project()];
  const { id } = await saveProjectMemory(
    ...([account, from, key, fact('Lives in Ulm'), signal] as const),
  );
  await saveProjectMemory(
    ...([account, from, key] as const),
    { action: 'revise', id, revision: 1, text: 'Lives in Bonn' },
    signal,
  );
  const move = { id, revision: 2, from, to };
  await expect(
    moveAgentMemory(account, key, { ...move, revision: 1 }),
  ).rejects.toThrow('changed meanwhile');
  const undo = await moveAgentMemory(account, key, move);
  expect(await texts(from)).toEqual([]);
  expect(await texts(to)).toEqual(['2 Lives in Bonn', '1 Lives in Ulm']);
  await undoMemoryMove(account, move, undo);
  expect(await texts(to)).toEqual([]);
  expect(await texts(from)).toEqual(['2 Lives in Bonn', '1 Lives in Ulm']);

  // Corrected after the move: undoing would lose the correction.
  const again = await moveAgentMemory(account, key, move);
  await saveProjectMemory(
    ...([account, to, key] as const),
    { action: 'revise', id, revision: 2, text: 'Lives in Kiel' },
    signal,
  );
  await expect(undoMemoryMove(account, move, again)).rejects.toThrow();
  expect((await texts(to))[0]).toBe('3 Lives in Kiel');
});

it('joins an entry with the global copy made earlier', async () => {
  const { account, key, texts } = await setup();
  const from = project();
  const { id } = await saveProjectMemory(
    ...([account, from, key, fact('Vegan'), signal] as const),
  );
  await promoteProjectMemory(account, from, key, id, 1, signal);
  const move = { id, revision: 1, from, to: 'global' as const };
  const undo = await moveAgentMemory(account, key, move);
  expect([await texts(from), await texts('global')]).toEqual([[], ['1 Vegan']]);
  await undoMemoryMove(account, move, undo);
  expect([await texts(from), await texts('global')]).toEqual([
    ['1 Vegan'],
    ['1 Vegan'],
  ]);
});

it('accepts only known entries and places, and defaults to global', () => {
  const [current, other] = [project(), project()];
  const [own, shared] = [crypto.randomUUID(), crypto.randomUUID()];
  const entry = (id: string, text: string) => ({
    ...{ id, revision: 1, kind: 'fact' as const, text },
  });
  const context = agentContextSchema.parse({
    global: { documents: '', memory: [entry(shared, 'Thesis due in May')] },
    project: { documents: '', memory: [entry(own, 'Lives in Bonn')] },
    memoryPlaces: {
      ...{ current, default: current },
      places: ['global', current, other].map((id) => ({ id, name: 'x' })),
    },
  });
  const move = (id: string, to: string, revision = 1) => ({
    ...{ action: 'move', id, revision, to },
  });
  expect(
    memoryMoves(
      [
        move(own, 'global'),
        move(own, other),
        move(shared, project()),
        move(shared, 'global'),
        move(shared, other, 2),
        move(crypto.randomUUID(), other),
        move(shared, other),
      ],
      context,
    ).map(({ id, from, to }) => [id, from, to]),
  ).toEqual([
    [own, current, 'global'],
    [shared, 'global', other],
  ]);
  const { memoryPlaces, global } = context;
  const raw = [
    fact('Here'),
    { ...fact('There'), to: other },
    { ...fact('Invented place'), to: project() },
    { action: 'revise', id: shared, revision: 1, text: 'Thesis due in June' },
    fact('thesis due in may'),
  ];
  const places = (chosen = memoryPlaces) =>
    projectProposals(raw, context.project.memory, {
      global: global.memory,
      places: chosen,
    }).map(({ to }) => to);
  expect(places()).toEqual([undefined, other, undefined, 'global']);
  expect(
    places({ ...memoryPlaces!, current: 'personal', default: 'global' }),
  ).toEqual(['global', other, 'global', 'global']);
  // Without places nothing is moved and global memory stays untouched.
  expect(
    memoryMoves([move(own, 'global')], { ...context, memoryPlaces: undefined }),
  ).toEqual([]);
  expect(projectProposals(raw.slice(3, 4), [])).toEqual([]);
});

it('lets the general assistant move and correct entries of any project', () => {
  const [first, second] = [project(), project()];
  const id = crypto.randomUUID();
  const context = agentContextSchema.parse({
    global: { documents: '', memory: [] },
    project: { documents: '', memory: [] },
    memoryPlaces: {
      ...{ current: 'personal', default: 'global' },
      places: ['global', first, second].map((id) => ({ id, name: 'x' })),
    },
    otherMemory: [
      { place: first, id, revision: 3, kind: 'fact', text: 'Studies physics' },
    ],
  });
  const move = { action: 'move', id, revision: 3 };
  expect(
    memoryMoves(
      [
        { ...move, to: first },
        { ...move, to: 'global' },
      ],
      context,
    ),
  ).toMatchObject([{ from: first, to: 'global', text: 'Studies physics' }]);
  expect(
    projectProposals(
      [
        { action: 'revise', id, revision: 3, text: 'Studies maths' },
        fact('studies physics'),
      ],
      [],
      {
        ...{ global: [], places: context.memoryPlaces },
        others: context.otherMemory,
      },
    ),
  ).toEqual([
    { action: 'revise', id, revision: 3, text: 'Studies maths', to: first },
  ]);
});

it('sends what fits the question first and keeps the limit', () => {
  const place = project();
  const entries = Array.from({ length: 300 }, (_, savedAt) => ({
    ...{ id: crypto.randomUUID(), revision: 1, kind: 'fact' as const },
    ...{ place, savedAt, text: `Entry ${savedAt} ${'x'.repeat(400)}` },
  }));
  entries[0]!.text = 'The motor is 12 V';
  const chosen = startingMemory(rankMemory(entries, 'Which motor do I use?'));
  expect(chosen[0]!.text).toBe('The motor is 12 V');
  expect(chosen[1]!.text).toContain('Entry 299');
  expect(chosen.length).toBeLessThan(OTHER_MEMORY.startEntries);
  expect(
    chosen.reduce((sum, { text }) => sum + text.length, 0),
  ).toBeLessThanOrEqual(OTHER_MEMORY.startChars);
});
