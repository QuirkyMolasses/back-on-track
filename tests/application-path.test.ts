import { expect, it, vi } from 'vitest';
import { findForm, type Look } from '../apps/web/src/application-path';
import { readAgentReply } from '../packages/domain/src/agent-reply';
import {
  APPLICATIONS,
  pathContextSchema,
  type PathContext,
  type PathMove,
} from '../packages/domain/src/applications';

const look = (path: string, ...labels: string[]): Look => ({
  ...{ tabId: 7, nonce: path },
  page: {
    url: `https://acme.example.org${path}`,
    title: 'Acme',
    text: `Text of ${path}`,
    controls: labels.map((label, id) => ({
      ...{ id, label, frameId: 0 },
      kind: label.startsWith('field')
        ? ('field' as const)
        : ('button' as const),
    })),
  },
});
const run = (moves: (PathMove | undefined)[], pages: Look[]) => {
  const asked: PathContext[] = [];
  const press = vi.fn(async () => pages.shift()!);
  return {
    asked,
    press,
    result: findForm({
      open: async () => pages.shift()!,
      press,
      decide: async (path) => {
        asked.push(structuredClone(pathContextSchema.parse(path)));
        return { move: moves.shift(), answer: `step ${asked.length}` };
      },
    }),
  };
};

it('follows the assistant over several pages to the form', async () => {
  const pages = [
    look('/job', 'cookies', 'join'),
    look('/job', 'join'),
    look('/form', 'field name'),
  ];
  const { asked, press, result } = run(
    [
      { do: 'press', id: 0 },
      { do: 'press', id: 0 },
      { do: 'form', id: 0 },
    ],
    pages,
  );
  expect(await result).toMatchObject({
    look: { nonce: '/form' },
    field: { label: 'field name' },
    posting: 'Text of /job\n\nText of /form',
  });
  expect(press).toHaveBeenCalledTimes(2);
  expect(asked[2]!.taken).toMatchObject([
    { pressed: 'cookies', result: 'The page changed.' },
    { pressed: 'join', result: 'It led to another page.' },
  ]);
});

it('hands over when the user is needed, or a press fails', async () => {
  const user = run([{ do: 'user' }], [look('/login', 'field mail')]);
  expect(await user.result).toMatchObject({ field: null, remark: 'step 1' });
  const failing = findForm({
    open: async () => look('/job', 'join'),
    press: () => Promise.reject(new Error('Gone.')),
    decide: async () => ({ move: { do: 'press', id: 0 }, answer: '' }),
  });
  expect(await failing).toMatchObject({ field: null, remark: 'Gone.' });
});

it('never presses what is not there and ends after its steps', async () => {
  const wrong = run(
    [
      undefined,
      { do: 'press', id: 9 },
      { do: 'press', id: 0 },
      { do: 'form', id: 1 },
    ],
    [look('/job', 'field mail', 'join')],
  );
  // None of these fits the page; after them it gets no move at all.
  expect(await wrong.result).toMatchObject({ field: null });
  expect(wrong.press).not.toHaveBeenCalled();
  expect(wrong.asked).toHaveLength(APPLICATIONS.steps + 1);
  expect(wrong.asked.at(-1)!.stepsLeft).toBe(0);
});

it('takes a move only while there is a way to find', () => {
  const empty = { documents: '' };
  const read = (more: object, move: unknown) =>
    readAgentReply(JSON.stringify({ move }), {
      context: { global: empty, project: empty, ...more },
    } as never);
  expect(read({ path: {} }, { do: 'press', id: 3 })).toEqual({
    answer: '…',
    move: { do: 'press', id: 3 },
  });
  expect(read({}, { do: 'press', id: 3 })).toBeNull();
  expect(read({ path: {} }, { do: 'send', id: 3 })?.move).toBeUndefined();
});
