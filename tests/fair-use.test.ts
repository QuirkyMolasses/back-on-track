import { afterEach, expect, it, vi } from 'vitest';
import { fullest, modelHost, paceWait } from '../packages/domain/src/fair-use';
import { externalStatus } from '../apps/worker/src/external';
import { withinFairUse } from '../apps/worker/src/fair-use';
import type { Env } from '../apps/worker/src/env';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Each test has its own key, since the answers are kept for a minute. */
const kit = (
  key: string,
  day: number,
  person: object = {},
  reported = true,
) => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    asked.push(url.pathname + url.search);
    if (url.pathname === '/key/info')
      return Response.json({ info: { spend: 0.5, max_budget: null } });
    if (url.pathname === '/v2/user/info' && reported)
      return Response.json({ user_id: 'person', spend: 9, ...person });
    if (url.pathname === '/user/daily/activity/aggregated')
      return Response.json({
        results: [
          ['2026-12-27', day, 100, 1],
          ['2026-12-03', 20_000_000, 300, 0.75],
        ].map(([date, total_tokens, api_requests, spend]) => ({
          date,
          metrics: { total_tokens, api_requests, spend },
        })),
      });
    return new Response('', { status: 404 });
  });
  vi.useFakeTimers({ now: new Date('2026-12-27T12:00:00Z') });
  const provider = { url: 'https://litellm.scc.kit.edu/v1', key };
  const env = {
    ASSISTANT_API_BASE_URL: provider.url,
    ASSISTANT_API_KEY: key,
    ASSISTANT_CHAT_MODEL: 'alias.complex-local',
  } as unknown as Env;
  return { asked, provider, env };
};

it("reports KIT's own numbers for the person and the monthly credit", async () => {
  const { env, asked } = kit('one', 10_000_000);
  const status = await externalStatus(env);
  expect(status.usage).toEqual({
    day: { tokens: 10_000_000, requests: 100 },
    month: { tokens: 30_000_000, requests: 400 },
  });
  // No limit is named: KIT's $5, with what was spent this month.
  expect(status.credit).toEqual({
    ...{ limit: 5, spent: 1.75, remaining: 3.25 },
    resetAt: '2027-01-01T00:00:00.000Z',
  });
  expect(asked.find((path) => path.includes('activity'))).toContain(
    'start_date=2026-12-01&end_date=2026-12-27&user_id=person',
  );
  const named = kit('two', 1, { spend: 4, max_budget: 5 });
  expect((await externalStatus(named.env)).credit).toMatchObject({
    ...{ limit: 5, spent: 4, remaining: 1 },
  });
});

it('pauses the free models before the limit, and never without numbers', async () => {
  await expect(
    withinFairUse(kit('three', 44_000_000).provider),
  ).resolves.toBeUndefined();
  await expect(
    withinFairUse(kit('four', 46_000_000).provider),
  ).rejects.toMatchObject({ status: 429, message: /92% of today's/ });
  await expect(
    withinFairUse(kit('five', 99_000_000, {}, false).provider),
  ).resolves.toBeUndefined();
  // Another service has other limits and is not asked.
  const other = kit('six', 99_000_000);
  await withinFairUse({ url: 'https://ai.example/v1', key: 'six' });
  expect(other.asked).toEqual([]);
});

it('spreads requests over minutes and hours', () => {
  const now = 10_000_000;
  expect(paceWait([], 100_000, now)).toBe(0);
  // A single request never waits for itself.
  expect(paceWait([], 900_000, now)).toBe(0);
  const sent = [
    { at: now - 50_000, tokens: 300_000 },
    { at: now - 20_000, tokens: 200_000 },
  ];
  expect(paceWait(sent, 30_000, now)).toBe(0);
  expect(paceWait(sent, 100_000, now)).toBe(10_000);
  const many = Array.from({ length: 54 }, () => ({
    at: now - 1_000,
    tokens: 1,
  }));
  expect(paceWait(many, 1, now)).toBe(59_000);
  const hour = Array.from({ length: 11 }, (_, index) => ({
    at: now - 3_000_000 + index * 120_000,
    tokens: 500_000,
  }));
  expect(paceWait(hour, 10_000, now)).toBe(600_000);
});

it('names the fullest limit and where a model runs', () => {
  expect(
    fullest({
      day: { tokens: 1, requests: 1_900 },
      month: { tokens: 200_000_000, requests: 9 },
    }),
  ).toMatchObject({ id: 'dayRequests', share: 0.95 });
  expect(
    ['azure.gpt-6-luna', 'alias.simple-gpt', 'google.gemini-4-neon'].map(
      modelHost,
    ),
  ).toEqual([
    'Microsoft Azure (EU)',
    'Microsoft Azure (EU)',
    'Google Cloud (EU)',
  ]);
  expect(modelHost('alias.complex-claude')).toBe('Google Cloud (EU)');
  expect(modelHost('kit.glm-5.3-flash')).toBe('KIT');
  expect(modelHost('something')).toBeNull();
});
