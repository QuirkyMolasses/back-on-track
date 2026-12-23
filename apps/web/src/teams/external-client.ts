// The external team's model clients. Workers get the local one, which cannot
// name a model at all; only a leader can be given the external one.
import {
  EXTERNAL,
  externalStatusSchema,
  readStreamLine,
  type ExternalModel,
  type ExternalStatus,
  type TeamStep,
} from '../../../../packages/domain/src/external-agent';
import { ASSISTANT_CLIENT_TIMEOUT } from '../../../../packages/domain/src/assistant';
import { accountAccessToken } from '../api-transport';
import { errorText } from '../ui';
import { limited, pause } from './pool';

const PATH = '/api/teams/external';
/** A connection without a sign of life for this long is given up. */
const SILENCE = 120_000;

/** A refused step; `status` 402 means no credit. */
export class ExternalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function refusal(response: Response) {
  const reply: unknown = await response.json().catch(() => null);
  return new ExternalError(
    reply && typeof reply === 'object' && 'error' in reply
      ? String(reply.error)
      : 'The assistant backend is unavailable.',
    response.status,
  );
}

/** The models and the remaining credit. */
export async function teamStatus(
  account: string,
  signal: AbortSignal,
): Promise<ExternalStatus> {
  const token = await accountAccessToken(account);
  const response = await fetch(PATH, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) throw await refusal(response);
  return externalStatusSchema.parse(await response.json());
}

export type StepReply = {
  text: string;
  usage: { input: number; output: number; cost: number | null } | null;
  /** It hit the length limit or the connection broke off. */
  cut: boolean;
};
export type SendStep = (
  step: TeamStep,
  signal: AbortSignal,
  onText: (text: string) => void,
) => Promise<StepReply>;

/** Sends one step; `onText` gets the reply so far. */
export async function sendTeamStep(
  account: string,
  step: TeamStep,
  signal: AbortSignal,
  onText: (text: string) => void,
): Promise<StepReply> {
  const token = await accountAccessToken(account);
  const response = await fetch(PATH, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(step),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(ASSISTANT_CLIENT_TIMEOUT),
    ]),
  });
  if (!response.ok) throw await refusal(response);
  if (!response.body)
    throw new ExternalError('The assistant backend is unavailable.', 502);
  let text = '';
  let finish: string | null = null;
  let usage: StepReply['usage'] = null;
  let problem = '';
  try {
    for await (const line of streamLines(response.body)) {
      const piece = readStreamLine(line);
      if (!piece) continue;
      if (piece.error) {
        problem = piece.error;
        break;
      }
      finish = piece.finish ?? finish;
      if (piece.usage)
        usage = {
          input: piece.usage.prompt_tokens ?? 0,
          output: piece.usage.completion_tokens ?? 0,
          cost: piece.usage.cost ?? null,
        };
      if (piece.text) {
        text += piece.text;
        onText(text);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    problem = errorText(error);
  }
  // A connection that broke off keeps what arrived; the agent goes on there.
  if (!text && (problem || !finish)) {
    const budget = /budget/i.test(problem);
    throw new ExternalError(
      budget
        ? 'The credit for external models is used up or not set up.'
        : 'The assistant reply was interrupted.',
      budget ? 402 : 502,
    );
  }
  return { text, usage, cut: finish !== 'stop' };
}

async function* streamLines(body: ReadableStream<Uint8Array>) {
  const reader = body
    .pipeThrough(new TextDecoderStream() as never)
    .getReader() as ReadableStreamDefaultReader<string>;
  let pending = '';
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('The assistant stopped answering.')),
            SILENCE,
          );
        }),
      ]).finally(() => clearTimeout(timer));
      pending += value ?? '';
      const lines = pending.split('\n');
      pending = done ? '' : lines.pop()!;
      for (const line of lines) if (line.trim()) yield line;
      if (done) return;
    }
  } finally {
    // Ends the connection when the reply is not read to its end.
    void reader.cancel().catch(() => {});
  }
}

const temporary = (error: unknown) =>
  !(error instanceof ExternalError) ||
  error.status === 429 ||
  error.status >= 500;

/** The free local model, for leaders and workers. */
export class LocalModel {
  readonly kind = 'local';
  readonly #send: SendStep;
  readonly #wait: number;
  /** A busy service is left alone by all workers for a moment. */
  #busyUntil = 0;
  constructor(send: SendStep, wait = 2_000) {
    this.#send = send;
    this.#wait = wait;
  }
  async ask(
    role: 'leader' | 'worker',
    system: string,
    prompt: string,
    signal: AbortSignal,
    onText: (text: string) => void = () => {},
  ): Promise<StepReply> {
    for (let attempt = 1; ; attempt++) {
      const busy = this.#busyUntil - Date.now();
      if (busy > 0) await pause(busy, signal);
      try {
        return await this.#send(
          { role, system, prompt, store: false },
          signal,
          onText,
        );
      } catch (error) {
        signal.throwIfAborted();
        // A time limit already took minutes and three models; once more only.
        const most =
          error instanceof ExternalError && error.status === 504 ? 2 : 4;
        if (attempt >= most || !temporary(error)) throw error;
        // 2, 6 and 18 seconds; spread, so workers do not return together.
        const wait =
          this.#wait * 3 ** (attempt - 1) * (0.75 + Math.random() / 2);
        if (error instanceof ExternalError && error.status === 429)
          this.#busyUntil = Math.max(this.#busyUntil, Date.now() + wait);
        await pause(wait, signal);
      }
    }
  }
}

/** What a step costs at most: about three characters are one token. */
const highestCost = (price: ExternalModel, characters: number) =>
  ((characters / 3) * price.input + EXTERNAL.maxTokens * price.output) /
  1_000_000;

/**
 * The paid models of one task, with its budget. Every call is reserved at its
 * highest price before it starts, so the limits hold also for parallel calls.
 * After a refusal or repeated errors it closes, and the leader works locally.
 */
export class ExternalModels {
  readonly kind = 'external';
  readonly #send: SendStep;
  readonly #models: ExternalModel[];
  readonly #maxRequests: number;
  readonly #onCost: (cost: number) => void;
  readonly #timeout: number;
  #left: number;
  #requests = 0;
  #failures = 0;
  #open = true;
  constructor(options: {
    send: SendStep;
    models: ExternalModel[];
    /** Credit this task may use. */
    maxCost: number;
    maxRequests: number;
    onCost?: (cost: number) => void;
    /** Then the leader goes on locally. */
    timeout?: number;
  }) {
    this.#send = options.send;
    this.#models = options.models;
    this.#left = options.maxCost;
    this.#maxRequests = options.maxRequests;
    this.#onCost = options.onCost ?? (() => {});
    this.#timeout = options.timeout ?? 5 * 60_000;
  }
  get left() {
    return Math.max(0, this.#left);
  }
  get requests() {
    return this.#requests;
  }
  /** The models that may be used now; none once the budget is used up. */
  usable() {
    return this.#open && this.#left > 0 && this.#requests < this.#maxRequests
      ? this.#models
      : [];
  }
  affords(id: string, characters: number) {
    const price = this.usable().find((model) => model.id === id);
    return !!price && highestCost(price, characters) <= this.#left;
  }
  /**
   * The model for planning and judging: the most capable one the budget still
   * allows, which is taken to be the dearest.
   */
  best(characters: number) {
    return (
      this.usable()
        .filter((price) => highestCost(price, characters) <= this.#left)
        .sort((a, b) => b.output - a.output)[0]?.id ?? null
    );
  }
  async ask(
    id: string,
    system: string,
    prompt: string,
    signal: AbortSignal,
    onText: (text: string) => void = () => {},
  ): Promise<StepReply & { cost: number }> {
    const characters = system.length + prompt.length;
    const price = this.#models.find((model) => model.id === id);
    if (!price || !this.affords(id, characters))
      throw new ExternalError(
        'The budget of this task does not allow it.',
        402,
      );
    const reserved = highestCost(price, characters);
    this.#left -= reserved;
    this.#requests++;
    try {
      const reply = await limited(this.#timeout, signal, (stop) =>
        this.#send(
          { role: 'leader', system, prompt, model: id, store: false },
          stop,
          onText,
        ),
      );
      // The service names the cost only for some models.
      const cost =
        reply.usage?.cost ??
        ((reply.usage?.input ?? characters / 3) * price.input +
          (reply.usage?.output ?? reply.text.length / 3) * price.output) /
          1_000_000;
      this.#left += reserved - cost;
      this.#failures = 0;
      if (cost > 0) this.#onCost(cost);
      return { ...reply, cost };
    } catch (error) {
      // A refused call costs nothing; an interrupted one may, so what was
      // reserved for it stays used.
      if (error instanceof ExternalError && error.status !== 502)
        this.#left += reserved;
      if (!signal.aborted && (!temporary(error) || ++this.#failures >= 2))
        this.#open = false;
      throw error;
    }
  }
}
