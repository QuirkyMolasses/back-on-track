// The local models' client. It cannot be created with, or be made to call,
// a model that is not local; see model-access.ts. The internal team's server
// side uses only this file.
import { z } from 'zod';
import { isLocalModel } from '../../../../packages/domain/src/model-access';
import {
  assistantAgentProvider,
  requestProvider,
  type Upstream,
} from '../assistant';
import { ApiError, type Env } from '../env';

export type ModelReply = { upstream: Upstream; model: string };
/** Everything of a request except the model, which the client chooses. */
export type ModelBody = Record<string, unknown> & { model?: never };

/** With other models to try, a silent one is not waited for so long. */
const NEXT_MODEL_AFTER = 90_000;
const LAST_MODEL_AFTER = 300_000;
/** A model that failed is tried last for this long. */
const RESTING = 60_000;
const ATTEMPTS = 3;

/** What failed or was found recently, per service; lost on a restart. */
const resting = new Map<string, number>();
let found: { url: string; at: number; models: string[] } | null = null;
/** For tests. */
export function forgetLocalModels() {
  resting.clear();
  found = null;
}

const modelInfoSchema = z.object({
  data: z.array(
    z.object({
      model_name: z.string(),
      model_info: z
        .object({
          mode: z.string().nullish(),
          output_cost_per_token: z.number().nullish(),
        })
        .nullish(),
    }),
  ),
});

export class LocalModelClient {
  readonly kind = 'local';
  readonly #provider: ReturnType<typeof assistantAgentProvider>;
  readonly #declared: string[];
  /** Models set by the administrator, the preferred one first. */
  readonly models: string[];

  constructor(env: Env) {
    this.#provider = assistantAgentProvider(env);
    this.#declared = (env.ASSISTANT_LOCAL_MODELS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    this.models = [...new Set([this.#provider.model, ...this.#declared])];
    for (const model of this.models) this.#check(model);
  }
  #check(model: string) {
    if (!isLocalModel(model, this.#declared))
      throw new ApiError(
        503,
        'The configured model is not a local one. Name local models in ASSISTANT_LOCAL_MODELS.',
      );
  }

  /** Sends the request; when a model fails, another local one takes over. */
  async open(
    body: ModelBody,
    signal: AbortSignal,
    preferred?: string,
  ): Promise<ModelReply> {
    if (preferred !== undefined && !isLocalModel(preferred, this.#declared))
      throw new ApiError(400, 'This model is not a local one.');
    const tried = new Set<string>();
    let failure: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const model = await this.#next(tried, preferred, attempt > 1);
      if (!model) break;
      tried.add(model);
      this.#check(model);
      try {
        const upstream = await requestProvider(
          this.#provider,
          'chat/completions',
          { ...body, model },
          signal,
          attempt < ATTEMPTS ? NEXT_MODEL_AFTER : LAST_MODEL_AFTER,
          // Another model is a better second try than the same one again.
          2,
        );
        resting.delete(model);
        return { upstream, model };
      } catch (error) {
        signal.throwIfAborted();
        // Too long for one is too long to help by waiting; say so.
        if (error instanceof ApiError && error.status === 413) throw error;
        // The first problem names the model the user expects.
        failure ??= error;
        resting.set(model, Date.now() + RESTING);
      }
    }
    throw (
      failure ?? new ApiError(503, 'No local model is available right now.')
    );
  }

  async #next(
    tried: Set<string>,
    preferred: string | undefined,
    more: boolean,
  ) {
    const order = [
      ...new Set([
        ...(preferred ? [preferred] : []),
        ...this.models,
        ...(more ? await this.#others() : []),
      ]),
    ].filter((model) => !tried.has(model));
    const now = Date.now();
    return (
      order.find((model) => (resting.get(model) ?? 0) < now) ??
      (more
        ? order[0]
        : // All set models failed a moment ago: look for others first.
          ((await this.#others()).find(
            (model) => !tried.has(model) && (resting.get(model) ?? 0) < now,
          ) ?? order[0]))
    );
  }

  /** The service's other free local chat models; asked at most every 10 min. */
  async #others(): Promise<string[]> {
    const { url, key } = this.#provider;
    if (found?.url === url && Date.now() - found.at < 600_000)
      return found.models;
    const reply = await fetch(`${url}/model/info`, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const parsed = modelInfoSchema.safeParse(
      reply?.ok ? await reply.json().catch(() => null) : null,
    );
    if (!parsed.success) return [];
    const models = [
      ...new Set(
        parsed.data.data
          .filter(
            ({ model_name, model_info: info }) =>
              isLocalModel(model_name, this.#declared) &&
              !(info?.output_cost_per_token ?? 0) &&
              (!info?.mode || info.mode === 'chat') &&
              // Routes to a model of its own choice, possibly not a local one.
              !/router|whisper|tts|embed|rerank/i.test(model_name),
          )
          .map(({ model_name }) => model_name),
      ),
    ].sort((a, b) => rank(a) - rank(b));
    found = { url, at: Date.now(), models };
    return models;
  }
}
/** The service's own aliases first, the more capable ones before the rest. */
const rank = (id: string) =>
  /complex-local$/.test(id)
    ? 0
    : /medium-local$/.test(id)
      ? 1
      : id.startsWith('kit.')
        ? 2
        : 3;

/** Everything the internal team's server side gets: no external client. */
export type InternalAccess = { local: LocalModelClient };
export const internalAccess = (env: Env): InternalAccess => ({
  local: new LocalModelClient(env),
});
