import { beforeEach, expect, it, vi } from 'vitest';
import { EMPTY_REPLY } from '../packages/domain/src/agent-stream';

// Each test starts without a remembered reply length.
let withoutEmptyReplies: (typeof import('../apps/web/src/assistant-api'))['withoutEmptyReplies'];
beforeEach(async () => {
  vi.resetModules();
  ({ withoutEmptyReplies } = await import('../apps/web/src/assistant-api'));
});
const signal = new AbortController().signal;
/** Answers with these errors in turn, then with a reply. */
function model(...errors: string[]) {
  const asked: number[] = [];
  const ask = async (room: number) => {
    const error = errors[asked.push(room) - 1];
    if (error) throw new Error(error);
    return 'Answer';
  };
  return { ask, asked };
}

it('gives the model more room until it answers, and remembers it', async () => {
  const { ask, asked } = model(EMPTY_REPLY.NO_ROOM, EMPTY_REPLY.NO_ROOM);
  expect(await withoutEmptyReplies(ask, 6_000, signal)).toBe('Answer');
  expect(asked).toEqual([6_000, 12_000, 16_000]);
  const next = model();
  await withoutEmptyReplies(next.ask, 6_000, signal);
  expect(next.asked).toEqual([16_000]);
});

it('repeats an empty reply as it was, three times at most', async () => {
  const { ask, asked } = model(...Array(5).fill(EMPTY_REPLY.EMPTY));
  await expect(withoutEmptyReplies(ask, 6_000, signal)).rejects.toThrow(
    EMPTY_REPLY.EMPTY,
  );
  expect(asked).toEqual([6_000, 6_000, 6_000]);
});

it('does not repeat other errors and keeps the first reason', async () => {
  const other = model('Too long');
  await expect(withoutEmptyReplies(other.ask, 6_000, signal)).rejects.toThrow(
    'Too long',
  );
  expect(other.asked).toHaveLength(1);
  const full = model(EMPTY_REPLY.NO_ROOM, 'Too long');
  await expect(withoutEmptyReplies(full.ask, 6_000, signal)).rejects.toThrow(
    EMPTY_REPLY.NO_ROOM,
  );
  const largest = model(EMPTY_REPLY.NO_ROOM);
  await expect(
    withoutEmptyReplies(largest.ask, 16_000, signal),
  ).rejects.toThrow(EMPTY_REPLY.NO_ROOM);
  expect(largest.asked).toHaveLength(1);
});

it('goes back to the set length when the remembered one does not fit', async () => {
  await withoutEmptyReplies(model(EMPTY_REPLY.NO_ROOM).ask, 6_000, signal);
  const { ask, asked } = model('The message is too long');
  expect(await withoutEmptyReplies(ask, 6_000, signal)).toBe('Answer');
  expect(asked).toEqual([12_000, 6_000]);
});
