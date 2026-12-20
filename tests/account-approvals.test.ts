import { afterAll, beforeAll, expect, it } from 'vitest';
import { startWorkspaceBackend } from './e2e/workspace-backend';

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
  expect((await call('/api/workspace', 'fixture-user')).status).toBe(200);
  const listed = await (
    await call('/api/admin/accounts', 'fixture-user')
  ).json();
  const request = listed.accounts.find(
    (account: { email: string }) => account.email === 'second@example.com',
  );
  expect(request).toMatchObject({ status: 'pending' });

  // Approval opens the account; rejection closes it again.
  expect(
    (
      await call('/api/admin/accounts', 'fixture-user', {
        method: 'POST',
        body: { userId: request.user_id, status: 'approved' },
      })
    ).status,
  ).toBe(200);
  expect((await call('/api/workspace', 'fixture-user-b')).status).toBe(200);
  await call('/api/admin/accounts', 'fixture-user', {
    method: 'POST',
    body: { userId: request.user_id, status: 'rejected' },
  });
  expect((await call('/api/workspace', 'fixture-user-b')).status).toBe(403);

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
