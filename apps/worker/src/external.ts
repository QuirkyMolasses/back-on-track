// The external agent's server side: relays one step to the model and reports
// which paid models exist and how much credit is left. Never the key.
import { z } from 'zod';
import {
  EXTERNAL,
  type ExternalModel,
  type ExternalRequest,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { ASSISTANT_FIRST_RESPONSE_TIMEOUT } from '../../../packages/domain/src/assistant';
import { assistantAgentProvider, requestProvider } from './assistant';
import { ApiError, type Env } from './env';

/** ASSISTANT_EXTERNAL=off keeps everything on local models. */
export const externalAllowed = (env: Env) =>
  env.ASSISTANT_EXTERNAL?.trim().toLowerCase() !== 'off';

type Connection = ReturnType<typeof assistantAgentProvider>;

async function ask(provider: Connection, path: string): Promise<unknown> {
  // LiteLLM's own endpoints are next to the OpenAI-style /v1.
  const base = provider.url.replace(/\/v1$/, '');
  const reply = await fetch(base + path, {
    headers: { Authorization: `Bearer ${provider.key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!reply?.ok) {
    await reply?.body?.cancel();
    return null;
  }
  return reply.json().catch(() => null);
}

const modelInfoSchema = z.object({
  data: z.array(
    z.object({
      model_name: z.string(),
      model_info: z
        .object({
          mode: z.string().nullish(),
          input_cost_per_token: z.number().nullish(),
          output_cost_per_token: z.number().nullish(),
        })
        .nullish(),
    }),
  ),
});
/** Models and prices change rarely; asked at most every ten minutes. */
let known: { url: string; at: number; models: ExternalModel[] } | null = null;

/** The paid chat models of the service, cheapest first. */
export async function externalModels(
  provider: Connection,
  env: Env,
): Promise<ExternalModel[]> {
  // The switch holds for every way to a paid model.
  if (!externalAllowed(env)) return [];
  if (known?.url === provider.url && Date.now() - known.at < 600_000)
    return known.models;
  const parsed = modelInfoSchema.safeParse(
    await ask(provider, '/v1/model/info'),
  );
  if (!parsed.success) return [];
  const paid = new Map<string, ExternalModel>();
  for (const { model_name: id, model_info: info } of parsed.data.data) {
    const input = info?.input_cost_per_token ?? 0;
    const output = info?.output_cost_per_token ?? 0;
    if (output <= 0 || (info?.mode && info.mode !== 'chat')) continue;
    const million = (price: number) =>
      Math.round(price * 1_000_000 * 1_000) / 1_000;
    paid.set(id, { id, input: million(input), output: million(output) });
  }
  const chosen = (env.ASSISTANT_EXTERNAL_MODELS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const all = [...paid.values()];
  // The service's aliases always point at its current models.
  const aliases = all.filter(({ id }) => id.startsWith('alias.'));
  const models = (
    chosen.length
      ? all.filter(({ id }) => chosen.includes(id))
      : aliases.length
        ? aliases
        : all
  )
    .sort((a, b) => a.output - b.output)
    .slice(0, 20);
  known = { url: provider.url, at: Date.now(), models };
  return models;
}

const keyInfoSchema = z.object({
  info: z.object({
    spend: z.number(),
    max_budget: z.number().nullish(),
    budget_reset_at: z.string().nullish(),
  }),
});

export async function externalStatus(env: Env): Promise<ExternalStatus> {
  const provider = assistantAgentProvider(env);
  const [models, key] = await Promise.all([
    externalModels(provider, env),
    ask(provider, '/key/info'),
  ]);
  const parsed = keyInfoSchema.safeParse(key);
  const info = parsed.success ? parsed.data.info : null;
  const limit = info?.max_budget ?? null;
  return {
    local: provider.model,
    models,
    credit: info && {
      limit,
      spent: info.spend,
      remaining: limit === null ? null : Math.max(0, limit - info.spend),
      resetAt: info.budget_reset_at ?? null,
    },
  };
}

/**
 * One step of the single agent of before the teams, kept for tabs that still
 * use it: the provider's own stream, passed on as it is.
 */
export async function runExternalStep(
  env: Env,
  body: ExternalRequest,
  signal: AbortSignal,
) {
  const provider = assistantAgentProvider(env);
  const price = body.model
    ? (await externalModels(provider, env)).find(({ id }) => id === body.model)
    : null;
  if (price === undefined)
    throw new ApiError(400, 'This external model is not available.');
  const upstream = await requestProvider(
    provider,
    'chat/completions',
    {
      model: price?.id ?? provider.model,
      store: body.store,
      max_tokens: EXTERNAL.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: body.system },
        { role: 'user', content: body.prompt },
      ],
    },
    signal,
    ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  );
  // From here on the bytes flow through without any code of ours running; the
  // total time limit of the request still applies.
  upstream.done();
  return new Response(upstream.reply.body, {
    headers: {
      'Content-Type':
        upstream.reply.headers.get('content-type') ?? 'text/event-stream',
      'Cache-Control': 'no-store',
    },
  });
}
