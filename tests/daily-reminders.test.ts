import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { fixtureAccount, startWorkspaceBackend } from './e2e/workspace-backend';

let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  vi.stubGlobal('navigator', { onLine: true });
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => {
  await backend?.close();
  vi.unstubAllGlobals();
});

const api = (method: string, body?: unknown) =>
  fetch(backend.origin + '/api/reminders', {
    method,
    headers: {
      Authorization: 'Bearer fixture-user',
      'Content-Type': 'application/json',
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

it('keeps only the reminder time and sends each reminder once a day', async () => {
  expect(await (await api('GET')).json()).toEqual({
    enabled: false,
    minuteOfDay: 480,
    timeZone: 'Europe/Berlin',
  });
  expect(
    (await api('PUT', { enabled: true, minuteOfDay: 0, timeZone: 'Mars/Base' }))
      .status,
  ).toBe(400);
  const saved = { enabled: true, minuteOfDay: 0, timeZone: 'Europe/Berlin' };
  expect((await api('PUT', saved)).status).toBe(200);
  expect(await (await api('GET')).json()).toEqual(saved);
  const claim = async () =>
    (
      await backend.db.query<{ claimed: unknown }>(
        'select public.claim_daily_reminders() as claimed',
      )
    ).rows[0]!.claimed;
  // Due since midnight: claimed once, then not again the same day.
  expect(await claim()).toEqual([{ user_id: fixtureAccount, devices: [] }]);
  expect(await claim()).toEqual([]);
  const row = (
    await backend.db.query<Record<string, unknown>>(
      'select * from daily_reminders where user_id=$1',
      [fixtureAccount],
    )
  ).rows[0]!;
  // Nothing about projects or deadlines is stored.
  expect(Object.keys(row).sort()).toEqual([
    'enabled',
    'last_sent_on',
    'minute_of_day',
    'time_zone',
    'updated_at',
    'user_id',
  ]);
});

it('allows study blocks of up to three hours in the interval table', async () => {
  const insert = (minutes: number) =>
    backend.db.query(
      'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,0,$3)',
      [fixtureAccount, crypto.randomUUID(), minutes * 60_000],
    );
  await expect(insert(180)).resolves.toBeDefined();
  await expect(insert(181)).rejects.toThrow();
});
