import { afterEach, expect, it, vi } from 'vitest';
import { sendTeamStep } from '../apps/web/src/teams/external-client';

vi.mock('../apps/web/src/api-transport', async (original) => ({
  ...(await original<typeof import('../apps/web/src/api-transport')>()),
  accountAccessToken: async () => 'token',
}));
afterEach(() => vi.unstubAllGlobals());

const request = {
  role: 'leader',
  system: 'a',
  prompt: 'b',
  store: false,
} as const;
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const piece = (content: string) => event({ choices: [{ delta: { content } }] });
/** Runs a step whose connection sends `parts` and then ends or breaks. */
const run = (parts: string[], breaks = false) => {
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            const part = parts.shift();
            if (part !== undefined)
              controller.enqueue(new TextEncoder().encode(part));
            else if (breaks) controller.error(new TypeError('network'));
            else controller.close();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
  );
  return sendTeamStep(
    'account',
    request,
    new AbortController().signal,
    () => {},
  );
};

it('reads text and usage, also when a line arrives in two halves', async () => {
  const text = piece('Hello');
  const reply = await run([
    event({ choices: [{ delta: { reasoning_content: 'hidden' } }] }),
    text.slice(0, 20),
    text.slice(20),
    event({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
    event({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }),
    'data: [DONE]\n\n',
  ]);
  expect(reply).toEqual({
    text: 'Hello',
    usage: { input: 5, output: 2, cost: null },
    cut: false,
  });
});

it('keeps what arrived before the connection ended or broke', async () => {
  expect(await run([piece('Half')])).toMatchObject({ text: 'Half', cut: true });
  expect(await run([piece('Half')], true)).toMatchObject({
    text: 'Half',
    cut: true,
  });
});

it('reports a reply without any text as interrupted, a budget as no credit', async () => {
  await expect(run([], true)).rejects.toMatchObject({ status: 502 });
  await expect(
    run([event({ error: { message: 'Budget has been exceeded!' } })]),
  ).rejects.toMatchObject({ status: 402 });
});
