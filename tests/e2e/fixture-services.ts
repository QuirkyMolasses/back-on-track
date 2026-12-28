// In browser tests the pages under test answer for the AI service: requests go
// to addresses the tests intercept. The real way out of the device is tested in
// tests/ai-services.test.ts and in ai-relay.spec.ts with the real extension.
import type { AssistantOutbound } from '../../packages/domain/src/assistant';
import type { ExternalStatus } from '../../packages/domain/src/external-agent';

export {
  followServices,
  onServices,
  removeService,
  saveService,
  servicesNow,
} from '../../apps/web/src/ai-services.ts';

const paths = {
  question: '',
  transcription: '/transcription',
  speech: '/speech',
  course: '/course',
  agent: '/agent',
};
export const serve = (
  _account: string,
  request: AssistantOutbound,
  signal: AbortSignal,
) =>
  fetch(`/api/assistant${paths[request.kind]}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
const read = async (path: string) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Not intercepted by this test.');
  return response.json() as Promise<unknown>;
};
export const serviceModels = async () =>
  ((await read('/api/assistant')) as { models: never }).models;
export const externalModelStatus = async () =>
  (await read('/api/assistant/external')) as ExternalStatus;
