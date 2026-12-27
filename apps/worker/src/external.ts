// The external agent's server side: relays one step to the model and reports
// which paid models exist and how much credit is left. Never the key.
import { z } from 'zod';
import {
  type ExternalModel,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { assistantAgentProvider } from './assistant';
import { type Env } from './env';
import { KIT_LIMITS } from '../../../packages/domain/src/fair-use';
import { askService, atKit, kitAccount } from './fair-use';

type Connection = ReturnType<typeof assistantAgentProvider>;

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
    await askService(provider, '/v1/model/info'),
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
  const [models, key, kit] = await Promise.all([
    externalModels(provider, env),
    askService(provider, '/key/info'),
    kitAccount(provider),
  ]);
  const parsed = keyInfoSchema.safeParse(key);
  const limited = (
    spent: number,
    limit: number | null | undefined,
    resetAt: string | null | undefined,
  ) => ({
    limit: limit ?? null,
    spent,
    remaining: limit == null ? null : Math.max(0, limit - spent),
    resetAt: resetAt ?? null,
  });
  const { person } = kit;
  // The credit belongs to the person, whichever key or page used it; a key
  // can have a smaller limit of its own.
  const known = [
    ...(person
      ? [
          limited(
            person.spend,
            person.effective_max_budget ?? person.max_budget,
            person.budget_reset_at,
          ),
        ]
      : []),
    ...(parsed.success
      ? [
          limited(
            parsed.data.info.spend,
            parsed.data.info.max_budget,
            parsed.data.info.budget_reset_at,
          ),
        ]
      : []),
  ];
  const now = new Date();
  const credit =
    known
      .filter(({ remaining }) => remaining !== null)
      .sort((a, b) => a.remaining! - b.remaining!)[0] ??
    // KIT gives everyone the same credit, even if the service names none.
    (atKit(provider) && kit.spent !== null
      ? limited(
          kit.spent,
          KIT_LIMITS.credit,
          new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1),
          ).toISOString(),
        )
      : (known[0] ?? null));
  return { local: provider.model, models, credit, usage: kit.usage };
}
