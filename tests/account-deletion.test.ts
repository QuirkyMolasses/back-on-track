import { afterAll, beforeAll, expect, it } from 'vitest';
import { loggable } from '../apps/worker/src/env';
import {
  fixtureAccount,
  secondFixtureAccount,
  startWorkspaceBackend,
} from './e2e/workspace-backend';

let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend({ adminEmail: 'fixture@example.com' });
}, 30000);
afterAll(async () => {
  await backend?.close();
});
const call = (path: string, token: string, method = 'GET', body?: unknown) =>
  fetch(backend.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

it('shuts every table to the outside and ties it to the account', async () => {
  const { rows } = await backend.db.query<{ name: string; rls: boolean }>(
    "select relname as name, relrowsecurity as rls from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and relkind='r'",
  );
  expect(rows.length).toBeGreaterThan(20);
  expect(rows.filter(({ rls }) => !rls)).toEqual([]);
  // Each table goes with the account, directly or through another table.
  const { rows: links } = await backend.db.query<{ a: string; b: string }>(
    "select conrelid::regclass::text as a, confrelid::regclass::text as b from pg_constraint where contype='f' and confdeltype='c'",
  );
  const gone = new Set(['auth.users']);
  for (let before = 0; before !== gone.size;) {
    before = gone.size;
    for (const { a, b } of links) if (gone.has(b)) gone.add(a);
  }
  expect(rows.map(({ name }) => name).filter((n) => !gone.has(n))).toEqual([]);
});

it('deletes an account with everything it stored, and only that one', async () => {
  // Two accounts with data; the second is still waiting for its approval.
  await call('/api/access', 'fixture-user');
  await call('/api/access', 'fixture-user-b');
  for (const id of [fixtureAccount, secondFixtureAccount])
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [id, 'Fixture', 'b'.repeat(32), 'hash-' + id, '2099-01-01T00:00:00Z'],
    );
  const rows = async (id: string) =>
    (
      await backend.db.query<{ count: number }>(
        'select (select count(*) from extension_connections where user_id=$1)::int+(select count(*) from account_approvals where user_id=$1)::int as count',
        [id],
      )
    ).rows[0]!.count;
  expect(await rows(secondFixtureAccount)).toBe(2);

  for (const body of [{}, { email: 'fixture@example.com' }])
    expect(
      (await call('/api/account', 'fixture-user-b', 'DELETE', body)).status,
    ).toBe(400);
  expect((await call('/api/account', 'nobody', 'DELETE', {})).status).toBe(401);
  expect(await rows(secondFixtureAccount)).toBe(2);

  const done = await call('/api/account', 'fixture-user-b', 'DELETE', {
    email: ' Second@example.com ',
  });
  expect(done.status).toBe(200);
  expect(await rows(secondFixtureAccount)).toBe(0);
  expect(await rows(fixtureAccount)).toBe(2);
});

it('keeps what users entered out of the operator’s log', () => {
  expect(
    loggable(
      new Error(
        'duplicate key value violates unique constraint "courses_pkey" for a@b.de: Key (name)=(Secret course) "My notes"',
      ),
    ),
  ).toBe(
    'Error: duplicate key value violates unique constraint "courses_pkey" for [email] Key (name)=([value]) [value]',
  );
  expect(loggable({ text: 'Secret' })).toBe('unknown error');
});
