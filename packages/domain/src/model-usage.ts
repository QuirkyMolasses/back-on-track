// What was used of KIT's models. KIT does not report it to a student's key,
// so every device counts its own answers from the exact numbers KIT sends with
// each, and the app adds up all devices. Days and months are UTC, like KIT's.
import { z } from 'zod';
import { KIT_LIMITS, type FairUsage } from './fair-use';

const amountSchema = z.strictObject({
  tokens: z.number().nonnegative(),
  requests: z.number().nonnegative(),
  /** Dollars. */
  cost: z.number().nonnegative(),
});
export type UsedAmount = z.infer<typeof amountSchema>;
/** One device in one month; or a correction, which has no days. */
export const modelUsageSchema = z.strictObject({
  id: z.uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  updatedAt: z.iso.datetime(),
  days: z.record(z.string().regex(/^\d{2}$/), amountSchema),
  /** Dollars to add, after the user entered what KIT's own page says. */
  correction: z.number().optional(),
});
export type ModelUsage = z.infer<typeof modelUsageSchema>;

const monthOf = (now: Date) => now.toISOString().slice(0, 7);
const dayOf = (now: Date) => now.toISOString().slice(8, 10);

/** The device's entry with one more answer in it; a new one each month. */
export function countAnswer(
  entry: ModelUsage | null,
  used: { tokens: number; cost: number },
  now: Date,
  newId: () => string,
): ModelUsage {
  const month = monthOf(now);
  const base =
    entry?.month === month
      ? entry
      : { id: newId(), month, days: {} as ModelUsage['days'] };
  const day = dayOf(now);
  const before = base.days[day] ?? { tokens: 0, requests: 0, cost: 0 };
  return {
    ...base,
    updatedAt: now.toISOString(),
    days: {
      ...base.days,
      [day]: {
        tokens: before.tokens + used.tokens,
        requests: before.requests + 1,
        cost: before.cost + used.cost,
      },
    },
  };
}

export type UsageSum = {
  usage: FairUsage;
  credit: { limit: number; spent: number; remaining: number; resetAt: string };
};
/** All devices together, for the current day and month. */
export function sumUsage(entries: ModelUsage[], now: Date): UsageSum {
  const month = monthOf(now);
  const day = { tokens: 0, requests: 0 };
  const all = { tokens: 0, requests: 0 };
  let cost = 0;
  const current = entries.filter((entry) => entry.month === month);
  for (const { days } of current)
    for (const [date, amount] of Object.entries(days)) {
      cost += amount.cost;
      for (const sum of date === dayOf(now) ? [day, all] : [all]) {
        sum.tokens += amount.tokens;
        sum.requests += amount.requests;
      }
    }
  const correction = current
    .filter((entry) => entry.correction !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.correction;
  const spent = Math.max(0, cost + (correction ?? 0));
  return {
    usage: { day, month: all },
    credit: {
      limit: KIT_LIMITS.credit,
      spent,
      remaining: Math.max(0, KIT_LIMITS.credit - spent),
      resetAt: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1),
      ).toISOString(),
    },
  };
}

/** The entry that makes the sum say what KIT's own page says. */
export function correctSpent(
  entries: ModelUsage[],
  spent: number,
  now: Date,
  newId: () => string,
): ModelUsage {
  const counted = sumUsage(
    entries.filter((entry) => entry.correction === undefined),
    now,
  ).credit.spent;
  return {
    ...{ id: newId(), month: monthOf(now), days: {} },
    updatedAt: now.toISOString(),
    correction: spent - counted,
  };
}
