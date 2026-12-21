import { emptyWorkspace } from '../packages/domain/src/index';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  secondFixtureAccount,
  startWorkspaceBackend,
} from './e2e/workspace-backend';

let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend({ adminEmail: 'Fixture@Example.com' });
}, 30000);
afterAll(async () => {
  await backend?.close();
});

const call = (
  path: string,
  token: string,
  init: { method?: string; body?: unknown } = {},
) =>
  fetch(backend.origin + path, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(init.body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

it('lets only the administrator in until the administrator approves an account', async () => {
  // A new account is recorded as pending and blocked from every account API.
  const pending = await (await call('/api/access', 'fixture-user-b')).json();
  expect(pending).toMatchObject({
    status: 'pending',
    admin: false,
    approvalsEnabled: true,
  });
  const blocked = await call('/api/workspace', 'fixture-user-b');
  expect(blocked.status).toBe(403);
  expect((await blocked.json()).error).toContain('approval');
  expect((await call('/api/admin/accounts', 'fixture-user-b')).status).toBe(
    403,
  );

  // The administrator (matched case-insensitively) is approved automatically.
  const admin = await (await call('/api/access', 'fixture-user')).json();
  expect(admin).toMatchObject({ status: 'approved', admin: true });
  expect((await call('/api/private-vault', 'fixture-user')).status).toBe(200);
  const listed = await (
    await call('/api/admin/accounts', 'fixture-user')
  ).json();
  const request = listed.accounts.find(
    (account: { email: string }) => account.email === 'second@example.com',
  );
  expect(request).toMatchObject({ status: 'pending' });

  // Approval opens the account; rejection closes it again. Approved
  // accounts must encrypt their content: readable content routes stay shut.
  expect(
    (
      await call('/api/admin/accounts', 'fixture-user', {
        method: 'POST',
        body: { userId: request.user_id, status: 'approved' },
      })
    ).status,
  ).toBe(200);
  const vault = await call('/api/private-vault', 'fixture-user-b');
  expect(vault.status).toBe(200);
  expect(await vault.json()).toMatchObject({ requiresEncryption: true });
  expect((await call('/api/workspace', 'fixture-user-b')).status).toBe(423);
  await call('/api/admin/accounts', 'fixture-user', {
    method: 'POST',
    body: { userId: request.user_id, status: 'rejected' },
  });
  expect((await call('/api/private-vault', 'fixture-user-b')).status).toBe(403);

  // The administrator cannot lock themselves out.
  const self = listed.accounts.find(
    (account: { email: string }) => account.email === 'fixture@example.com',
  );
  expect(
    (
      await call('/api/admin/accounts', 'fixture-user', {
        method: 'POST',
        body: { userId: self.user_id, status: 'rejected' },
      })
    ).status,
  ).toBe(400);
});

it('refuses direct database access from accounts that are not approved', async () => {
  const asSecond = `reset role; set role authenticated; select set_config('request.jwt.claim.sub','${secondFixtureAccount}',false);`;
  const save = () =>
    backend.db.query(
      'insert into public.workspaces(user_id,preferences) values($1,$2::jsonb)',
      [secondFixtureAccount, JSON.stringify(emptyWorkspace().preferences)],
    );
  // The previous test left the second account rejected.
  await backend.db.exec(asSecond);
  await expect(save()).rejects.toThrow(/row-level security/);
  // Nor can an account read or change approvals itself.
  await expect(
    backend.db.query('select * from public.account_approvals'),
  ).rejects.toThrow(/permission denied/);
  await backend.db.exec('reset role');
  await backend.db.query(
    "update public.account_approvals set status='approved' where user_id=$1",
    [secondFixtureAccount],
  );
  await backend.db.exec(asSecond);
  try {
    await save();
    expect(
      (await backend.db.query('select count(*)::int n from public.workspaces'))
        .rows,
    ).toEqual([{ n: 1 }]);
  } finally {
    await backend.db.exec('reset role');
  }
});
