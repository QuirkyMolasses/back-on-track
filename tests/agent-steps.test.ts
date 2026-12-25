import { expect, it } from 'vitest';
import {
  AGENT_STEPS,
  agentStepsSchema,
  stepLog,
} from '../packages/domain/src/agent-steps';
import { answerPreview } from '../packages/domain/src/agent-stream';

it('lets a thought grow in place and starts a new one per request', () => {
  const seen: number[] = [];
  const log = stepLog((steps) => seen.push(steps.length));
  log.add('memory', '3');
  log.next();
  log.thought('I look');
  log.thought('I look it up.');
  log.add('search', 'city  library');
  log.next();
  log.thought('Found it.');
  log.next();
  log.thought('And more.');
  expect(log.list()).toEqual([
    { kind: 'memory', text: '3' },
    { kind: 'thought', text: 'I look it up.' },
    { kind: 'search', text: 'city library' },
    { kind: 'thought', text: 'Found it.' },
    { kind: 'thought', text: 'And more.' },
  ]);
  expect(seen).toEqual([1, 2, 2, 3, 4, 5]);
});

it('never grows past what a saved chat can hold', () => {
  const log = stepLog();
  for (let index = 0; index < 60; index++) log.add('read', 'x'.repeat(2_000));
  expect(log.list()).toHaveLength(AGENT_STEPS.count);
  expect(agentStepsSchema.safeParse(log.list()).success).toBe(true);
});

it('reads the approach and the answer apart while they arrive', () => {
  const raw = '{"approach": "I check \\"answer\\": \\"x\\"", "answer": "Yes';
  expect(answerPreview(raw, 'approach')).toBe('I check "answer": "x"');
  expect(answerPreview(raw)).toBe('Yes');
  expect(answerPreview('{"approach": "I ch')).toBe('');
  expect(answerPreview('Plain text', 'approach')).toBe('');
});
