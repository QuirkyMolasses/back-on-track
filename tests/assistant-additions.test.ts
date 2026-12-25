import { expect, it, vi } from 'vitest';
import {
  addToTurn,
  conversation,
  runTurn,
  stopTurn,
  type RunProgress,
} from '../apps/web/src/assistant-runs';

/** Starts a question whose work ends when `finish` is called. */
function begin(key: string) {
  let progress!: RunProgress;
  let finish!: (error?: Error) => void;
  const record = vi.fn(async () => {});
  const done = runTurn(key, {
    ...{ question: 'First', recording: null, scopeName: 'Personal', record },
    work: (_, given) =>
      new Promise((resolve, reject) => {
        progress = given;
        finish = (error) =>
          error
            ? reject(error)
            : resolve({
                ...{ question: 'First', answer: 'Done' },
                ...{ sources: [], proposals: [] },
              });
      }),
  });
  return { progress, finish, record, done };
}

it('adds to a running question and keeps it as one text', async () => {
  const { progress, finish, done } = begin('a|personal');
  expect(addToTurn('a|personal', 'Too early')).toBe('closed');
  progress.additions.open();
  expect(addToTurn('a|personal', ' Second ')).toBe('added');
  // Nothing may end the answer before it was read.
  expect(progress.additions.close()).toBe(false);
  expect(progress.additions.take()).toEqual(['Second']);
  expect(addToTurn('a|personal', 'x'.repeat(20_000))).toBe('full');
  expect(progress.additions.close()).toBe(true);
  expect(addToTurn('a|personal', 'Too late')).toBe('closed');
  finish();
  await done;
  expect(conversation('a|personal')).toMatchObject({
    turns: [{ question: 'First\n\nSecond', reply: { text: 'Done' } }],
    ...{ added: [], addedRead: 0, canAdd: false, phase: 'idle' },
  });
});

it('hands additions back when the answer fails or is stopped', async () => {
  const failing = begin('b|personal');
  failing.progress.additions.open();
  addToTurn('b|personal', 'Second');
  failing.finish(new Error('offline'));
  await failing.done;
  expect(conversation('b|personal')).toMatchObject({
    failed: { question: 'First\n\nSecond' },
    added: [],
  });
  const stopped = begin('c|personal');
  stopped.progress.additions.open();
  addToTurn('c|personal', 'Second');
  expect(stopTurn('c|personal')).toBe('First\n\nSecond');
  expect(conversation('c|personal')).toMatchObject({ added: [], turns: [] });
  stopped.finish();
  await stopped.done;
  expect(conversation('c|personal').turns).toEqual([]);
});
