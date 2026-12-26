import { expect, it } from 'vitest';
import { ANSWER_LIMIT } from '../packages/domain/src/agent';
import { readAgentReply } from '../packages/domain/src/agent-reply';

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
    search: 'jobs',
  });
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
