import { beforeEach, expect, it, vi } from 'vitest';
import {
  aiServices,
  allowAiService,
  forgetAiServices,
  mayAsk,
} from '../apps/extension/src/ai-access';

beforeEach(() => {
  const kept: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async () => ({ ...kept }),
        set: async (values: object) => void Object.assign(kept, values),
        remove: async (names: string | string[]) =>
          [names].flat().forEach((name) => delete kept[name]),
      },
    },
  });
});

it('asks no address but KIT’s before the user allowed it in the menu', async () => {
  expect(await mayAsk('https://ki-toolbox.scc.kit.edu/api/v1/models')).toBe(
    true,
  );
  expect(await aiServices()).toEqual({ allowed: [], asked: null });
  const url = 'https://api.acme.example/v1/chat/completions';
  expect(await mayAsk(url)).toBe(false);
  expect(await aiServices()).toEqual({
    ...{ allowed: [], asked: 'https://api.acme.example' },
  });
  await allowAiService('https://api.acme.example');
  expect(await mayAsk(url)).toBe(true);
  for (const other of [
    'https://api.acme.example:8443/v1/models',
    'https://api.acme.example.evil.example/',
    'https://evil.example/https://api.acme.example',
  ])
    expect(await mayAsk(other)).toBe(false);
  await forgetAiServices();
  expect(await mayAsk(url)).toBe(false);
});
