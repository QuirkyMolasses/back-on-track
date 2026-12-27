import 'fake-indexeddb/auto';
import { createDecipheriv } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import type { StudySource } from '../packages/domain/src/study-signal';
import { fixtureAccount, startWorkspaceBackend } from './e2e/workspace-backend';

const transport = vi.hoisted(() => ({ origin: '' }));
const call = (path: string, token: string, method = 'GET', body?: unknown) =>
  fetch(transport.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
vi.mock('../apps/web/src/api-transport', async (original) => ({
  ...(await original<typeof import('../apps/web/src/api-transport')>()),
  apiTransport: async (path: string, method = 'GET', body?: unknown) => {
    const response = await call(path, 'fixture-user', method, body);
    const value: unknown = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(value));
    return value;
  },
}));

let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  backend = await startWorkspaceBackend();
  transport.origin = backend.origin;
}, 30000);
afterAll(async () => {
  await backend?.close();
  vi.unstubAllGlobals();
});

/** As StudyTime.java does it. */
function open(content: string, source: StudySource) {
  const bytes = Buffer.from(content, 'base64url');
  const cipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(source.key, 'base64url'),
    bytes.subarray(0, 12),
  );
  cipher.setAuthTag(bytes.subarray(-16));
  return Number(
    Buffer.concat([
      cipher.update(bytes.subarray(12, -16)),
      cipher.final(),
    ]).toString(),
  );
}

it('passes the end of study time to phones without the server reading it', async () => {
  const password = 'Study signal password for tests';
  const laptop = new PrivateVaultController(fixtureAccount);
  await laptop.create(password);
  const end = 1_800_000_000_000;
  await laptop.api('/api/study-time', 'PUT', { until: end });

  const phone = new PrivateVaultController(fixtureAccount);
  await phone.unlock(password, (await phone.load()).remote!);
  const source = (await phone.api('/api/study-time', 'GET')) as StudySource;
  expect(await laptop.api('/api/study-time', 'GET')).toEqual(source);

  // The phone reads with the token alone.
  const read = async () => {
    const response = await call('/api/study-time', source.reader);
    expect(response.status).toBe(200);
    return ((await response.json()) as { content: string }).content;
  };
  const running = await read();
  expect(open(running, source)).toBe(end);
  await laptop.api('/api/study-time', 'PUT', { until: 0 });
  const over = await read();
  expect(open(over, source)).toBe(0);
  expect(over).toHaveLength(running.length);

  // How long ago it was confirmed shows a phone that the laptop was closed.
  const age = async () =>
    (
      (await (await call('/api/study-time', source.reader)).json()) as {
        age: number;
      }
    ).age;
  expect(await age()).toBeLessThan(60_000);
  await backend.db.query(
    "update study_signals set updated_at = updated_at - interval '6 minutes'",
  );
  expect(await age()).toBeGreaterThan(300_000);
  await laptop.api('/api/study-time', 'PUT', { until: 0 });
  expect(await age()).toBeLessThan(60_000);

  const { rows } = await backend.db.query('select * from study_signals');
  expect(rows).toHaveLength(1);
  for (const secret of [source.reader, source.key, String(end)])
    expect(JSON.stringify(rows)).not.toContain(secret);

  // The token opens nothing else, and a wrong one finds nothing.
  for (const [path, method] of [
    ['/api/study-time', 'PUT'],
    ['/api/private-vault', 'GET'],
    ['/api/account', 'DELETE'],
  ] as const)
    expect(
      (
        await call(
          path,
          source.reader,
          method,
          method === 'GET' ? undefined : {},
        )
      ).status,
    ).toBe(403);
  const wrong = await call('/api/study-time', 'bot_study_' + 'A'.repeat(43));
  expect(await wrong.json()).toEqual({ content: null, age: 0 });
  expect((await call('/api/study-time', 'bot_study_short')).status).toBe(401);
});
