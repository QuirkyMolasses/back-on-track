import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import {
  DEFAULT_AGENT_SETTINGS,
  AGENT_PROMPT,
} from '../packages/domain/src/agent';
import {
  readAgentSettings,
  readLastAgentRequest,
  recordAssistantRequest,
  assistantDatabase,
  saveAgentSettings,
  unlockAssistant,
} from '../apps/web/src/assistant-store';

it('keeps agent settings encrypted on the device and shows the last request sent', async () => {
  const account = crypto.randomUUID();
  const key = await unlockAssistant(account, 'settings test password');
  expect(await readAgentSettings(account, key)).toEqual(DEFAULT_AGENT_SETTINGS);
  expect(await readLastAgentRequest(account, key)).toBeNull();

  const changed = {
    systemPrompt: 'Private-Sentinel-System-Prompt',
    model: 'some-model',
    maxTokens: 900,
    stream: false,
    contextLimit: 12_000,
  };
  await saveAgentSettings(account, key, changed);
  expect(await readAgentSettings(account, key)).toEqual(changed);
  // Nothing readable is stored: only ciphertext under the preferences store.
  const raw = await new Promise<unknown[]>((resolve, reject) => {
    const open = indexedDB.open('back-on-track-assistant');
    open.onsuccess = () => {
      const request = open.result
        .transaction('preferences')
        .objectStore('preferences')
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    };
    open.onerror = () => reject(open.error);
  });
  expect(JSON.stringify(raw)).not.toContain('Private-Sentinel');
  // Another key cannot open them.
  const other = await unlockAssistant(crypto.randomUUID(), 'other password');
  await expect(readAgentSettings(account, other)).rejects.toThrow();

  await saveAgentSettings(account, key, null);
  expect(await readAgentSettings(account, key)).toEqual(DEFAULT_AGENT_SETTINGS);

  const request = {
    kind: 'agent' as const,
    system: AGENT_PROMPT,
    instructions: '',
    task: 'Which source explains optics?',
    context: {
      global: { documents: '', memory: [] },
      project: { documents: '[Source 1]\nPrisms', memory: [] },
    },
    store: false as const,
    max_tokens: 2_000,
  };
  await recordAssistantRequest(account, key, request);
  expect(await readLastAgentRequest(account, key)).toMatchObject({
    createdAt: expect.any(String),
    request,
  });
  // Hours of work must not fill the device: only the newest copies stay.
  for (let index = 0; index < 25; index++)
    await recordAssistantRequest(account, key, {
      ...request,
      task: `Step ${index}`,
    });
  const db = await assistantDatabase();
  const count = await new Promise<number>((resolve) => {
    const all = db.transaction('requests').objectStore('requests').count();
    all.onsuccess = () => resolve(all.result);
  });
  expect(count).toBe(20);
  expect(await readLastAgentRequest(account, key)).toMatchObject({
    request: { task: 'Step 24' },
  });
});
