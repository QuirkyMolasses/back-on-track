// What an answer took. What the service said is kept apart from what the app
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
export type RequestMeasure = {
  model: string;
  usage: Usage;
  /** Input and output are estimates: the service said nothing. */
  estimated?: true;
};

/** A whole answer, its subagents included. */
export type Taken = {
  /** From the question to the answer. */
  ms: number;
  requests: number;
  input: number;
  /** Of the input: read from a cache; null unless every request says it. */
  cached: number | null;
  output: number;
  /** Some of the tokens are estimated. */
  estimated: boolean;
  /** Dollars; null unless every request came with its cost. */
  cost: number | null;
};
export function sumUp(requests: RequestMeasure[]): Omit<Taken, 'ms'> {
  /** Only what every request says: part of it would look like all of it. */
  const whole = (part: 'cached' | 'cost') =>
    requests.length && requests.every(({ usage }) => usage[part] !== null)
      ? sum((usage) => usage[part] ?? 0)
      : null;
  const sum = (part: (usage: Usage) => number) =>
    requests.reduce((total, { usage }) => total + part(usage), 0);
  return {
    requests: requests.length,
    input: sum(({ input }) => input),
    cached: whole('cached'),
    output: sum(({ output }) => output),
    estimated: requests.some(({ estimated }) => estimated),
    cost: whole('cost'),
  };
}
