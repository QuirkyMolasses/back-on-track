import { expect, it, vi } from 'vitest';
import {
  readModelStream,
  withoutEmptyReplies,
} from '../apps/web/src/assistant-api';
import { EMPTY_REPLY } from '../packages/domain/src/agent-stream';
import { stepLog } from '../packages/domain/src/agent-steps';

const context = {
  global: { documents: '' },
  project: { documents: '' },
};
const text = (content: string) => ({ choices: [{ delta: { content } }] });
const end = (finish_reason: string) => ({
  choices: [{ delta: {}, finish_reason }],
});
function body(lines: unknown[], breaks = false) {
  const bytes = new TextEncoder().encode(
    lines
      .map((line) =>
        line === 'done'
          ? 'data: [DONE]\n\n'
          : `data: ${JSON.stringify(line)}\n\n`,
      )
      .join(''),
  );
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      // Pieces end anywhere, also inside a letter.
      if (at < bytes.length) controller.enqueue(bytes.slice(at, (at += 7)));
      else if (breaks) controller.error(new TypeError('network'));
      else controller.close();
    },
  });
}
const signal = new AbortController().signal;
const read = (lines: unknown[], breaks = false, extra = {}) =>
  readModelStream(
    body(lines, breaks),
    { context: { ...context, ...extra } },
    signal,
  );

it('decodes the stream of the model and keeps only what was allowed', async () => {
  const shown: string[] = [];
  const steps = stepLog();
  const lines = [
    { choices: [{ delta: { reasoning_content: 'private' } }] },
    text('{"approach": "I compare.", "answer": "Größe '),
    text(
      'zählt.", "search": "size", "open": ["x"], "notes": [{"title": "Title", "text": "Text"}]}',
    ),
    end('stop'),
    'done',
  ];
  const result = await readModelStream(
    body(lines),
    { context: { ...context, canSearch: true }, steps: true },
    signal,
    (value) => shown.push(value),
    steps,
  );
  // It may search here, but nothing can be opened.
  expect(result).toEqual({
    ...{ answer: 'Größe zählt.', approach: 'I compare.', search: ['size'] },
  });
  expect(shown.at(-1)).toBe('Größe zählt.');
  expect(steps.list()).toEqual([{ kind: 'thought', text: 'I compare.' }]);
});

it('tells a reply that broke off from an empty and from a full one', async () => {
  const half = text('{"answer": "Half an ans');
  await expect(read([half])).rejects.toThrow(EMPTY_REPLY.INTERRUPTED);
  await expect(read([half], true)).rejects.toThrow(EMPTY_REPLY.INTERRUPTED);
  await expect(read([])).rejects.toThrow(EMPTY_REPLY.INTERRUPTED);
  await expect(read([end('stop')])).rejects.toThrow(EMPTY_REPLY.EMPTY);
  await expect(read([end('length')])).rejects.toThrow(EMPTY_REPLY.NO_ROOM);
  await expect(
    read([{ error: { message: 'Budget has been exceeded' } }]),
  ).rejects.toThrow('credit');
  // The length limit is no broken connection: what there is, is shown.
  expect(await read([half, end('length')])).toMatchObject({
    answer: 'Half an ans',
  });
  // Complete, and only the end mark got lost.
  expect(await read([text('{"answer": "All"}')], true)).toMatchObject({
    answer: 'All',
  });
});

it('asks once more by itself when a reply broke off', async () => {
  const again = vi.fn();
  const broken = new Error(EMPTY_REPLY.INTERRUPTED);
  const ask = vi.fn().mockRejectedValueOnce(broken).mockResolvedValue('ok');
  expect(await withoutEmptyReplies(ask, 2_000, signal, again)).toBe('ok');
  expect(again).toHaveBeenCalledTimes(1);
  const always = vi.fn().mockRejectedValue(broken);
  await expect(withoutEmptyReplies(always, 2_000, signal)).rejects.toThrow(
    broken,
  );
  expect(always).toHaveBeenCalledTimes(2);
});
