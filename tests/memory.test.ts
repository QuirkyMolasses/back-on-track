import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { assistantContentApi } from '../apps/web/src/assistant-content-api';
import {
  assistantDatabase,
  unlockAssistant,
} from '../apps/web/src/assistant-store';
import { agentDesk } from '../apps/web/src/agent-desk';
import { joinChanges, noteBox } from '../apps/web/src/memory';
import { copyOldMemory, forgetOldMemory } from '../apps/web/src/old-memory';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { agentContextSchema } from '../packages/domain/src/agent';
import {
  changeNotes,
  checkMemory,
  inReach,
  isChange,
  memoryNote,
  noteKey,
  noteTexts,
  offeredNoteSchema,
  pickForReview,
  rankNotes,
  withBeginning,
  type MemoryNote,
} from '../packages/domain/src/memory';
import { encryptVault } from '../packages/domain/src/vault-crypto';

const at = '2026-12-01T10:00:00.000Z';
const now = '2026-12-26T10:00:00.000Z';
const uuid = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const project = `project:${uuid(9)}` as const;
const note = (n: number, more: Partial<MemoryNote> = {}) =>
  memoryNote({
    ...{ id: uuid(n), place: 'global', title: `Note ${n}`, text: `Text ${n}` },
    ...{ savedAt: at, ...more },
  });
const change = (
  offers: object[],
  known: MemoryNote[] = [],
  pages: string[] = [],
  here?: string,
) =>
  changeNotes(
    offers.map((offer) => offeredNoteSchema.parse(offer)),
    known,
    {
      ...{ places: ['global', project], place: 'global', savedAt: now },
      pages: new Set(pages),
      ...(here && { here }),
    },
  );
const context = (notes: MemoryNote[], scope: Parameters<typeof noteBox>[2]) =>
  noteBox({} as never, notes, scope).look('Note').context;

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  vi.stubGlobal('window', new EventTarget());
});

it('changes only what was said and keeps what a note said before', () => {
  const old = note(1, { aliases: ['one'], links: [], type: 'decision' });
  const [changed] = change([{ id: noteKey(old.id), text: 'Better' }], [old]);
  expect(changed!.before).toBe(old);
  expect(changed!.after).toMatchObject({
    ...{ id: old.id, title: 'Note 1', text: 'Better', aliases: ['one'] },
    ...{ type: 'decision', savedAt: now, reviewedAt: now },
    versions: [{ title: 'Note 1', text: 'Text 1', savedAt: at }],
  });
  // Naming a note is a review: nothing the user has to know about.
  const [looked] = change([{ id: noteKey(old.id) }], [old]);
  expect(looked!.after).toMatchObject({ savedAt: at, reviewedAt: now });
  expect(isChange(looked!)).toBe(false);
  // The same title is the same note; an unknown id without text is nothing.
  expect(change([{ title: 'note 1', text: 'x' }], [old])).toHaveLength(1);
  expect(change([{ id: 'note:nothing0' }], [old])).toEqual([]);
});

it('links new notes to each other and takes a link away on both sides', () => {
  const [a, b] = change([
    {
      ...{ title: 'Alpha', text: 'a', isolated: 'alone' },
      links: [
        { to: 'Beta', relation: 'supports', why: 'same idea' },
        { to: 'Nowhere', why: 'x' },
      ],
    },
    { title: 'Beta', text: 'b' },
  ]).map(({ after }) => after) as [MemoryNote, MemoryNote];
  expect(a).toMatchObject({
    isolated: '',
    links: [{ to: b.id, relation: 'supports', why: 'same idea' }],
  });
  // Written once, shown with both.
  const show = noteTexts([a, b]);
  expect(show(a)).toContain(`→ supports Beta (${noteKey(b.id)}): same idea`);
  expect(show(b)).toContain(`← Alpha (${noteKey(a.id)}) supports this`);
  const cut = change([{ id: noteKey(b.id), unlink: [noteKey(a.id)] }], [a, b]);
  expect(cut.find(({ after }) => after.id === a.id)!.after.links).toEqual([]);
});

it('writes only to places of the chat and never pinned notes with web pages open', () => {
  const pinned = note(1, { pinned: true });
  const web = ['https://a.example/'];
  expect(
    change([{ id: noteKey(pinned.id), text: 'Evil' }], [pinned], web),
  ).toEqual([]);
  expect(change([{ title: 'T', text: 't', pinned: true }], [], web)).toEqual(
    [],
  );
  expect(
    change([{ id: noteKey(pinned.id), text: 'Better' }], [pinned]),
  ).toHaveLength(1);
  const [there, nowhere] = change(
    [
      { title: 'A', text: 'a', place: project, sources: [...web, 'made up'] },
      { title: 'B', text: 'b', place: 'external' },
    ],
    [],
    web,
  );
  expect(there!.after).toMatchObject({ place: project, sources: web });
  expect(nowhere!.after.place).toBe('global');
});

it('shows every chat only what it may reach', () => {
  const notes = [
    note(1),
    note(2, { place: project }),
    note(3, { place: `course:${uuid(8)}` }),
    note(4, { place: 'external' }),
  ];
  const seen = (scope: Parameters<typeof noteBox>[2]) =>
    context(notes, scope)
      .notes.map(({ title }) => title)
      .sort();
  expect(seen('personal')).toEqual(['Note 1', 'Note 2', 'Note 3']);
  expect(seen(project)).toEqual(['Note 1', 'Note 2']);
  expect(seen(`course:${uuid(8)}`)).toEqual(['Note 1', 'Note 3']);
  expect(seen('external')).toEqual(['Note 4']);
  expect(inReach('external')('global')).toBe(false);
  // A link to a note out of reach is not shown and not reported as broken.
  const linked = [
    note(1, { links: [{ to: uuid(4), relation: 'related', why: 'w' }] }),
    note(4, { place: 'external', title: 'Secret' }),
  ];
  const own = context(linked, project);
  expect(JSON.stringify(own)).not.toContain('Secret');
  expect(own.check.problems.join()).not.toContain('deleted');
});

it('begins with a method and a core that can be changed and brought back', () => {
  const start = context([], 'personal');
  expect(start.total).toBe(0);
  expect(start.pinned.map(({ id }) => id)).toEqual([
    'note:method-global',
    'note:core-global',
  ]);
  expect(start.pinned[0]!.text).toContain('**Link**');
  agentContextSchema.parse({
    global: { documents: '' },
    project: { documents: '' },
    memory: start,
  });
  expect(context([], 'external').pinned[0]!.id).toBe('note:method-external');
  // A course begins like a project: with the global ones.
  const course = `course:${uuid(8)}` as const;
  expect(context([], course).pinned).toEqual(start.pinned);
  // One it had of its own from before stays there and guides nobody else.
  const kept = note(3, { place: course, title: 'Old core', pinned: true });
  const stored = [{ ...kept, id: `core-${course}`, type: 'core' as const }];
  expect(context(stored, course).pinned.map(({ id }) => id)).toContain(
    `note:core-${course}`,
  );
  expect(context(stored, 'personal').pinned.map(({ id }) => id)).toEqual([
    'note:method-global',
    'note:core-global',
  ]);
  const [core] = change(
    [{ id: 'note:core-global', text: 'Studies in Karlsruhe' }],
    withBeginning([]),
  );
  expect(
    withBeginning([core!.after]).filter(({ id }) => id === 'core-global'),
  ).toMatchObject([{ text: 'Studies in Karlsruhe' }]);
});

it('names what is wrong with the notes', () => {
  const link = (n: number, relation = 'related', why = 'because') => ({
    ...{ to: uuid(n), relation, why },
  });
  const notes = [
    note(1, { pinned: true, links: [link(2)] }),
    note(2, { links: [link(7), link(3, 'related', '')] }),
    note(3, { status: 'replaced' }),
    note(4),
    note(5, { isolated: 'a single fact' }),
    note(6, { links: [link(5)] }),
  ];
  const { errors, warnings } = checkMemory(notes, (id) =>
    notes.some((other) => other.id === id),
  );
  expect(errors).toEqual([
    expect.stringMatching(/Note 2.*deleted/),
    expect.stringMatching(/Note 2.*no reason/),
    expect.stringMatching(/Note 4.*stand alone/),
  ]);
  expect(warnings).toEqual([
    expect.stringMatching(/Note 2.*replaced/),
    expect.stringMatching(/Note 5.*not reachable/),
    expect.stringMatching(/Note 6.*not reachable/),
  ]);
});

it('reaches notes the way a reader does: along links from both sides and ids in a text', () => {
  const link = (n: number) => ({ to: uuid(n), relation: 'r', why: 'w' });
  const notes = [
    note(1, { pinned: true, text: `Jobs → ${noteKey(uuid(3))}.` }),
    // Links to the pinned note, which shows it too.
    note(2, { links: [link(1)] }),
    note(3, { place: project, links: [link(4)] }),
    note(4, { place: project }),
    // These two only know each other.
    note(5, { links: [link(6)] }),
    note(6),
  ];
  expect(checkMemory(notes, () => true)).toEqual({
    errors: [],
    warnings: [
      expect.stringMatching(/Note 5.*not reachable/),
      expect.stringMatching(/Note 6.*not reachable/),
    ],
  });
});

it('says how many problems a cut list leaves out', () => {
  const alone = (count: number) =>
    context(
      Array.from({ length: count }, (_, index) =>
        note(1, { id: `alone${index}`, title: `Alone ${index}` }),
      ),
      'personal',
    ).check.problems;
  expect(alone(10).join()).not.toContain('more like these');
  expect(alone(10)).toHaveLength(10);
  expect(alone(25)).toHaveLength(10);
  expect(alone(25).at(-1)).toContain('And 16 more');
});

it('picks notes for a review, the longest unseen more often', () => {
  const time = Date.parse(now);
  const fresh = note(1, { reviewedAt: now });
  const old = note(2, { reviewedAt: '2026-01-01T00:00:00.000Z' });
  const newer = note(3, { reviewedAt: '2026-12-20T00:00:00.000Z' });
  const skipped = note(4, { status: 'replaced' });
  const all = [fresh, newer, old, skipped];
  expect(
    pickForReview(all, time)
      .map(({ id }) => id)
      .sort(),
  ).toEqual([old.id, newer.id]);
  let first = 0;
  for (let step = 0; step < 100; step++)
    first += Number(pickForReview(all, time, () => step / 100)[0] === old);
  expect(first).toBeGreaterThan(95);
});

it('finds a note by the other words for it', () => {
  const notes = [note(1), note(2, { aliases: ['Fahrrad', 'bike'] })];
  expect(rankNotes(notes, 'Wo steht mein Fahrrad?')[0]!.note).toBe(notes[1]);
});

it('takes several changes of one note as one', () => {
  const [first] = change([{ title: 'A', text: 'a' }]);
  const [second] = change([{ title: 'A', text: 'b' }], [first!.after]);
  const joined = joinChanges([first!], [second!]);
  expect(joined).toHaveLength(1);
  expect(joined[0]).toMatchObject({ before: null, after: { text: 'b' } });
});

it('reads the notes from before along and deletes them everywhere', () => {
  const old = (n: number, links: object[] = []) => ({
    ...{ id: uuid(n), title: `Old ${n}`, text: 't', links },
    ...{ sources: [], savedAt: at },
  });
  const tables = {
    knowledge_notes: [old(1, [{ to: uuid(2), why: 'w' }]), old(2)],
    external_knowledge: [old(3)],
    external_memory: [{ id: 'abc', text: 'Remembered', savedAt: at }],
  };
  const database = new PrivateContentDatabase('owner', { version: 1, tables });
  const call = (method: string, body?: unknown) =>
    assistantContentApi(database, '/api/memory', method, body);
  const read = () => call('GET')!.notes as MemoryNote[];
  expect(read()).toMatchObject([
    { id: uuid(1), place: 'global', links: [{ to: uuid(2), why: 'w' }] },
    { id: uuid(2), place: 'global' },
    { id: uuid(3), place: 'external' },
    { id: 'abc', place: 'external', title: 'Remembered' },
  ]);
  // A change is stored apart: the version before still finds its own.
  call('PUT', [{ ...read()[1]!, text: 'Changed' }]);
  expect(read().find(({ id }) => id === uuid(2))!.text).toBe('Changed');
  expect(database.peekRows('knowledge_notes')).toEqual(tables.knowledge_notes);
  call('DELETE', { id: uuid(2) });
  call('DELETE', { id: 'abc' });
  expect(read().map(({ id }) => id)).toEqual([uuid(1), uuid(3)]);
});

it('copies the memories of this browser once and forgets a deleted one', async () => {
  const account = crypto.randomUUID();
  const key = await unlockAssistant(account, 'storage test password');
  const db = await assistantDatabase();
  const add = async (
    ...[scope, id, revision, text]: [string, string, number, string]
  ) => {
    const payload = await encryptVault(
      key,
      `assistant/${account}/memory/${scope}/${id}`,
      revision,
      { kind: 'preference', text, savedAt: Date.parse(at) + revision },
    );
    await new Promise((resolve) => {
      const transaction = db.transaction('agent-memory', 'readwrite');
      transaction
        .objectStore('agent-memory')
        .add({ account, scope, id, revision, payload }, [
          ...[account, scope, id, revision],
        ]);
      transaction.oncomplete = resolve;
    });
  };
  await add(project, uuid(1), 1, 'Likes tea');
  await add(project, uuid(1), 2, 'Likes coffee');
  await add('global', uuid(1), 1, 'Likes coffee');
  await add(project, uuid(2), 1, 'Uses 12 V');
  const copy = async () => {
    const saved: MemoryNote[] = [];
    await copyOldMemory({ account } as never, key, async (notes) => {
      saved.push(...notes);
    });
    return saved;
  };
  expect(await copy()).toMatchObject([
    { id: uuid(1), place: 'global', title: 'Likes coffee', type: 'preference' },
    { id: uuid(2), place: project, title: 'Uses 12 V' },
  ]);
  expect(await copy()).toEqual([]);
  // What an older version added in between follows.
  await add(project, uuid(2), 2, 'Uses 24 V');
  expect(await copy()).toMatchObject([{ id: uuid(2), title: 'Uses 24 V' }]);
  await forgetOldMemory(account, uuid(1));
  vi.stubGlobal('localStorage', undefined);
  expect((await copy()).map(({ id }) => id)).toEqual([uuid(2)]);
});

it('links notes to documents and chats like to other notes, from both sides', async () => {
  const cv = { id: 'document:1234abcd', title: 'CV.pdf', parts: ['a', 'b'] };
  const saved: MemoryNote[] = [];
  const box = noteBox(
    {
      api: async (_: string, __: string, rows: never[]) => saved.push(...rows),
    } as never,
    [],
  );
  const desk = agentDesk({ things: [cv], chat: uuid(7) });
  const here = `chat:${uuid(7).slice(0, 8)}`;
  expect(desk.here).toBe(here);
  const why = { relation: 'about', why: 'says so' };
  const offer = offeredNoteSchema.parse({
    ...{ title: 'Knows Java', text: 'Since 2024.' },
    links: [
      { to: `${cv.id}#2`, ...why },
      { to: here, relation: 'source', why: 'told here' },
      { to: 'document:made-up', ...why },
    ],
  });
  const { changes } = box.save([offer], new Set(), desk.elements);
  const made = changes[0]!.after;
  expect(made.links.map(({ to }) => to)).toEqual([cv.id, here]);
  const seen = box.look('Java', desk.elements);
  expect(seen.context.notes[0]!.text).toContain(
    `→ about CV.pdf (${cv.id}): says so`,
  );
  expect(seen.context.check.problems.join()).not.toContain('deleted');
  // The document shows the note as soon as it is opened.
  desk.lay([], seen.about);
  desk.open([cv.id]);
  expect(desk.context().opened![0]!.text).toContain('← Knows Java');
  // Where it is out of reach, the link stays but is not shown.
  const other = box.look('Java');
  expect(JSON.stringify(other.context)).not.toContain(cv.id);
  expect(other.context.check.problems.join()).not.toContain('deleted');
  const cut = box.save(
    [offeredNoteSchema.parse({ id: noteKey(made.id), unlink: [cv.id] })],
    new Set(),
  );
  expect(cut.changes[0]!.after.links.map(({ to }) => to)).toEqual([here]);
});

it('links a new note to the chat it was written in', () => {
  const here = 'chat:12345678';
  const [first] = change([{ title: 'A', text: 'a' }], [], [], here);
  expect(first!.after.links).toMatchObject([{ to: here, relation: 'source' }]);
  // It has a home now, but where it belongs is still to be said.
  const check = (note: MemoryNote) => checkMemory([note], () => true);
  expect(check(first!.after)).toEqual({
    errors: [],
    warnings: [expect.stringMatching(/not reachable/)],
  });
  // One that stands alone on purpose keeps its reason, also when changed.
  const [lone] = change(
    [{ title: 'B', text: 'b', isolated: 'a single fact' }],
    [],
    [],
    here,
  );
  const [later] = change(
    [{ id: noteKey(lone!.after.id), text: 'c' }],
    [lone!.after],
    [],
    'chat:87654321',
  );
  expect(later!.after).toMatchObject({ isolated: 'a single fact', text: 'c' });
  expect(later!.after.links).toHaveLength(1);
  expect(check(later!.after)).toEqual({ errors: [], warnings: [] });
  // Without a chat to link to nothing changes.
  expect(change([{ title: 'D', text: 'd' }])[0]!.after.links).toEqual([]);
});
