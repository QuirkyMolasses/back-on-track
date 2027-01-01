import { expect, it } from 'vitest';
import type { AgentContext } from '../packages/domain/src/agent';
import { agentQuestion, askHere, fixtureProvider } from './device-service';

/** Something in every part that makes the app explain it. */
const full = {
  global: { documents: 'g' },
  project: { documents: 'p' },
  memoryPlaces: {
    ...{ current: 'personal', default: 'global' },
    places: [{ id: 'global', name: 'Global' }],
  },
  web: [{ title: 'W', url: 'https://w.example/', text: 'w' }],
  links: [{ title: 'L', url: 'https://l.example/', text: 'l' }],
  history: [{ question: 'q', answer: 'a' }],
  searchProblem: 'none',
  added: ['more'],
  canSearch: true,
  canApply: true,
  canOpen: true,
  canDelegate: true,
  untilStopped: true,
  contents: [{ id: 'document:a', title: 'A' }],
  memory: {
    ...{ total: 0, pinned: [], notes: [] },
    check: { problems: [], review: [] },
  },
  models: { current: 'm', available: [{ id: 'm', by: 'KIT' }] },
  crew: [{ id: 'subagent:1', title: 'S', state: 'waiting' }],
  lastFailure: 'broke',
  today: '2027-01-01',
} as AgentContext;

it('sends a request as it always was: one message, everything in its order', async () => {
  const sent: string[] = [];
  const provider = fixtureProvider({
    fetch: async (_url, init) => {
      sent.push(init.body as string);
      return Response.json({
        choices: [{ message: { content: '{"answer":"Yes"}' } }],
      });
    },
  });
  const question = (change: object) =>
    agentQuestion('What is due?', { instructions: 'Be brief.', ...change });
  await askHere(question({ context: full, steps: true }), provider);
  await askHere(question({ effort: 'low' }), provider);
  await expect(
    JSON.stringify(
      sent.map((body) => {
        const { messages, ...rest } = JSON.parse(body);
        return {
          ...rest,
          messages: messages.map((one: { content: string }, index: number) =>
            index ? { ...one, content: JSON.parse(one.content) } : one,
          ),
        };
      }),
      null,
      1,
    ),
  ).toMatchFileSnapshot('fixtures/request-unchanged.txt');
});
