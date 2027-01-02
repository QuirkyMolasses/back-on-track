import { expect, it } from 'vitest';
import {
  databaseText,
  PrivateContentDatabase,
  sameDatabase,
} from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import {
  emptyWorkspace,
  workspaceChanges,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
import type { PrivateDatabase } from '../packages/domain/src/private-vault';
import { fixtureCourse } from './helpers';

const owner = '00000000-0000-4000-8000-000000000001';
const freeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
};
const interval = (id: string, minutes: number) => ({
  intervals: [{ id, start: 1.79e12, end: 1.79e12 + minutes * 60_000 }],
});

it('works on copies of only what it uses and never changes the original', async () => {
  let base: PrivateDatabase = freeze({ version: 1, tables: {} });
  const run = async (path: string, method: string, body?: unknown) => {
    const before = JSON.stringify(base);
    // The original is frozen: writing to it would throw.
    const database = PrivateContentDatabase.from(owner, base);
    const answer = await privateContentApi(database, path, method, body);
    expect(JSON.stringify(base)).toBe(before);
    expect(databaseText(database.state)).toBe(JSON.stringify(database.state));
    base = freeze(database.state);
    return answer;
  };
  const start = (await run(
    '/api/workspace',
    'GET',
  )) as unknown as WorkspaceSnapshot;
  const workspace = { ...emptyWorkspace(), courses: [fixtureCourse()] };
  for (const name of ['First', 'Second']) {
    workspace.courses[0]!.name = name;
    const now = (await run(
      '/api/workspace',
      'GET',
    )) as unknown as WorkspaceSnapshot;
    await run('/api/workspace/changes', 'POST', {
      requestId: crypto.randomUUID(),
      baseRevision: now.revision,
      changes: workspaceChanges(now.workspace, workspace),
      resolutions: [],
    });
  }
  const after = (await run(
    '/api/workspace',
    'GET',
  )) as unknown as WorkspaceSnapshot;
  expect(start.workspace.courses).toEqual([]);
  expect(after.workspace.courses[0]!.name).toBe('Second');
  expect(base.tables.pace_history).toHaveLength(1);
  await run('/api/habits', 'GET');
  await run('/api/pomodoro/intervals', 'POST', interval(owner, 1));
  await run('/api/pomodoro/intervals', 'POST', interval(owner, 2));
  expect(base.tables.study_intervals).toMatchObject([
    { started_ms: 1.79e12, ended_ms: 1.79e12 + 120_000 },
  ]);

  // Reading leaves every table it did not need the very same object.
  const reading = PrivateContentDatabase.from(owner, base);
  await privateContentApi(reading, '/api/pomodoro', 'GET');
  expect(reading.state.tables.pace_history).toBe(base.tables.pace_history);
  expect(sameDatabase(reading.state, base)).toBe(true);
});

it('notices every difference in stored content', () => {
  const content = (rows: Record<string, unknown>[]): PrivateDatabase => ({
    version: 1,
    tables: rows.length ? { a: rows } : {},
  });
  const same = (a: Record<string, unknown>[], b: Record<string, unknown>[]) =>
    sameDatabase(content(a), content(b)) &&
    sameDatabase(content(b), content(a));
  expect(same([], [])).toBe(true);
  expect(same([{ x: [1, { y: null }] }], [{ x: [1, { y: null }] }])).toBe(true);
  expect(same([{ x: 1, y: undefined }], [{ x: 1 }])).toBe(true);
  expect(same([{ x: 1 }], [{ x: 1, y: null }])).toBe(false);
  expect(same([{ x: [1] }], [{ x: [1, 2] }])).toBe(false);
  expect(same([{ x: [] }], [{ x: {} }])).toBe(false);
  expect(same([{ x: 1 }], [])).toBe(false);
  expect(same([{ x: 1 }], [{ x: '1' }])).toBe(false);
});

it('keeps no copies of the study history, removes old ones and nothing else', async () => {
  const vault = new PrivateVaultController(owner) as unknown as {
    run: (
      command: { id: string; path: string; method: string; body?: unknown },
      base: PrivateDatabase,
    ) => Promise<{ state: PrivateDatabase; response: unknown }>;
  };
  const big = { revision: 1, intervals: [{ id: 'a' }], work: [] };
  const receipts = [
    { user_id: owner, id: 'old', response: big },
    { user_id: owner, id: 'short', response: { claimed: false } },
  ];
  const base: PrivateDatabase = freeze({
    version: 1,
    tables: {
      _private_commands: receipts,
      notes: [{ id: 'n', text: 'mine', deep: { list: [1] } }],
      study_intervals: [
        {
          user_id: owner,
          id: '00000000-0000-4000-8000-000000000009',
          started_ms: 1,
          ended_ms: 2,
        },
      ],
    },
  });
  // Looking does not store anything new.
  const read = await vault.run(
    { id: 'r', path: '/api/assistant/chats', method: 'GET' },
    base,
  );
  expect(sameDatabase(read.state, base)).toBe(true);

  let state = base;
  for (let minute = 1; minute <= 3; minute++)
    ({ state } = await vault.run(
      {
        id: `save-${minute}`,
        path: '/api/pomodoro/intervals',
        method: 'POST',
        body: interval(owner, minute),
      },
      freeze(state),
    ));
  expect(state.tables._private_commands).toEqual([
    { user_id: owner, id: 'old', response: { ok: true } },
    receipts[1],
  ]);
  expect(state.tables.notes).toBe(base.tables.notes);
  expect(state.tables.study_intervals).toHaveLength(2);

  // A repeated command is still recognised and not carried out again.
  const again = await vault.run(
    { id: 'short', path: '/api/integration/report', method: 'POST', body: {} },
    freeze(state),
  );
  expect(again.response).toEqual({ claimed: false });
  expect(sameDatabase(again.state, state)).toBe(true);
});

it('keeps free days in the encrypted account, in a table older versions leave alone', async () => {
  const database = PrivateContentDatabase.from(owner, {
    version: 1,
    tables: {},
  });
  const days = async (action?: unknown) =>
    (
      (await privateContentApi(
        database,
        '/api/habits',
        action ? 'POST' : 'GET',
        action && { requestId: crypto.randomUUID(), action },
      )) as unknown as { freeDays: string[] }
    ).freeDays;
  const range = { type: 'free', start: '2027-02-01', end: '2027-02-02' };
  expect(await days({ ...range, free: true })).toEqual([
    '2027-02-01',
    '2027-02-02',
  ]);
  await days({
    type: 'vacation',
    start: '2027-03-01',
    end: '2027-03-01',
    vacation: true,
  });
  expect(await days({ ...range, end: range.start, free: false })).toEqual([
    '2027-02-02',
  ]);
  expect(await days()).toEqual(['2027-02-02']);
  expect(database.peekRows('exam_free_days')).toEqual([
    { user_id: owner, day: '2027-02-02' },
  ]);
  expect(database.peekRows('habit_vacations')).toHaveLength(1);
});
