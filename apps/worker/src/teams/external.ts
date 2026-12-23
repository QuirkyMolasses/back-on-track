// The external team's server side. Workers get the local client only; the
// leader also gets the external one, unless external models are switched off.
import {
  EXTERNAL,
  type ExternalStatus,
  type TeamStep,
} from '../../../../packages/domain/src/external-agent';
import {
  assistantAgentProvider,
  requestProvider,
  type Upstream,
} from '../assistant';
import { ApiError, type Env } from '../env';
import { externalAllowed, externalModels, externalStatus } from '../external';
import { LocalModelClient, type ModelBody } from './local';

/** After this the leader goes on locally instead of waiting. */
const FIRST_RESPONSE = 120_000;

/** The paid models' client. Only `leaderAccess` creates it. */
class ExternalModelClient {
  readonly kind = 'external';
  readonly #env: Env;
  constructor(env: Env) {
    this.#env = env;
  }
  async open(
    body: ModelBody,
    model: string,
    signal: AbortSignal,
  ): Promise<{ upstream: Upstream; model: string }> {
    const provider = assistantAgentProvider(this.#env);
    const models = await externalModels(provider, this.#env);
    if (!models.some(({ id }) => id === model))
      throw new ApiError(400, 'This external model is not available.');
    const upstream = await requestProvider(
      provider,
      'chat/completions',
      { ...body, model },
      signal,
      FIRST_RESPONSE,
      // No repeat here: the leader's fallback is the local model.
      2,
    );
    return { upstream, model };
  }
}

export type LeaderAccess = {
  local: LocalModelClient;
  external: ExternalModelClient | null;
};
export type WorkerAccess = { local: LocalModelClient };
export const leaderAccess = (env: Env): LeaderAccess => ({
  local: new LocalModelClient(env),
  external: externalAllowed(env) ? new ExternalModelClient(env) : null,
});
export const workerAccess = (env: Env): WorkerAccess => ({
  local: new LocalModelClient(env),
});

/** One step of a leader or worker: the model's own stream, passed on. */
export async function runTeamStep(
  env: Env,
  step: TeamStep,
  signal: AbortSignal,
) {
  const body: ModelBody = {
    store: step.store,
    max_tokens: EXTERNAL.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'system', content: step.system },
      { role: 'user', content: step.prompt },
    ],
  };
  const { upstream, model } = await (() => {
    if (step.role === 'worker')
      return workerAccess(env).local.open(body, signal);
    const { local, external } = leaderAccess(env);
    if (step.model === undefined) return local.open(body, signal);
    if (!external) throw new ApiError(403, 'External models are switched off.');
    return external.open(body, step.model, signal);
  })();
  // From here on the bytes flow through without any code of ours running.
  upstream.done();
  return new Response(upstream.reply.body, {
    headers: {
      'Content-Type':
        upstream.reply.headers.get('content-type') ?? 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Agent-Model': model,
    },
  });
}

/** Models and credit; the leader works without external ones if it fails. */
export async function teamStatus(env: Env): Promise<ExternalStatus> {
  if (externalAllowed(env)) return externalStatus(env);
  return { local: assistantAgentProvider(env).model, models: [], credit: null };
}
