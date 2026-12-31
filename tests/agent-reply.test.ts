import { expect, it } from 'vitest';
import { ANSWER_LIMIT } from '../packages/domain/src/agent';
import { readAgentReply, wholeReply } from '../packages/domain/src/agent-reply';
import { answerPreview } from '../packages/domain/src/agent-stream';

const empty = { documents: '', memory: [] };
const read = (value: unknown, more: object = {}) =>
  readAgentReply(JSON.stringify(value), {
    context: { global: empty, project: empty, ...more },
  } as never);
const all = { canOpen: true, canSearch: true };

it('uses a reply that only asks for the next step', () => {
  expect(read({ open: ['find:landlord'] }, all)).toMatchObject({
    answer: '…',
    open: ['find:landlord'],
  });
  expect(read({ answer: '', search: 'jobs' }, all)).toMatchObject({
    search: ['jobs'],
  });
  // Several at once; what is no search is left out.
  expect(
    read(
      {
        answer: '',
        search: ['jobs', 5, '', ...'abcdefg'].map((x) =>
          typeof x === 'string' && x.length === 1 ? x + x : x,
        ),
      },
      all,
    ),
  ).toMatchObject({ search: ['jobs', 'aa', 'bb', 'cc', 'dd'] });
  expect(read({ answer: null, read: ['https://a.example.org/'] }, all)).toEqual(
    expect.objectContaining({ read: ['https://a.example.org/'] }),
  );
});

it('keeps a long report, and answers in an unusual form', () => {
  const report = 'x'.repeat(60_000);
  expect(read({ answer: report })!.answer).toBe(report);
  expect(read({ answer: 'x'.repeat(ANSWER_LIMIT + 5) })!.answer).toHaveLength(
    ANSWER_LIMIT,
  );
  expect(read({ answer: ['One.', 'Two.'] })!.answer).toBe('One.\n\nTwo.');
  expect(read([{ answer: 'In a list.' }])!.answer).toBe('In a list.');
  expect(read('Only text.')!.answer).toBe('Only text.');
});

it('has the app ask again when there is nothing to use', () => {
  for (const nothing of [{}, { answer: ' ' }, { answer: {} }, [], 5, null])
    expect(read(nothing, all)).toBeNull();
  // A step that is not possible now is no answer either.
  expect(read({ search: 'jobs' })).toBeNull();
});

it('finds the form behind or before other words', () => {
  const form = {
    approach: 'I will open the "earlier" chat {first}.',
    open: ['chat:13887c3d', 'note:aaf5381e'],
    answer: 'Looking it up.',
  };
  const json = JSON.stringify(form, null, 2);
  const body = {
    context: { global: empty, project: empty, ...all },
    steps: true,
  } as never;
  const words = "I'll pull up the earlier chat.";
  for (const raw of [
    `${words}\n\n${json}`,
    `${words}\n\n\x60\x60\x60json\n${json}\n\x60\x60\x60`,
    `${json}\n\n${words}`,
    `${words}\n${json}\nOne moment.`,
  ]) {
    expect(readAgentReply(raw, body), raw).toMatchObject(form);
    expect(wholeReply(raw)).toBe(true);
    expect(answerPreview(raw)).toBe('Looking it up.');
  }
  // Broken off in the middle: never shown as raw text, and not complete.
  const cut = `${words}\n\n${json.slice(0, 60)}`;
  expect(wholeReply(cut)).toBe(false);
  expect(answerPreview(cut)).toBe('');
  // Text about JSON stays text.
  const text = 'Use this:\n{"name": "x"}\nas the body.';
  expect(readAgentReply(text, body)!.answer).toBe(text);
});

it('lets the agent end work only where only the user would end it', () => {
  const raw = JSON.stringify({ answer: 'All of it', stop: 'Enough' });
  const context = { global: { documents: '' }, project: { documents: '' } };
  const read = (more: object) =>
    readAgentReply(raw, { context: { ...context, ...more } } as never);
  expect(read({ untilStopped: true })).toMatchObject({ stop: 'Enough' });
  expect(read({})).toEqual({ answer: 'All of it' });
});

it('takes waiting for subagents as a step only while there are some', () => {
  const crew = [{ id: 'subagent:1', title: 'A', state: 'working' }];
  expect(read({ checkAfter: 500 }, { ...all, crew })).toMatchObject({
    ...{ answer: '…', checkAfter: 120 },
  });
  expect(read({ checkAfter: 5 }, { ...all, canDelegate: true })).toBeNull();
  expect(read({ stopSubagents: ['all'] }, { ...all, crew })).toMatchObject({
    stopSubagents: ['all'],
  });
  expect(read({ stopSubagents: ['all'] }, all)).toBeNull();
});
