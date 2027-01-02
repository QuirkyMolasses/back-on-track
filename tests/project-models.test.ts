// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

const privatemode = vi.hoisted(() => ({
  ...{ id: 'own', name: 'Privatemode', key: 'p' },
  url: 'https://api.privatemode.ai/v1',
  models: ['glm-latest', 'gpt-oss-120b'],
}));
const asked = vi.hoisted(() => [] as unknown[][]);
vi.mock('../apps/web/src/assistant-api', async (original) => ({
  ...(await original<object>()),
  runAgent: async (...given: unknown[]) => {
    asked.push(given);
    return { answer: 'News', applications: [], questions: [] };
  },
}));
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  webReaders: async () => ['extension'],
  readLinksWithExtension: async (_: unknown, urls: string[]) =>
    urls.map((url) => ({ url, title: 'Jobs', text: 'A new line', links: [] })),
}));
vi.mock('../apps/web/src/ai-services', async (original) => ({
  ...(await original<object>()),
  loadServices: async () => [privatemode],
  servicesNow: () => [privatemode],
}));
vi.mock('../apps/web/src/assistant-store', async (original) => ({
  ...(await original<object>()),
  readAgentSettings: async () => ({ model: 'kit-a' }),
}));
import { pickModel, type ModelChoice } from '../apps/web/src/chat-models';
import { runRoutine } from '../apps/web/src/daily-routines';

const account = crypto.randomUUID();
beforeEach(() => {
  asked.length = 0;
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
});

it('checks websites with the model of the project, not the general one', async () => {
  const routine = {
    ...{ id: crypto.randomUUID(), title: 'Jobs', note: '', active: true },
    urls: ['https://jobs.example/'],
  };
  const project = {
    ...{ id: crypto.randomUUID(), name: 'Work', deliverables: [] },
    dates: { startDate: '2026-12-30', deadline: null },
    routines: [routine],
  };
  const vault = {
    account,
    api: async (path: string) =>
      path.endsWith('/pages')
        ? { pages: [{ id: 'x', text: '', checkedAt: '' }].slice(1) }
        : { runs: [], questions: [], applications: [] },
  };
  const run = () =>
    runRoutine({
      ...{ vault: vault as never, project: project as never, routine },
      today: '2026-12-30',
      assistant: { account, key: {} as CryptoKey },
      messages: {
        ...{ noExtension: '', noPermission: '', failed: '' },
        ...{ fileSkipped: '', locked: '' },
      },
      signal: new AbortController().signal,
    });
  const model = () =>
    (asked.at(-1)![5] as { models: ModelChoice }).models.now();
  await run();
  // The settings name one of KIT, for which there is no key.
  expect(model()).toBe('own:glm-latest');
  pickModel(account, 'personal', 'gpt-oss-120b');
  await run();
  expect(model()).toBe('own:gpt-oss-120b');
  pickModel(account, `project:${project.id}`, 'glm-latest');
  await run();
  expect(model()).toBe('own:glm-latest');
});
