import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  localClassificationIdentity,
  type SyncBatch,
} from '../packages/domain/src/index';
import type { LocalAIWork } from '../apps/extension/src/local-ai-protocol';
import {
  DISCOVERY_KINDS,
  type DiscoveryPage,
} from '../packages/domain/src/index';
const accountId = '00000000-0000-4000-8000-000000000001';
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});
function batch(title = 'Serie A.pdf'): SyncBatch {
  return {
    version: 2,
    sourceKey: 'browser',
    checkedAt: '2026-10-30T10:00:00Z',
    courses: [
      {
        id: 'kit:crs:100',
        title: 'Kurs',
        url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
        complete: true,
        warnings: [],
        documents: [
          {
            id: 'kit:file:1',
            title,
            url: 'https://ilias.studium.kit.edu/goto.php/file/1',
            objectType: 'file',
            objectId: null,
            documentId: null,
            folderPath: ['Unterlagen'],
            folderIds: [],
            format: 'pdf',
            description: '',
            uploadedOn: null,
            modifiedOn: null,
            detectedAt: '2026-10-30T10:00:00Z',
          },
        ],
      },
    ],
  };
}
async function setup(extra: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    connectionAccount: accountId,
    localAISettings: { enabled: true, modelId: 'model-a' },
    ...extra,
  };
  let offscreen = false;
  const infer = vi.fn().mockImplementation(async (request) => ({
    nonce: request.nonce,
    ok: true,
    kinds: request.items.map(() => 'worksheets'),
  }));
  const create = vi.fn().mockImplementation(async () => {
    offscreen = true;
  });
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async () => structuredClone(state),
        set: async (value: Record<string, unknown>) =>
          Object.assign(state, value),
        remove: async (key: string) => {
          delete state[key];
        },
      },
    },
    runtime: {
      getURL: (path: string) => 'chrome-extension://fixture/' + path,
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
      getContexts: async () => (offscreen ? [{}] : []),
      sendMessage: infer,
    },
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      createDocument: create,
      closeDocument: async () => {
        offscreen = false;
      },
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(async () =>
      Response.json([
        { id: 'model-a', features: [] },
        { id: 'model-b', features: [] },
      ]),
    ),
  );
  const ai = await import('../apps/extension/src/local-ai');
  const send = vi.fn().mockImplementation(async (body) => ({
    applied: body.items.map(localClassificationIdentity),
  }));
  return { ...ai, state, infer, send, create };
}
describe('automatic local AI queue', () => {
  it('separates destination assessments from initial discovery and removes an invalid route from the cache', async () => {
    const s = await setup();
    s.infer.mockImplementation(async (request) => ({
      nonce: request.nonce,
      ok: true,
      plan: {
        destination: { status: 'navigate', kinds: [] },
        sources: Object.fromEntries(
          DISCOVERY_KINDS.map((kind) => [
            kind,
            { status: 'not_present', keys: [] },
          ]),
        ),
        inspect: [],
      },
    }));
    const page: DiscoveryPage = {
      title: 'Course',
      context: 'Materials',
      links: [],
      truncated: false,
      stage: 'course',
    };
    const session = (await s.beginLocalSourceDiscovery(accountId))!;
    await session.discover(page);
    await session.discover(page);
    expect(s.infer).toHaveBeenCalledTimes(1);
    const target: DiscoveryPage = {
      ...page,
      stage: 'destination',
      requestedKinds: ['lectures'],
    };
    await session.discover(target);
    expect(s.infer).toHaveBeenCalledTimes(2);
    await session.invalidate!(target);
    await session.discover(target);
    expect(s.infer).toHaveBeenCalledTimes(3);
    await s.endLocalSourceDiscovery();
  });
  it('runs source discovery for clearly named course links, bounds prompts and reuses only unchanged account/model inputs', async () => {
    const s = await setup();
    const input: DiscoveryPage = {
      title: 'Course',
      context: 'Materials',
      truncated: false,
      links: Array.from({ length: 20 }, (_, n) => ({
        id: `kit:fold:${n + 1}`,
        title: 'Vorlesung ' + n,
        url: `https://ilias.studium.kit.edu/goto.php/fold/${n + 1}`,
        type: 'container' as const,
        description: '',
      })),
    };
    s.infer.mockImplementation(async (request) => ({
      nonce: request.nonce,
      ok: true,
      plan: {
        destination: { status: 'navigate', kinds: [] },
        sources: Object.fromEntries(
          DISCOVERY_KINDS.map((kind) => [
            kind,
            {
              status: kind === 'lectures' ? 'found' : 'not_present',
              keys: kind === 'lectures' ? ['link-0'] : [],
            },
          ]),
        ),
        inspect: [],
      },
    }));
    const first = await s.beginLocalSourceDiscovery(accountId);
    expect((await first!.discover(input)).sources.lectures.keys).toEqual([
      'link-0',
      'link-16',
    ]);
    expect(s.infer).toHaveBeenCalledTimes(2);
    expect(
      s.infer.mock.calls.every(([request]) => request.page.links.length <= 16),
    ).toBe(true);
    await s.endLocalSourceDiscovery();
    const second = await s.beginLocalSourceDiscovery(accountId);
    await second!.discover(input);
    expect(s.infer).toHaveBeenCalledTimes(2);
    await second!.discover({
      ...input,
      context: 'Updated course instructions',
    });
    expect(s.infer).toHaveBeenCalledTimes(4);
    await s.endLocalSourceDiscovery();
    await s.configureLocalAI({ enabled: true, modelId: 'model-b' });
    await (await s.beginLocalSourceDiscovery(accountId))!.discover(input);
    expect(s.infer).toHaveBeenCalledTimes(6);
    await s.endLocalSourceDiscovery();
    await s.configureLocalAI({ enabled: false, modelId: 'model-b' });
    expect(await s.beginLocalSourceDiscovery(accountId)).toBeUndefined();
  });
  it('reports the live engine instead of a stored running status and detects a closed helper', async () => {
    const s = await setup({
      localAIStatus: 'Neue Materialien werden zugeordnet …',
    });
    expect((await s.localAIState()).runtime).toEqual({
      modelId: null,
      phase: 'idle',
      progress: null,
    });
    await chrome.offscreen.createDocument({
      url: 'local-ai-offscreen.html',
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: 'Runtime fixture',
    });
    s.infer.mockImplementationOnce(async (request) => ({
      nonce: request.nonce,
      modelId: 'model-a',
      phase: 'downloading',
      progress: 0.42,
    }));
    expect((await s.localAIState()).runtime).toEqual({
      modelId: 'model-a',
      phase: 'downloading',
      progress: 0.42,
    });
    s.infer.mockImplementationOnce(async () => ({
      nonce: crypto.randomUUID(),
      modelId: 'model-b',
      phase: 'classifying',
      progress: 1,
    }));
    expect((await s.localAIState()).runtime.phase).toBe('idle');
    await s.closeLocalAI();
    expect((await s.localAIState()).runtime.phase).toBe('idle');
  });
  it('does no inference, opens no helper and queues no metadata until a model is enabled', async () => {
    const s = await setup({
      localAISettings: { enabled: false, modelId: null },
    });
    await s.enqueueLocalAI(accountId, batch());
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).not.toHaveBeenCalled();
    expect(s.create).not.toHaveBeenCalled();
    expect(s.state.localAIQueue).toBeUndefined();
    await expect(
      s.configureLocalAI({ enabled: true, modelId: null }),
    ).rejects.toThrow('Modell');
    await expect(
      s.configureLocalAI({ enabled: true, modelId: 'invented-model' }),
    ).rejects.toThrow('Modellliste');
  });
  it('classifies ambiguous entries, uploads only labels, caches unchanged inputs and reclassifies renames', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledTimes(1);
    const body = s.send.mock.calls[0]![0];
    expect(body.items[0]).toMatchObject({
      courseSourceId: 'kit:crs:100',
      sourceId: 'kit:file:1',
      classification: { kind: 'worksheets', modelId: 'model-a' },
    });
    expect(JSON.stringify(body)).not.toContain('https://');
    expect(s.state.localAIQueue).toEqual([]);
    await s.enqueueLocalAI(accountId, batch());
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(1);
    await s.enqueueLocalAI(accountId, batch('Serie B.pdf'));
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(2);
  });
  it('does not send clearly named material or solution documents to the model', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch('Vorlesung 1.pdf'));
    await s.enqueueLocalAI(accountId, batch('Musterlösung.pdf'));
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).not.toHaveBeenCalled();
    expect(s.send).not.toHaveBeenCalled();
  });
  it('keeps computed results and request IDs through a lost upload response and worker restart', async () => {
    vi.useFakeTimers();
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    s.send.mockRejectedValueOnce(new Error('response lost'));
    await s.flushLocalAI(accountId, s.send);
    const queue = s.state.localAIQueue as LocalAIWork[];
    expect(queue[0]!.result?.kind).toBe('worksheets');
    const requestId = queue[0]!.requestId;
    expect(queue[0]!.retryAt).toBeGreaterThan(Date.now());
    vi.advanceTimersByTime(5 * 60000);
    vi.resetModules();
    const restarted = await import('../apps/extension/src/local-ai');
    await restarted.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(1);
    expect(s.send.mock.calls[1]![0].requestId).toBe(requestId);
    expect(s.state.localAIQueue).toEqual([]);
  });
  it('rejects malformed model output, backs off, and retains work for automatic retry', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    s.infer.mockImplementationOnce(async (request) => ({
      nonce: request.nonce,
      ok: true,
      kinds: ['invented'],
    }));
    await s.flushLocalAI(accountId, s.send);
    expect(s.send).not.toHaveBeenCalled();
    expect((s.state.localAIQueue as LocalAIWork[])[0]!.retryAt).toBeGreaterThan(
      Date.now(),
    );
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(1);
    await s.resetLocalAIRetry();
    await s.flushLocalAI(accountId, s.send);
    expect(s.send).toHaveBeenCalledTimes(1);
  });
  it('isolates accounts and discards an in-flight result when the account changes', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    s.infer.mockImplementationOnce(async (request) => {
      s.state.connectionAccount = '00000000-0000-4000-8000-000000000002';
      return { nonce: request.nonce, ok: true, kinds: ['worksheets'] };
    });
    await s.flushLocalAI(accountId, s.send);
    expect(s.send).not.toHaveBeenCalled();
    await s.flushLocalAI(String(s.state.connectionAccount), s.send);
    expect(s.infer).toHaveBeenCalledTimes(1);
    s.state.connectionAccount = accountId;
    await s.flushLocalAI(accountId, s.send);
    expect(s.send).toHaveBeenCalledTimes(1);
  });
  it('serializes simultaneous drain requests and checks the latest title before upload', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    s.infer.mockImplementationOnce(async (request) => {
      await s.enqueueLocalAI(accountId, batch('Serie B.pdf'));
      return { nonce: request.nonce, ok: true, kinds: ['lectures'] };
    });
    await Promise.all([
      s.flushLocalAI(accountId, s.send),
      s.flushLocalAI(accountId, s.send),
    ]);
    expect(s.infer).toHaveBeenCalledTimes(2);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.send.mock.calls[0]![0].items[0].classification.kind).toBe(
      'worksheets',
    );
  });
  it('invalidates the cache for a changed model and stops on disable', async () => {
    const s = await setup();
    await s.enqueueLocalAI(accountId, batch());
    await s.flushLocalAI(accountId, s.send);
    await s.configureLocalAI({ enabled: true, modelId: 'model-b' });
    await s.enqueueLocalAI(accountId, batch());
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(2);
    await s.configureLocalAI({ enabled: false, modelId: 'model-b' });
    await s.enqueueLocalAI(accountId, batch('New.pdf'));
    await s.flushLocalAI(accountId, s.send);
    expect(s.infer).toHaveBeenCalledTimes(2);
  });
});
