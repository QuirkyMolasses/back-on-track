// What KIT counted for this person, so that the app stays within its fair use.
import { z } from 'zod';
import {
  FAIR_USE,
  fullest,
  type FairUsage,
} from '../../../packages/domain/src/fair-use';
import { ApiError } from './env';

type Connection = { url: string; key: string };

/** The limits are KIT's; another service has its own. */
export const atKit = ({ url }: Connection) =>
  /(^|\.)scc\.kit\.edu$/.test(new URL(url).hostname);

/** One of LiteLLM's own endpoints, which are next to the OpenAI-style /v1. */
export async function askService(
  provider: Connection,
  path: string,
  timeout = 10_000,
): Promise<unknown> {
  const base = provider.url.replace(/\/v1$/, '');
  const reply = await fetch(base + path, {
    headers: { Authorization: `Bearer ${provider.key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  }).catch(() => null);
  if (!reply?.ok) {
    await reply?.body?.cancel();
    return null;
  }
  return reply.json().catch(() => null);
}

const personSchema = z.object({
  user_id: z.string().min(1),
  spend: z.number().catch(0),
  max_budget: z.number().nullish(),
  effective_max_budget: z.number().nullish(),
  budget_reset_at: z.string().nullish(),
});
const activitySchema = z.object({
  results: z.array(
    z.object({
      date: z.string(),
      metrics: z.object({
        spend: z.number().catch(0),
        total_tokens: z.number().catch(0),
        api_requests: z.number().catch(0),
      }),
    }),
  ),
});

export type KitAccount = {
  person: z.infer<typeof personSchema> | null;
  /** Dollars this month. */
  spent: number | null;
  /** All models together: slightly more than KIT counts, never less. */
  usage: FairUsage | null;
};

async function read(provider: Connection): Promise<KitAccount> {
  const person = personSchema.safeParse(
    await askService(provider, '/v2/user/info', 4_000),
  );
  if (!person.success) return { person: null, spent: null, usage: null };
  const today = new Date().toISOString().slice(0, 10);
  const query = new URLSearchParams({
    ...{ start_date: `${today.slice(0, 7)}-01`, end_date: today },
    ...{ user_id: person.data.user_id, include_entity_breakdown: 'false' },
  });
  const activity = activitySchema.safeParse(
    await askService(
      provider,
      `/user/daily/activity/aggregated?${query}`,
      4_000,
    ),
  );
  if (!activity.success)
    return { person: person.data, spent: null, usage: null };
  const usage = {
    day: { tokens: 0, requests: 0 },
    month: { tokens: 0, requests: 0 },
  };
  let spent = 0;
  for (const { date, metrics } of activity.data.results) {
    spent += metrics.spend;
    for (const amount of date.slice(0, 10) === today
      ? [usage.day, usage.month]
      : [usage.month]) {
      amount.tokens += metrics.total_tokens;
      amount.requests += metrics.api_requests;
    }
  }
  return { person: person.data, spent, usage };
}

/** Asked at most once a minute. */
let known: { key: string; at: number; account: Promise<KitAccount> } | null =
  null;
export function kitAccount(provider: Connection): Promise<KitAccount> {
  if (!atKit(provider))
    return Promise.resolve({ person: null, spent: null, usage: null });
  const key = `${provider.url} ${provider.key}`;
  if (known?.key !== key || Date.now() - known.at > 60_000)
    known = { key, at: Date.now(), account: read(provider) };
  return known.account;
}

/**
 * Refuses a request to a free model shortly before KIT's limit. What waits
 * for the service tries again by itself. Unknown usage refuses nothing.
 */
export async function withinFairUse(provider: Connection) {
  const { usage } = await kitAccount(provider);
  if (!usage) return;
  const most = fullest(usage);
  if (most.share >= FAIR_USE.hold)
    throw new ApiError(
      429,
      `Paused to stay within KIT's fair use: ${Math.round(most.share * 100)}% of ${most.id === 'monthTokens' ? "this month's" : "today's"} limit for the free models is used. It goes on after midnight (UTC)${most.id === 'monthTokens' ? ' on the first of next month' : ''}.`,
    );
}
