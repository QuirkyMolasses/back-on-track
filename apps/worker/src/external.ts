// Which models of other companies the external agent may use. Never the key.
import { z } from 'zod';
import {
  type ExternalModel,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { KIT_EXTERNAL_MODELS } from '../../../packages/domain/src/kit-models';
import { assistantAgentProvider } from './assistant';
import { type Env } from './env';

type Connection = ReturnType<typeof assistantAgentProvider>;

const listSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
/** They change rarely; asked at most every ten minutes. */
let known: { url: string; at: number; ids: Set<string> } | null = null;

/** The models of other companies the service offers now, cheapest first. */
export async function externalModels(
  provider: Connection,
  env: Env,
): Promise<ExternalModel[]> {
  if (known?.url !== provider.url || Date.now() - known.at > 600_000) {
    const reply = await fetch(`${provider.url}/models`, {
      headers: { Authorization: `Bearer ${provider.key}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const list = listSchema.safeParse(await reply?.json().catch(() => null));
    // KIT's list fails now and then while the models work. The last one known,
    // or all of KIT's, is then closer to the truth than none.
    if (!reply?.ok || !list.success)
      return offered(known?.url === provider.url ? known.ids : null, env);
    known = {
      ...{ url: provider.url, at: Date.now() },
      ids: new Set(list.data.data.map(({ id }) => id)),
    };
  }
  return offered(known.ids, env);
}

function offered(ids: Set<string> | null, env: Env) {
  const chosen = (env.ASSISTANT_EXTERNAL_MODELS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  return KIT_EXTERNAL_MODELS.filter(
    ({ id }) =>
      (!ids || ids.has(id)) && (!chosen.length || chosen.includes(id)),
  );
}

export async function externalStatus(env: Env): Promise<ExternalStatus> {
  const provider = assistantAgentProvider(env);
  // The credit is counted by the app: see model-usage.ts.
  return {
    local: provider.model,
    models: await externalModels(provider, env),
    credit: null,
  };
}
