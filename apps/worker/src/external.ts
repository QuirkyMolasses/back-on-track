// The external agent's server side: relays one step to the model and reports
// which paid models exist and how much credit is left. Never the key.
import { z } from 'zod';
import {
  type ExternalModel,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { assistantAgentProvider } from './assistant';
import { type Env } from './env';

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
