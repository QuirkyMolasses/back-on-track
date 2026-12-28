// Answers a request as the app does on the device, with the given service.
import { AGENT_PROMPT, agentRequestSchema } from '../packages/domain/src/agent';
import { askService, type Provider } from '../packages/domain/src/ai-service';
import {
  assistantOutboundSchema,
  type AssistantOutbound,
} from '../packages/domain/src/assistant';

export const fixtureProvider = (change: Partial<Provider> = {}): Provider => ({
  url: 'https://provider.example/v1',
  key: 'fixture-key',
  model: 'fixture-model',
  fetch: (url, init) => fetch(url, init),
  ...change,
});
/** Only what assistant-store.ts would let out reaches the service. */
export const askHere = async (
  request: unknown,
  provider = fixtureProvider(),
  models?: string[],
  isPaid?: (model: string) => Promise<boolean>,
) => {
  const checked = assistantOutboundSchema.safeParse(request);
  if (!checked.success) return new Response('', { status: 400 });
  return askService(
    provider,
    checked.data as AssistantOutbound,
    new AbortController().signal,
    models,
    isPaid,
  );
};

/** A question as the agent asks it. */
export const agentQuestion = (task: string, change: object = {}) =>
  agentRequestSchema.parse({
    ...{ kind: 'agent', system: AGENT_PROMPT, instructions: '', task },
    context: { global: { documents: '' }, project: { documents: '' } },
    ...{ store: false, max_tokens: 2_000 },
    ...change,
  });
