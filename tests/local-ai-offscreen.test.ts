import { afterEach, expect, it, vi } from 'vitest';
import { DISCOVERY_KINDS } from '../packages/domain/src/material-discovery';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@mlc-ai/web-llm');
  vi.resetModules();
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function setup(cached = false, failLoad = false, sourceOutput = false) {
  const loading = gate();
  const classifying = gate();
  let callback!: (report: { progress: number; text: string }) => void;
  const requests: unknown[] = [];
  vi.doMock('@mlc-ai/web-llm', () => ({
    ModelType: { LLM: 0 },
    prebuiltAppConfig: { model_list: [{ model_id: 'model-a' }] },
    hasModelInCache: async () => cached,
    CreateWebWorkerMLCEngine: async (
      _worker: unknown,
      _id: string,
      options: { initProgressCallback: typeof callback },
    ) => {
      callback = options.initProgressCallback;
      if (failLoad)
        throw new Error('https://private.example.invalid/sensitive');
      await loading.promise;
      return {
        resetChat: async () => {},
        chat: {
          completions: {
            create: async (request: unknown) => {
              requests.push(request);
              await classifying.promise;
              return {
                choices: [
                  {
                    message: {
                      content: JSON.stringify(
                        sourceOutput
                          ? {
                              destination: {
                                status: 'materials',
                                kinds: ['lectures'],
                              },
                              sources: Object.fromEntries(
                                DISCOVERY_KINDS.map((kind) => [
                                  kind,
                                  {
                                    status:
                                      kind === 'lectures'
                                        ? 'found'
                                        : 'not_present',
                                    keys: kind === 'lectures' ? ['link-0'] : [],
                                  },
                                ]),
                              ),
                              inspect: [],
                            }
                          : {
                              items: [{ key: 'item-0', kind: 'lectures' }],
                            },
                      ),
                    },
                  },
                ],
              };
            },
          },
        },
      };
    },
  }));
  let listener!: (
    raw: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (value: unknown) => void,
  ) => boolean;
  const reports = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'fixture',
      getURL: (path: string) => 'chrome-extension://fixture/' + path,
      onMessage: {
        addListener: (value: typeof listener) => {
          listener = value;
        },
      },
      sendMessage: reports,
    },
  });
  vi.stubGlobal(
    'Worker',
    class {
      terminate = vi.fn();
    },
  );
  vi.stubGlobal('navigator', {
    gpu: {
      requestAdapter: async () => ({
        features: new Set(),
        info: { isFallbackAdapter: false },
        requestDevice: async () => ({ destroy() {} }),
      }),
    },
  });
  await import('../apps/extension/src/local-ai-offscreen');
  const sender = {
    id: 'fixture',
    url: 'chrome-extension://fixture/background.js',
  };
  const nonce = crypto.randomUUID();
  let finish!: (value: unknown) => void;
  const response = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const start = () =>
    listener(
      {
        kind: 'back-on-track/local-ai-inference',
        version: 1,
        nonce,
        modelId: 'model-a',
        items: [{ title: 'Serie A', folderPath: [] }],
      },
      sender,
      finish,
    );
  const snapshot = () => {
    let value: unknown;
    listener(
      { kind: 'back-on-track/local-ai-runtime', nonce },
      sender,
      (result) => {
        value = result;
      },
    );
    return value;
  };
  const startSource = () =>
    listener(
      {
        kind: 'back-on-track/local-ai-source-discovery',
        version: 1,
        nonce,
        modelId: 'model-a',
        page: {
          title: 'Course',
          context: 'user@example.com https://private.test/token',
          truncated: false,
          links: [
            {
              id: 'kit:fold:101',
              title: 'Area A',
              url: 'https://ilias.studium.kit.edu/goto.php/fold/101',
              type: 'container',
              description: '',
            },
          ],
        },
      },
      sender,
      finish,
    );
  return {
    start,
    startSource,
    requests,
    snapshot,
    response,
    loading,
    classifying,
    reports,
    report: (progress: number, text: string) => callback({ progress, text }),
  };
}

it('reports download separately from cached loading, preserves heartbeat progress, and identifies the loaded engine', async () => {
  vi.useFakeTimers();
  const s = await setup();
  s.start();
  await vi.advanceTimersByTimeAsync(600);
  s.report(0.42, 'Fetching param cache[1/3]: 42% completed');
  expect(s.snapshot()).toMatchObject({
    modelId: 'model-a',
    phase: 'downloading',
    progress: 0.42,
  });
  await vi.advanceTimersByTimeAsync(15000);
  expect(s.reports.mock.lastCall?.[0]).toMatchObject({
    phase: 'downloading',
    progress: 0.42,
  });
  s.report(0.3, 'Loading model from cache[1/3]: 30% completed');
  expect(s.snapshot()).toMatchObject({ phase: 'loading', progress: 0.3 });
  s.loading.release();
  await vi.advanceTimersByTimeAsync(1);
  expect(s.snapshot()).toMatchObject({
    modelId: 'model-a',
    phase: 'classifying',
  });
  s.classifying.release();
  await expect(s.response).resolves.toMatchObject({
    ok: true,
    kinds: ['lectures'],
  });
  expect(s.snapshot()).toMatchObject({ modelId: 'model-a', phase: 'ready' });
});

it('uses the source-selection prompt before counting and returns only validated observed link keys', async () => {
  vi.useFakeTimers();
  const s = await setup(true, false, true);
  s.startSource();
  s.loading.release();
  await vi.advanceTimersByTimeAsync(1);
  expect(s.snapshot()).toMatchObject({
    phase: 'discovering',
    modelId: 'model-a',
  });
  expect(JSON.stringify(s.requests)).toContain('link-0');
  expect(JSON.stringify(s.requests)).not.toMatch(
    /user@example|private\.test|https:\/\/ilias/,
  );
  s.classifying.release();
  await expect(s.response).resolves.toMatchObject({
    ok: true,
    plan: { sources: { lectures: { status: 'found', keys: ['link-0'] } } },
  });
});

it('loads cached weights without claiming a new download', async () => {
  vi.useFakeTimers();
  const s = await setup(true);
  s.start();
  await vi.advanceTimersByTimeAsync(600);
  s.report(0.5, 'Start to fetch params');
  expect(s.snapshot()).toMatchObject({ phase: 'loading', progress: 0.5 });
  expect(
    s.reports.mock.calls.every(([report]) => report.phase !== 'downloading'),
  ).toBe(true);
  s.loading.release();
  s.classifying.release();
  await expect(s.response).resolves.toMatchObject({ ok: true });
});

it('clears engine status after a failed load and keeps diagnostics private', async () => {
  const s = await setup(false, true);
  s.start();
  const response = await s.response;
  expect(response).toMatchObject({ ok: false });
  expect(JSON.stringify(response)).not.toContain('sensitive');
  expect(s.snapshot()).toMatchObject({ modelId: null, phase: 'idle' });
});
