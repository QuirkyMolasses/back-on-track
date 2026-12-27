import { afterEach, expect, it, vi } from 'vitest';
import { fullest, modelHost, paceWait } from '../packages/domain/src/fair-use';
import {
  correctSpent,
  countAnswer,
  sumUsage,
  type ModelUsage,
} from '../packages/domain/src/model-usage';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { assistantContentApi } from '../apps/web/src/assistant-content-api';
import { countUsage, usageNow } from '../apps/web/src/model-usage';
import { paced } from '../apps/web/src/pace';

afterEach(() => vi.useRealTimers());
const newId = () => crypto.randomUUID();
const at = (time: string) => new Date(`2026-12-${time}:00Z`);

it('adds up the answers of all devices per UTC day and month', () => {
  let laptop: ModelUsage | null = null;
  for (const time of ['26T23:59', '27T00:01', '27T09:00'])
    laptop = countAnswer(laptop, { tokens: 100, cost: 0.5 }, at(time), newId);
  const phone = countAnswer(
    null,
    { tokens: 7, cost: 0 },
    at('27T10:00'),
    newId,
  );
  const sum = sumUsage([laptop!, phone], at('27T12:00'));
  expect(sum.usage).toEqual({
    day: { tokens: 207, requests: 3 },
    month: { tokens: 307, requests: 4 },
  });
  expect(sum.credit).toEqual({
    ...{ limit: 5, spent: 1.5, remaining: 3.5 },
    resetAt: '2027-01-01T00:00:00.000Z',
  });
  // The next month begins with a new entry; the old one no longer counts.
  const january = new Date('2027-01-01T00:00:00Z');
  const next = countAnswer(laptop, { tokens: 1, cost: 0 }, january, newId);
  expect(next.id).not.toBe(laptop!.id);
  expect(sumUsage([laptop!, next], january).usage.month.tokens).toBe(1);
});

it("takes over what KIT's own page says and counts on from there", () => {
  const now = at('27T12:00');
  const counted = countAnswer(null, { tokens: 1, cost: 1 }, now, newId);
  const first = correctSpent([counted], 2.25, now, newId);
  expect(sumUsage([counted, first], now).credit.spent).toBe(2.25);
  const later = at('28T12:00');
  const more = countAnswer(counted, { tokens: 1, cost: 0.5 }, later, newId);
  expect(sumUsage([more, first], later).credit.spent).toBe(2.75);
  // Entered again: only the newest correction counts.
  const second = correctSpent([more, first], 4, later, newId);
  expect(sumUsage([more, first, second], later).credit.spent).toBe(4);
});

it('keeps one entry per device in the vault', () => {
  const database = new PrivateContentDatabase(crypto.randomUUID(), {
    ...{ version: 1, tables: {} },
  });
  const path = '/api/assistant/usage';
  const one = countAnswer(null, { tokens: 1, cost: 0 }, at('27T01:00'), newId);
  const same = countAnswer(one, { tokens: 1, cost: 0 }, at('27T02:00'), newId);
  const other = countAnswer(
    null,
    { tokens: 5, cost: 0 },
    at('27T03:00'),
    newId,
  );
  for (const entry of [one, same, other])
    assistantContentApi(database, path, 'PUT', [entry]);
  expect(assistantContentApi(database, path, 'GET', undefined)).toEqual({
    usage: [other, same],
  });
});

it('sends nothing more to the free models shortly before the limit', async () => {
  const signal = new AbortController().signal;
  const account = crypto.randomUUID();
  countUsage(account, { tokens: 44_000_000, cost: 0 });
  expect(usageNow(account).usage.day.requests).toBe(1);
  await expect(paced(account, 300, signal)).resolves.toBeUndefined();
  countUsage(account, { tokens: 2_000_000, cost: 0 });
  await expect(paced(account, 300, signal)).rejects.toThrow(/92% of today's/);
  // Another account has its own limits.
  await expect(
    paced(crypto.randomUUID(), 300, signal),
  ).resolves.toBeUndefined();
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
