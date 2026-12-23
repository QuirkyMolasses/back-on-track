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

/** Until then a model may stay silent; others can start beside it. */
const SILENT = 150_000;
/** A failed model is tried last: a minute, then longer each time. */
const RESTING = 60_000;
const LONGEST_REST = 10 * 60_000;
/** Different models one request may try; those that refuse at once cost nothing. */
const ATTEMPTS = 6;
/** Requests open at the same time for one answer. */
const BESIDE = 3;
/** A streaming model usually begins within a few seconds. */
const SECOND_AFTER = 15_000;
type Attempt = {
  controller: AbortController;
  result: Promise<ModelReply | { model: string; error: unknown }>;
};
function sleep(ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  return {
    done: new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
    clear: () => clearTimeout(timer),
  };
}

/** What failed or was found recently, per service; lost on a restart. */
const resting = new Map<string, { until: number; failures: number }>();
let found: { url: string; at: number; models: string[] } | null = null;
/** For tests. */
export function forgetLocalModels() {
  resting.clear();
  found = null;
}
function rest(model: string, silent: boolean) {
  // One that let us wait costs far more time than one that refuses at once.
  const failures = (resting.get(model)?.failures ?? 0) + (silent ? 3 : 1);
  resting.set(model, {
    until: Date.now() + Math.min(LONGEST_REST, RESTING * 2 ** (failures - 1)),
    failures,
  });
}
const rested = (model: string) =>
  (resting.get(model)?.until ?? 0) <= Date.now();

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

/** Other models the administrator says are local. */
export const declaredLocal = (env: Env) =>
  (env.ASSISTANT_LOCAL_MODELS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

export class LocalModelClient {
  readonly kind = 'local';
  readonly #provider: ReturnType<typeof assistantAgentProvider>;
  readonly #declared: string[];
  /** Models set by the administrator, the preferred one first. */
  readonly models: string[];

  constructor(env: Env) {
    this.#provider = assistantAgentProvider(env);
    this.#declared = declaredLocal(env);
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

  /**
   * Sends the request. When a model fails, another local one takes over; when
   * one stays silent, another starts beside it and the first to answer wins.
   */
  async open(
    body: ModelBody,
    signal: AbortSignal,
    preferred?: string,
  ): Promise<ModelReply> {
    if (preferred !== undefined && !isLocalModel(preferred, this.#declared))
      throw new ApiError(400, 'This model is not a local one.');
    const tried = new Set<string>();
    const running = new Map<string, Attempt>();
    let failure: unknown;
    const start = async () => {
      const model =
        tried.size < ATTEMPTS
          ? await this.#next(tried, preferred, tried.size > 0)
          : undefined;
      if (!model) return false;
      this.#check(model);
      tried.add(model);
      const controller = new AbortController();
      running.set(model, {
        controller,
        result: requestProvider(
          this.#provider,
          'chat/completions',
          { ...body, model },
          AbortSignal.any([signal, controller.signal]),
          SILENT,
          // Another model is a better second try than the same one again.
          2,
        ).then(
          (upstream) => ({ model, upstream }),
          (error: unknown) => ({ model, error }),
        ),
      });
      return true;
    };
    try {
      let more = await start();
      /** How many should be trying now; one more after each silence. */
      let wanted = 1;
      while (running.size) {
        // Without streaming, silence only means that it is still writing.
        const second =
          more && body.stream && wanted < BESIDE ? sleep(SECOND_AFTER) : null;
        const event = await Promise.race([
          ...[...running.values()].map(({ result }) => result),
          ...(second ? [second.done] : []),
        ]).finally(() => second?.clear());
        signal.throwIfAborted();
        if (!event) {
          wanted++;
          more = await start();
          continue;
        }
        running.delete(event.model);
        if ('upstream' in event) {
          resting.delete(event.model);
          // Slower than one that started later: tried after it next time.
          for (const model of running.keys()) rest(model, false);
          return event;
        }
        const { error } = event;
        // Too long for one is too long to help by waiting; say so.
        if (error instanceof ApiError && error.status === 413) throw error;
        // The first problem names the model the user expects.
        failure ??= error;
        rest(event.model, error instanceof ApiError && error.status === 504);
        // One that refuses is replaced at once.
        while (more && running.size < wanted) more = await start();
      }
      throw (
        failure ?? new ApiError(503, 'No local model is available right now.')
      );
    } finally {
      for (const { controller } of running.values()) controller.abort();
    }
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
    return (
      order.find(rested) ??
      (more
        ? order[0]
        : // All set models failed a moment ago: look for others first.
          ((await this.#others()).find(
            (model) => !tried.has(model) && rested(model),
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
