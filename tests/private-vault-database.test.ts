import { onVaultContent } from '../apps/web/src/vault-changes';
import 'fake-indexeddb/auto';
import { readFile } from 'node:fs/promises';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import { fixtureCourse } from './helpers';
import {
  emptyWorkspace,
  workspaceChanges,
  workspaceSnapshotSchema,
  fitnessResponseSchema,
} from '../packages/domain/src/index';
import {
  privateContentTables,
  vaultSnapshotSchema,
} from '../packages/domain/src/private-vault';
import { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import { ApiResponseError } from '../apps/web/src/api-transport';
import { sealVaultInbox } from '../packages/domain/src/vault-crypto';
import { readCachedVault } from '../apps/web/src/private-vault-store';
const transport = vi.hoisted(() => ({
  origin: '',
  loseNextWrite: false,
  failNextWrite: false,
  writes: [] as string[],
}));
vi.mock('../apps/web/src/api-transport', async (original) => ({
  ...(await original<typeof import('../apps/web/src/api-transport')>()),
  apiTransport: async (
    path: string,
    method = 'GET',
    body?: unknown,
    account?: string,
  ) => {
    if (
      method === 'PUT' &&
      path === '/api/private-vault' &&
      transport.failNextWrite
    ) {
      transport.failNextWrite = false;
      throw new TypeError('Synthetic network interruption');
    }
    if (method === 'PUT' && path === '/api/private-vault')
      transport.writes.push(JSON.stringify(body));
    const r = await fetch(transport.origin + path, {
      method,
      headers: {
        Authorization:
          'Bearer ' +
          (account === '00000000-0000-4000-8000-000000000002'
            ? 'fixture-user-b'
            : 'fixture-user'),
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await r.json();
    if (!r.ok) throw new ApiResponseError(r.status, value.error);
    if (
      method === 'PUT' &&
      path === '/api/private-vault' &&
      transport.loseNextWrite
    ) {
      transport.loseNextWrite = false;
      throw new TypeError('Synthetic lost response after commit');
    }
    return value;
  },
}));
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
const password = 'Private content password for tests';
beforeAll(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  backend = await startWorkspaceBackend();
  transport.origin = backend.origin;
  const workspace = {
    ...emptyWorkspace(),
    courses: [
      fixtureCourse({
        id: '00000000-0000-4000-8000-000000000100',
        name: 'ZZZ preexisting sorted course',
      }),
      fixtureCourse({
        name: 'Encryption-Sentinel-Course',
        lastSyncAt: '2026-11-20T12:00:00.000Z',
        sourceId: 'kit:crs:100',
        sourceUrl: 'https://ilias.studium.kit.edu/goto.php/crs/100',
      }),
    ],
  };
  await backend.db.query(
    "select set_config('request.jwt.claim.sub',$1,false)",
    [fixtureAccount],
  );
  await backend.db.query('select save_workspace($1::jsonb,0)', [
    JSON.stringify(workspace),
  ]);
  await backend.db.query(
    "insert into pace_history(user_id,day,captured_at,revision,courses,documents) select $1,'2026-11-20','2026-11-20T12:00:00Z',0,jsonb_agg(course_snapshot(c)),'[]'::jsonb from courses c where c.user_id=$1",
    [fixtureAccount],
  );
  await backend.db.query('select pomodoro_snapshot_ects($1)', [fixtureAccount]);
  for (const [start, id] of [
    [1795168800000, 'ffffffff-ffff-4fff-8fff-ffffffffffff'],
    [1795172400000, '00000000-0000-4000-8000-000000000099'],
  ] as const) {
    await backend.db.query(
      'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,$3,$4)',
      [fixtureAccount, id, start, start + 60000],
    );
    await backend.db.query('select save_study_effort($1,$2::jsonb)', [
      fixtureAccount,
      JSON.stringify([
        {
          id,
          courseId: workspace.courses[0]!.id,
          kind: 'worksheets',
          at: start + 60_000,
          milliseconds: 60_000,
          units: 0.5,
          assignedWork: 1.5,
        },
      ]),
    ]);
  }
  await backend.db.query(
    "insert into completed_work_events(user_id,request_id,recorded_at,weight,unit) values($1,$2,'2026-11-20T12:00:00Z',0.75,'ects')",
    [fixtureAccount, crypto.randomUUID()],
  );
}, 30000);
afterAll(async () => {
  await backend?.close();
  vi.unstubAllGlobals();
});
const controller = () => new PrivateVaultController(fixtureAccount);
it('encrypts and verifies all legacy content before deleting its readable active copy, then opens it on another device', async () => {
  const before = await (
    await fetch(backend.origin + '/api/workspace', {
      headers: { Authorization: 'Bearer fixture-user' },
    })
  ).json();
  const historyBefore = await (
    await fetch(backend.origin + '/api/statistics', {
      headers: { Authorization: 'Bearer fixture-user' },
    })
  ).json();
  const first = controller();
  await first.create(password);
  const row = (
    await backend.db.query<{
      header: unknown;
      payload: unknown;
      active: boolean;
    }>('select header,payload,active from private_vaults where user_id=$1', [
      fixtureAccount,
    ])
  ).rows[0]!;
  expect(row.active).toBe(true);
  expect(JSON.stringify(row)).not.toContain('Encryption-Sentinel');
  expect(JSON.stringify(row)).not.toContain(password);
  for (const table of privateContentTables)
    expect(
      (
        await backend.db.query(
          `select count(*)::int as n from ${table} where user_id=$1`,
          [fixtureAccount],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  const workspace = workspaceSnapshotSchema.parse(
    await first.api('/api/workspace', 'GET'),
  );
  expect(workspace.workspace).toEqual(
    workspaceSnapshotSchema.parse(before).workspace,
  );
  expect(await first.api('/api/statistics', 'GET')).toEqual(historyBefore);
  expect(workspace.workspace.courses[0]!.name).toBe(
    'Encryption-Sentinel-Course',
  );
  const next = structuredClone(workspace.workspace);
  next.courses[0]!.ects = 7.5;
  const saved = workspaceSnapshotSchema.parse(
    await first.api('/api/workspace/changes', 'POST', {
      requestId: crypto.randomUUID(),
      baseRevision: workspace.revision,
      changes: workspaceChanges(workspace.workspace, next),
      resolutions: [],
    }),
  );
  expect(saved.workspace.courses[0]!.ects).toBe(7.5);
  const second = controller();
  const { remote } = await second.load();
  expect(remote).not.toBeNull();
  await expect(second.unlock('wrong password', remote!)).rejects.toThrow(
    'incorrect',
  );
  await second.unlock(password, remote!);
  expect(
    workspaceSnapshotSchema.parse(await second.api('/api/workspace', 'GET'))
      .workspace.courses[0]!.ects,
  ).toBe(7.5);
  const fitness = fitnessResponseSchema.parse(
    await second.api('/api/fitness?timeZone=Europe%2FBerlin', 'GET'),
  ).state!;
  const recorded = fitnessResponseSchema.parse(
    await second.api('/api/fitness', 'POST', {
      requestId: crypto.randomUUID(),
      action: {
        type: 'aerobic',
        date: fitness.startedOn,
        minutes: 29.5,
        previous: 0,
      },
    }),
  );
  expect(recorded.state!.activities[0]!.aerobicMinutes).toBe(29.5);
  const habitId = crypto.randomUUID();
  const habits = await second.api('/api/habits', 'POST', {
    requestId: crypto.randomUUID(),
    action: {
      type: 'create',
      habit: {
        id: habitId,
        name: 'Encryption-Sentinel-Habit',
        color: 'sage',
        startDate: fitness.startedOn,
      },
    },
  });
  expect(habits).toMatchObject({
    habits: [{ id: habitId, name: 'Encryption-Sentinel-Habit' }],
  });
  expect(await second.api('/api/pomodoro', 'GET')).toMatchObject({
    workUnit: 'ects',
    intervals: expect.arrayContaining([
      expect.objectContaining({ start: 1795168800000, end: 1795168860000 }),
    ]),
  });
  const statistics = await second.api('/api/statistics', 'GET');
  expect(statistics).toHaveProperty('entries');
  for (const table of [
    'courses',
    'habits',
    'fitness_accounts',
    'pace_history',
    'study_intervals',
  ])
    expect(
      (
        await backend.db.query(
          `select count(*)::int as n from ${table} where user_id=$1`,
          [fixtureAccount],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  second.lock();
  await expect(second.api('/api/workspace', 'GET')).rejects.toThrow('Unlock');
});
it('saves a small edit as a few new chunks and keeps exactly the live chunks on the server', async () => {
  const remote = vaultSnapshotSchema.parse(
    (
      await (
        await fetch(backend.origin + '/api/private-vault', {
          headers: { Authorization: 'Bearer fixture-user' },
        })
      ).json()
    ).vault,
  );
  // Earlier edits converted the vault to the chunked layout.
  expect(remote.header.layout).toBe('chunks/v1');
  const device = controller();
  await device.unlock(password, remote);
  transport.writes.length = 0;
  await device.api('/api/habits', 'POST', {
    requestId: crypto.randomUUID(),
    action: {
      type: 'create',
      habit: {
        id: crypto.randomUUID(),
        name: 'Chunked-Habit',
        color: 'sage',
        startDate: '2026-11-20',
      },
    },
  });
  expect(transport.writes).toHaveLength(1);
  const write = JSON.parse(transport.writes[0]!) as {
    chunks: { id: string }[];
    liveChunks: string[];
  };
  expect(write.chunks.length).toBeGreaterThan(0);
  // This fixture vault is small (few chunks); tests/vault-chunks.test.ts
  // covers re-upload counts on realistic sizes.
  expect(write.chunks.length).toBeLessThanOrEqual(
    Math.min(3, write.liveChunks.length),
  );
  expect(transport.writes[0]).not.toContain('Chunked-Habit');
  const stored = (
    await backend.db.query<{ id: string; payload: unknown }>(
      'select id,payload from private_vault_chunks where user_id=$1',
      [fixtureAccount],
    )
  ).rows;
  expect(stored.map((row) => row.id).sort()).toEqual(
    [...new Set(write.liveChunks)].sort(),
  );
  expect(JSON.stringify(stored)).not.toContain('Chunked-Habit');
  expect(JSON.stringify(stored)).not.toContain('Encryption-Sentinel');
  device.lock();
  // Another device reassembles the same content from the chunks.
  const other = controller();
  const latest = vaultSnapshotSchema.parse(
    (
      await (
        await fetch(backend.origin + '/api/private-vault', {
          headers: { Authorization: 'Bearer fixture-user' },
        })
      ).json()
    ).vault,
  );
  await other.unlock(password, latest);
  expect(await other.api('/api/habits', 'GET')).toMatchObject({
    habits: expect.arrayContaining([
      expect.objectContaining({ name: 'Chunked-Habit' }),
    ]),
  });
  other.lock();
});
it('keeps a recorded assistant chat and lists it again on another device', async () => {
  const latestVault = async () =>
    vaultSnapshotSchema.parse(
      (
        await (
          await fetch(backend.origin + '/api/private-vault', {
            headers: { Authorization: 'Bearer fixture-user' },
          })
        ).json()
      ).vault,
    );
  const device = controller();
  await device.unlock(password, await latestVault());
  const chat = {
    id: crypto.randomUUID(),
    scope: 'personal',
    title: 'Eigenvalues',
    created_at: '2026-12-21T10:00:00.000Z',
    updated_at: '2026-12-21T10:01:00.000Z',
    turns: [
      {
        question: 'What are eigenvalues?',
        answer: 'Scalars λ with Av = λv.',
        sources: [],
        at: '2026-12-21T10:01:00.000Z',
      },
    ],
  };
  await device.api('/api/assistant/chats', 'PUT', chat);
  expect(await device.api('/api/assistant/chats', 'GET')).toEqual({
    chats: [chat],
  });
  device.lock();
  const other = controller();
  await other.unlock(password, await latestVault());
  expect(await other.api('/api/assistant/chats', 'GET')).toEqual({
    chats: [chat],
  });
  other.lock();
});
it('shows on an open device what another one saves, and merges a chat continued on both', async () => {
  const latestVault = async () =>
    vaultSnapshotSchema.parse(
      (
        await (
          await fetch(backend.origin + '/api/private-vault', {
            headers: { Authorization: 'Bearer fixture-user' },
          })
        ).json()
      ).vault,
    );
  const computer = controller();
  await computer.unlock(password, await latestVault());
  const phone = controller();
  await phone.unlock(password, await latestVault());
  const turn = (question: string, minute: number) => ({
    question,
    answer: 'Answer',
    sources: [],
    at: `2026-12-24T10:0${minute}:00.000Z`,
  });
  const chat = (...turns: ReturnType<typeof turn>[]) => ({
    id: '00000000-0000-4000-8000-00000000cafe',
    scope: 'personal',
    title: 'Shared',
    created_at: '2026-12-24T10:00:00.000Z',
    updated_at: turns.at(-1)!.at,
    turns,
  });
  const seen: string[][] = [];
  const stop = onVaultContent(phone, () => {
    void phone.peek('/api/assistant/chats').then((raw) => {
      const { chats } = raw as { chats: ReturnType<typeof chat>[] };
      const shared = chats.find(({ title }) => title === 'Shared');
      seen.push(shared!.turns.map(({ question }) => question));
    });
  });
  await computer.api(
    '/api/assistant/chats',
    'PUT',
    chat(turn('First', 1), turn('Computer', 2)),
  );
  expect(seen).toEqual([]);
  // The regular check every 30 seconds; nothing asks for the chats.
  await phone.api('/api/workspace', 'GET');
  await vi.waitFor(() => expect(seen.at(-1)).toEqual(['First', 'Computer']));
  // The phone still had the chat open as it was before.
  await phone.api(
    '/api/assistant/chats',
    'PUT',
    chat(turn('First', 1), turn('Phone', 3)),
  );
  await vi.waitFor(() =>
    expect(seen.at(-1)).toEqual(['First', 'Computer', 'Phone']),
  );
  stop();
  phone.lock();
  computer.lock();
});
it('denies legacy APIs, direct client writes and cross-account vault access after activation', async () => {
  const send = async (path: string, token = 'fixture-user') =>
    fetch(backend.origin + path, {
      headers: { Authorization: 'Bearer ' + token },
    });
  expect((await send('/api/workspace')).status).toBe(423);
  expect((await send('/api/private-vault/legacy')).status).toBe(500);
  const other = await send('/api/private-vault', 'fixture-user-b');
  expect((await other.json()).vault).toBeNull();
  // A client holding the current revision gets no ciphertext back.
  const full = await (await send('/api/private-vault')).json();
  const unchanged = await (
    await send(`/api/private-vault?known=${full.vault.revision}`)
  ).json();
  expect(unchanged.unchanged).toBe(true);
  expect(unchanged.vault).toEqual({
    revision: full.vault.revision,
    header: full.vault.header,
    active: true,
  });
  // Current clients ask for the revision alone: no keys travel when nothing changed.
  expect(
    await (
      await send(`/api/private-vault?known=${full.vault.revision}&lean=1`)
    ).json(),
  ).toEqual({
    vault: { revision: full.vault.revision, active: true },
    unchanged: true,
    requiresEncryption: false,
  });
  const stale = await (
    await send(`/api/private-vault?known=${full.vault.revision - 1}`)
  ).json();
  expect(stale.unchanged).toBeUndefined();
  expect(stale.vault.payload).toEqual(full.vault.payload);
  expect((await send('/api/private-vault?known=x')).status).toBe(400);
  expect(
    (await (await send('/api/private-vault?known=0', 'fixture-user-b')).json())
      .vault,
  ).toBeNull();
  await backend.db.exec('set role authenticated');
  try {
    await backend.db.query(
      "select set_config('request.jwt.claim.sub',$1,false)",
      [fixtureAccount],
    );
    await expect(
      backend.db.query('select * from private_vaults'),
    ).rejects.toThrow(/permission denied/);
    await expect(
      backend.db.query(
        "insert into courses(id,user_id,name,start_date,mode,buffer_days,follow_up_days) values($1,$2,'Readable text','2026-01-01','exam',7,7)",
        [crypto.randomUUID(), fixtureAccount],
      ),
    ).rejects.toThrow();
  } finally {
    await backend.db.exec('reset role');
  }
});
it('refuses ciphertext overwrites with a stale revision and retains the existing encrypted content', async () => {
  const snapshot = vaultSnapshotSchema.parse(
    (
      await (
        await fetch(backend.origin + '/api/private-vault', {
          headers: { Authorization: 'Bearer fixture-user' },
        })
      ).json()
    ).vault,
  );
  const response = await fetch(backend.origin + '/api/private-vault', {
    method: 'PUT',
    headers: {
      Authorization: 'Bearer fixture-user',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      header: snapshot.header,
      payload: snapshot.payload,
      // A well-formed chunked write, so only the stale revision is at fault.
      ...(snapshot.header.layout && { chunks: [], liveChunks: [] }),
    }),
  });
  expect(response.status).toBe(409);
  expect(
    (
      await backend.db.query<{ revision: number }>(
        'select revision from private_vaults where user_id=$1',
        [fixtureAccount],
      )
    ).rows[0]!.revision,
  ).toBe(snapshot.revision);
  expect(
    (
      await backend.db.query('select * from private_vaults where user_id=$1', [
        secondFixtureAccount,
      ])
    ).rows,
  ).toHaveLength(0);
});

it('retries a lost committed response and an offline journal after reload without duplicate activity credits', async () => {
  const first = controller();
  await first.unlock(password, (await first.load()).remote!);
  const current = fitnessResponseSchema.parse(
    await first.api('/api/fitness', 'GET'),
  ).state!;
  const command = {
    requestId: crypto.randomUUID(),
    action: {
      type: 'aerobic',
      date: current.startedOn,
      previous: 29.5,
      minutes: 40,
    },
  };
  transport.loseNextWrite = true;
  await expect(first.api('/api/fitness', 'POST', command)).rejects.toThrow(
    'lost response',
  );
  expect(first.pending).toBeGreaterThan(0);
  const reloaded = controller();
  await reloaded.unlock(password, (await reloaded.load()).remote!);
  await reloaded.retry();
  const retried = fitnessResponseSchema.parse(
    await reloaded.api('/api/fitness', 'POST', command),
  );
  expect(retried.state!.activities[0]!.aerobicMinutes).toBe(40);
  expect(reloaded.pending).toBe(0);
  const offline = {
    requestId: crypto.randomUUID(),
    action: {
      type: 'aerobic',
      date: current.startedOn,
      previous: 40,
      minutes: 45,
    },
  };
  transport.failNextWrite = true;
  await expect(reloaded.api('/api/fitness', 'POST', offline)).rejects.toThrow(
    'interruption',
  );
  const cached = await readCachedVault(fixtureAccount);
  expect(JSON.stringify(cached)).not.toContain('aerobic');
  const reopened = controller();
  await reopened.unlock(password, (await reopened.load()).remote!);
  await reopened.retry();
  expect(
    fitnessResponseSchema.parse(await reopened.api('/api/fitness', 'GET'))
      .state!.activities[0]!.aerobicMinutes,
  ).toBe(45);
  expect(reopened.pending).toBe(0);
});

it('rebases simultaneous edits from independent devices without dropping either change', async () => {
  const first = controller(),
    second = controller();
  const snapshot = (await first.load()).remote!;
  await first.unlock(password, snapshot);
  await second.unlock(password, snapshot);
  const date = fitnessResponseSchema.parse(
    await first.api('/api/fitness', 'GET'),
  ).state!.startedOn;
  await Promise.all([
    first.api('/api/habits', 'POST', {
      requestId: crypto.randomUUID(),
      action: {
        type: 'create',
        habit: {
          id: crypto.randomUUID(),
          name: 'Concurrent private habit',
          color: 'sage',
          startDate: date,
        },
      },
    }),
    second.api('/api/fitness', 'POST', {
      requestId: crypto.randomUUID(),
      action: { type: 'aerobic', date, previous: 45, minutes: 50 },
    }),
  ]);
  const fresh = controller();
  await fresh.unlock(password, (await fresh.load()).remote!);
  expect(await fresh.api('/api/habits', 'GET')).toMatchObject({
    habits: expect.arrayContaining([
      expect.objectContaining({ name: 'Concurrent private habit' }),
    ]),
  });
  expect(
    fitnessResponseSchema.parse(await fresh.api('/api/fitness', 'GET')).state!
      .activities[0]!.aerobicMinutes,
  ).toBe(50);
});

it('keeps extension uploads opaque and write-only, processes them once after unlock, and retains invalid imports', async () => {
  const session = controller();
  await session.unlock(password, (await session.load()).remote!);
  const connection = (await session.api(
    '/api/integration/connections',
    'POST',
    { label: 'Private laptop label', extensionId: 'a'.repeat(32) },
  )) as { token: string; id: string };
  const send = async (
    path: string,
    method = 'GET',
    body?: unknown,
    token = connection.token,
  ) =>
    fetch(backend.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  expect((await send('/api/private-vault')).status).toBe(403);
  expect((await send('/api/private-inbox')).status).toBe(403);
  expect((await send('/api/private-inbox', 'DELETE', { ids: [] })).status).toBe(
    403,
  );
  const id = crypto.randomUUID();
  const envelope = await sealVaultInbox(
    fixtureAccount,
    id,
    session.header!.inboxPublicKey!,
    {
      path: '/api/integration/discovery',
      method: 'POST',
      body: {
        accountId: fixtureAccount,
        coverage: 'visible-only',
        scope: 'favorites',
        complete: false,
        sourceFound: true,
        courses: [
          {
            id: 'kit:crs:321',
            title: 'Private imported course',
            url: 'https://ilias.studium.kit.edu/goto.php/crs/321',
          },
        ],
      },
    },
  );
  expect((await send('/api/private-inbox', 'POST', envelope)).status).toBe(200);
  expect((await send('/api/private-inbox', 'POST', envelope)).status).toBe(200);
  expect(
    JSON.stringify(
      (await backend.db.query('select payload from private_vault_inbox')).rows,
    ),
  ).not.toContain('Private imported');
  await session.retry();
  const imported = workspaceSnapshotSchema.parse(
    await session.api('/api/workspace', 'GET'),
  );
  expect(
    imported.workspace.courses.filter(
      (c) => c.name === 'Private imported course',
    ),
  ).toHaveLength(1);
  expect(
    (await backend.db.query('select * from private_vault_inbox')).rows,
  ).toHaveLength(0);
  await send('/api/private-inbox', 'POST', envelope);
  await session.retry();
  expect(
    workspaceSnapshotSchema
      .parse(await session.api('/api/workspace', 'GET'))
      .workspace.courses.filter((c) => c.name === 'Private imported course'),
  ).toHaveLength(1);
  const invalid = await sealVaultInbox(
    fixtureAccount,
    crypto.randomUUID(),
    session.header!.inboxPublicKey!,
    { path: '/api/workspace/changes', method: 'POST', body: {} },
  );
  await send('/api/private-inbox', 'POST', invalid);
  await session.retry();
  expect(session.rejectedImports).toBe(1);
  expect((await backend.db.query('select * from courses')).rows).toHaveLength(
    0,
  );
  expect(
    (
      await backend.db.query(
        'select label from extension_connections where id=$1',
        [connection.id],
      )
    ).rows,
  ).toEqual([{ label: 'Encrypted connection' }]);
  await session.api('/api/integration/connections', 'DELETE', {
    id: connection.id,
  });
  expect((await send('/api/private-inbox', 'POST', envelope)).status).toBe(401);
});

it('refuses activation if readable records changed after export and preserves the original rows', async () => {
  await backend.db.query(
    "select set_config('request.jwt.claim.sub',$1,false)",
    [secondFixtureAccount],
  );
  await backend.db.query('select save_workspace($1::jsonb,0)', [
    JSON.stringify({
      ...emptyWorkspace(),
      courses: [fixtureCourse({ name: 'Retained on failed migration' })],
    }),
  ]);
  const exported = (
    await backend.db.query<{ data: { fingerprint: string } }>(
      'select private_legacy_export($1) as data',
      [secondFixtureAccount],
    )
  ).rows[0]!.data;
  // An inactive candidate is intentionally invalid ciphertext: activation must still
  // reject a changed fingerprint before deleting any readable content.
  await backend.db.query(
    "select write_private_vault($1,0,'{}'::jsonb,'{}'::jsonb,$2,'candidate',true)",
    [secondFixtureAccount, crypto.randomUUID()],
  );
  await backend.db.query(
    "update courses set name='Updated while migrating' where user_id=$1",
    [secondFixtureAccount],
  );
  await expect(
    backend.db.query('select activate_private_vault($1,1,$2)', [
      secondFixtureAccount,
      exported.fingerprint,
    ]),
  ).rejects.toThrow('vault_legacy_changed');
  expect(
    (
      await backend.db.query('select name from courses where user_id=$1', [
        secondFixtureAccount,
      ])
    ).rows,
  ).toEqual([{ name: 'Updated while migrating' }]);
  expect(
    (
      await backend.db.query(
        'select active from private_vaults where user_id=$1',
        [secondFixtureAccount],
      )
    ).rows,
  ).toEqual([{ active: false }]);
  await expect(
    backend.db.query(
      "select write_private_vault($1,0,'{}'::jsonb,'{}'::jsonb,$2,'candidate',true)",
      [fixtureAccount, crypto.randomUUID()],
    ),
  ).rejects.toThrow('vault_already_active');
});

it('ships an exact, guarded SQL Editor bundle that can be safely replayed without changing encrypted data', async () => {
  const source = await readFile(
    'supabase/migrations/202611270001_private_vault.sql',
    'utf8',
  );
  const manual = await readFile(
    'supabase/manual/202611270001_private_vault.sql',
    'utf8',
  );
  expect(manual.split('$bot_source$')[1]!.trim()).toBe(source.trim());
  const before = (await backend.db.query('select * from private_vaults')).rows;
  await backend.db.exec(
    "create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key);insert into supabase_migrations.schema_migrations values('202611260001'),('202611270001');",
  );
  await backend.db.exec(manual);
  await backend.db.exec(manual);
  expect((await backend.db.query('select * from private_vaults')).rows).toEqual(
    before,
  );
});

it('answers reads that wait together with one sync, and never without an earlier change', async () => {
  const device = controller();
  const { remote } = await device.load();
  await device.unlock(password, remote!);
  const original = globalThis.fetch;
  let syncs = 0;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/private-vault?known=')) syncs++;
    return original(input, init);
  });
  try {
    const question = {
      ...{ id: crypto.randomUUID(), scope: 'personal' },
      chatId: crypto.randomUUID(),
      ...{ question: 'When?', askedAt: new Date().toISOString() },
      ...{ answer: null, answeredAt: null },
    };
    const path = '/api/assistant/questions';
    const list = (raw: unknown) =>
      (raw as { questions: { id: string }[] }).questions.map(({ id }) => id);
    const before = [
      device.api(path, 'GET'),
      device.api('/api/applications', 'GET'),
      device.api('/api/external', 'GET'),
    ];
    const saved = device.api(path, 'PUT', [question]);
    const after = [
      device.api('/api/routines/runs', 'GET'),
      device.api(path, 'GET'),
    ];
    expect(list(await before[0])).not.toContain(question.id);
    expect(await before[1]).toHaveProperty('applications');
    expect(await before[2]).toHaveProperty('memory');
    await saved;
    expect(list(await after[1])).toContain(question.id);
    // One for the reads before, one for the change, one for the reads after.
    expect(syncs).toBe(3);
    // The next read asks the server again.
    await device.api(path, 'GET');
    expect(syncs).toBe(4);
  } finally {
    vi.stubGlobal('fetch', original);
  }
  device.lock();
  await expect(device.api('/api/assistant/questions', 'GET')).rejects.toThrow(
    'Unlock',
  );
});
it('changes the password on the persisted account without modifying recorded content', async () => {
  const session = controller();
  await session.unlock(password, (await session.load()).remote!);
  const before = workspaceSnapshotSchema.parse(
    await session.api('/api/workspace', 'GET'),
  ).workspace;
  const nextPassword = 'A different account encryption password';
  await session.changePassword(password, nextPassword);
  const fresh = controller(),
    snapshot = (await fresh.load()).remote!;
  await expect(fresh.unlock(password, snapshot)).rejects.toThrow('incorrect');
  await fresh.unlock(nextPassword, snapshot);
  expect(
    workspaceSnapshotSchema.parse(await fresh.api('/api/workspace', 'GET'))
      .workspace,
  ).toEqual(before);
});
