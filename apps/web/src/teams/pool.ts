// Runs a team's subtasks at the same time. One worker that fails, hangs or
// ignores its abort never holds up or takes down the others.

export type PoolResult<R> =
  { ok: true; value: R } | { ok: false; error: unknown };

export async function runPool<S, R>(options: {
  tasks: S[];
  /** Workers running at once. */
  workers: number;
  /** A worker that takes longer is given up. */
  timeout: number;
  signal: AbortSignal;
  run: (task: S, signal: AbortSignal, index: number) => Promise<R>;
}): Promise<PoolResult<R>[]> {
  const { tasks, timeout, signal, run } = options;
  const results: PoolResult<R>[] = [];
  let next = 0;
  const work = async () => {
    while (next < tasks.length) {
      signal.throwIfAborted();
      const index = next++;
      results[index] = await limited(timeout, signal, (own) =>
        run(tasks[index]!, own, index),
      ).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => {
          signal.throwIfAborted();
          return { ok: false as const, error };
        },
      );
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(tasks.length, Math.max(1, options.workers)) },
      work,
    ),
  );
  return results;
}

/** Ends with the time limit or the abort even if `run` never does. */
export function limited<R>(
  ms: number,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<R>,
): Promise<R> {
  signal.throwIfAborted();
  const controller = new AbortController();
  return new Promise<R>((resolve, reject) => {
    const clean = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
    const end = (reason: unknown) => {
      clean();
      controller.abort(reason);
      reject(reason);
    };
    const stop = () => end(signal.reason);
    const timer = setTimeout(
      () => end(new DOMException('The agent took too long.', 'TimeoutError')),
      ms,
    );
    signal.addEventListener('abort', stop, { once: true });
    // Started inside a promise, so a throw before the first await is caught.
    void Promise.resolve()
      .then(() => run(controller.signal))
      .then(resolve, reject)
      .finally(clean);
  });
}

/** Waits, unless the work is stopped. */
export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** What a team shows while its workers run. */
export type WorkerState = 'waiting' | 'working' | 'done' | 'failed';
export type TeamProgress = { title: string; state: WorkerState }[];

/** Refuses anything a team is not meant to be given, also at run time. */
export function onlyOptions(options: object, allowed: string[]) {
  const extra = Object.keys(options).filter((key) => !allowed.includes(key));
  if (extra.length)
    throw new Error(`A team must not be given: ${extra.join(', ')}.`);
}
