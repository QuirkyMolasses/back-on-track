// What an answer took: counted per request to a model, for the agent and each
// of its subagents. What the service said is kept apart from what the app
// only estimates, and nothing that nobody reported is made up.
import { z } from 'zod';

const count = z.number().nonnegative();
/** Tokens as the service counts them; null is what it did not say. */
export const usageSchema = z.object({
  input: count,
  /** Of the input: read from the service's cache. */
  cached: count.nullable(),
  output: count,
  /** Of the output: hidden thoughts. */
  thinking: count.nullable(),
  /** Dollars, as KIT reports them. */
  cost: count.nullable(),
});
export type Usage = z.infer<typeof usageSchema>;

/** The `usage` of an OpenAI-compatible service, whole or in a stream. */
export const serviceUsageSchema = z
  .object({
    prompt_tokens: z.number().nullish(),
    completion_tokens: z.number().nullish(),
    cost: z.number().nullish(),
    prompt_tokens_details: z
      .object({ cached_tokens: z.number().nullish() })
      .nullish()
      .catch(null),
    completion_tokens_details: z
      .object({ reasoning_tokens: z.number().nullish() })
      .nullish()
      .catch(null),
  })
  .nullish()
  .catch(null);
export function readUsage(raw: unknown): Usage | null {
  const said = serviceUsageSchema.parse(raw);
  if (!said || (said.prompt_tokens == null && said.completion_tokens == null))
    return null;
  return {
    input: said.prompt_tokens ?? 0,
    cached: said.prompt_tokens_details?.cached_tokens ?? null,
    output: said.completion_tokens ?? 0,
    thinking: said.completion_tokens_details?.reasoning_tokens ?? null,
    cost: said.cost ?? null,
  };
}

/** One request to a model. */
export const requestMeasureSchema = z.strictObject({
  /** The agent itself is ''; its subagents are 'subagent:1' and so on. */
  who: z.string().max(40),
  model: z.string().max(200),
  effort: z.string().max(20).optional(),
  /** From sending to the last word, without waiting for KIT's limits. */
  ms: count,
  /** Waited before it, to stay within KIT's limits. */
  held: count,
  usage: usageSchema.strict(),
  /** Input and output are estimates: the service said nothing. */
  estimated: z.literal(true).optional(),
  /** Times it was sent; more than one after a short failure. */
  tries: count,
  failed: z.string().max(300).optional(),
  /** Characters of each part of the request. */
  parts: z.record(z.string().max(60), count),
});
export type RequestMeasure = z.infer<typeof requestMeasureSchema>;
/** What one of them did, by kind of step. */
export const workMeasureSchema = z.strictObject({
  who: z.string().max(40),
  title: z.string().max(200),
  steps: z.record(z.string().max(20), count),
});
export type WorkMeasure = z.infer<typeof workMeasureSchema>;
export const measuredSchema = z.strictObject({
  /** From the question to the answer. */
  ms: count,
  requests: z.array(requestMeasureSchema).max(2_000),
  work: z.array(workMeasureSchema).max(500),
});
export type Measured = z.infer<typeof measuredSchema>;

export const CURRENCIES = ['$', '€'] as const;
/** What the user says a model costs, for a million tokens. */
export const modelPriceSchema = z.strictObject({
  /** The model. */
  id: z.string().min(1).max(200),
  currency: z.enum(CURRENCIES),
  input: count.max(10_000),
  /** Read from the cache; missing: like any other input. */
  cached: count.max(10_000).optional(),
  output: count.max(10_000),
  updatedAt: z.iso.datetime(),
});
export type ModelPrice = z.infer<typeof modelPriceSchema>;

export type Cost = {
  amounts: Partial<Record<(typeof CURRENCIES)[number], number>>;
  /** Some of it rests on estimated tokens. */
  estimated: boolean;
  /** Models nobody said a price for: what they cost is not in it. */
  unknown: string[];
};
/** KIT's own word first, then the user's price; else it is not known. */
export function costOf(
  requests: Pick<RequestMeasure, 'model' | 'usage' | 'estimated'>[],
  prices: ModelPrice[],
): Cost {
  const byModel = new Map(prices.map((price) => [price.id, price]));
  const cost: Cost = { amounts: {}, estimated: false, unknown: [] };
  const add = (currency: (typeof CURRENCIES)[number], amount: number) =>
    (cost.amounts[currency] = (cost.amounts[currency] ?? 0) + amount);
  for (const { model, usage, estimated } of requests) {
    const price = byModel.get(model);
    if (usage.cost !== null) add('$', usage.cost);
    else if (price) {
      const cached = Math.min(usage.cached ?? 0, usage.input);
      add(
        price.currency,
        ((usage.input - cached) * price.input +
          cached * (price.cached ?? price.input) +
          usage.output * price.output) /
          1_000_000,
      );
      if (estimated) cost.estimated = true;
    } else if (!cost.unknown.includes(model)) cost.unknown.push(model);
  }
  return cost;
}

/** A sum, and how much of it the services reported themselves. */
export type Tokens = {
  input: number;
  /** null: no service said anything about it. */
  cached: number | null;
  output: number;
  thinking: number | null;
  requests: number;
  /** Requests whose tokens are estimated. */
  estimated: number;
  /** Requests whose service said nothing about its cache, or its thoughts. */
  cacheUnsaid: number;
  thinkingUnsaid: number;
};
export function sumTokens(requests: RequestMeasure[]): Tokens {
  const sum: Tokens = {
    ...{ input: 0, cached: null, output: 0, thinking: null },
    ...{ requests: requests.length, estimated: 0 },
    ...{ cacheUnsaid: 0, thinkingUnsaid: 0 },
  };
  for (const { usage, estimated } of requests) {
    sum.input += usage.input;
    sum.output += usage.output;
    if (estimated) sum.estimated++;
    if (usage.cached === null) sum.cacheUnsaid++;
    else sum.cached = (sum.cached ?? 0) + usage.cached;
    if (usage.thinking === null) sum.thinkingUnsaid++;
    else sum.thinking = (sum.thinking ?? 0) + usage.thinking;
  }
  return sum;
}

/** Everything about one of them, or about all together. */
export function summed({ requests, work }: Measured, who?: string) {
  const mine = <E extends { who: string }>(list: E[]) =>
    who === undefined ? list : list.filter((one) => one.who === who);
  const asked = mine(requests);
  const steps = (kind: string) =>
    mine(work).reduce((sum, one) => sum + (one.steps[kind] ?? 0), 0);
  return {
    tokens: sumTokens(asked),
    ms: asked.reduce((sum, { ms }) => sum + ms, 0),
    held: asked.reduce((sum, { held }) => sum + held, 0),
    searches: steps('search'),
    read: steps('read'),
    opened: steps('opened'),
    retries:
      steps('retry') + asked.reduce((sum, { tries }) => sum + tries - 1, 0),
    failures: asked.filter(({ failed }) => failed !== undefined).length,
  };
}

/** The mean size of each part over the requests that had it, largest first. */
export function partSizes(requests: RequestMeasure[]) {
  const all = new Map<string, { chars: number; requests: number }>();
  for (const { parts } of requests)
    for (const [name, chars] of Object.entries(parts)) {
      const known = all.get(name) ?? { chars: 0, requests: 0 };
      all.set(name, {
        chars: known.chars + chars,
        requests: known.requests + 1,
      });
    }
  return [...all]
    .map(([name, { chars, requests }]) => ({
      ...{ name, requests },
      mean: Math.round(chars / requests),
    }))
    .sort((a, b) => b.mean - a.mean);
}
