import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KIT_ORIGIN,
  KIT_DASHBOARD_URL,
  type IliasLink,
  type PageSnapshot,
} from '../packages/ilias/src/index';
import { createBrowserReader } from '../apps/extension/src/browser-reader';

function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => unknown>();
  return {
    addListener: vi.fn((listener: (...args: T) => unknown) =>
      listeners.add(listener),
    ),
    removeListener: vi.fn((listener: (...args: T) => unknown) =>
      listeners.delete(listener),
    ),
    emit: (...args: T) => {
      for (const listener of listeners) listener(...args);
    },
    listeners,
  };
}
const course: IliasLink = {
  id: 'kit:crs:100',
  type: 'crs',
  title: 'Analysis',
  url: KIT_ORIGIN + '/goto.php/crs/100',
  uploadedOn: null,
};
function snapshot(links: IliasLink[] = []): PageSnapshot {
  return {
    url: course.url,
    title: 'Analysis',
    course: null,
    category: null,
    links,
    warnings: [],
  };
}
interface Outcome {
  url?: string;
  status?: number;
  retryAfter?: string;
  page?: PageSnapshot;
  error?: string;
  networkError?: string;
  closed?: boolean;
  hang?: boolean;
}
let active: ReturnType<typeof createBrowserReader> | undefined;
afterEach(async () => {
  await active?.close();
  active = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup(
  initialSession: Record<string, unknown> = {},
  onExternalAccessNeeded?: (origin: string) => Promise<void>,
) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
  const updated = event<[number, chrome.tabs.OnUpdatedInfo, chrome.tabs.Tab]>();
  const removed = event<[number]>();
  const headers = event<[chrome.webRequest.OnHeadersReceivedDetails]>();
  const failed = event<[chrome.webRequest.OnErrorOccurredDetails]>();
  const session = { ...initialSession };
  const outcomes = new Map<string, Outcome>();
  let current: Outcome = {};
  const create = vi.fn().mockResolvedValue({ id: 99 });
  const permission = vi.fn().mockResolvedValue(true);
  const remove = vi.fn(async (id: number) => {
    removed.emit(id);
  });
  const update = vi.fn(async (id: number, properties: { url: string }) => {
    current = outcomes.get(properties.url) ?? {};
    updated.emit(id, { status: 'loading' }, {
      id,
      url: properties.url,
      status: 'loading',
    } as chrome.tabs.Tab);
    if (current.hang) return;
    if (current.closed) {
      removed.emit(id);
      return;
    }
    if (current.networkError)
      failed.emit({
        tabId: id,
        error: current.networkError,
      } as chrome.webRequest.OnErrorOccurredDetails);
    headers.emit({
      tabId: 1,
      statusCode: 429,
    } as chrome.webRequest.OnHeadersReceivedDetails);
    if (current.url)
      headers.emit({
        tabId: id,
        statusCode: 302,
      } as chrome.webRequest.OnHeadersReceivedDetails);
    headers.emit({
      tabId: id,
      statusCode: current.status ?? 200,
      responseHeaders: current.retryAfter
        ? [{ name: 'Retry-After', value: current.retryAfter }]
        : [],
    } as chrome.webRequest.OnHeadersReceivedDetails);
    updated.emit(id, { status: 'complete' }, {
      id,
      url: current.url ?? properties.url,
      status: 'complete',
    } as chrome.tabs.Tab);
  });
  const execute = vi.fn(async (request: { files?: string[] }) =>
    request.files
      ? []
      : [
          {
            result: current.error
              ? { error: current.error }
              : { page: current.page ?? snapshot() },
          },
        ],
  );
  vi.stubGlobal('chrome', {
    permissions: { contains: permission },
    storage: {
      session: {
        get: async () => structuredClone(session),
        set: async (value: Record<string, unknown>) =>
          Object.assign(session, value),
        remove: async (key: string) => {
          delete session[key];
        },
      },
    },
    tabs: { create, update, remove, onUpdated: updated, onRemoved: removed },
    webRequest: { onHeadersReceived: headers, onErrorOccurred: failed },
    scripting: { executeScript: execute },
  });
  const reader = createBrowserReader(
    undefined,
    undefined,
    onExternalAccessNeeded,
  );
  active = reader;
  return {
    reader,
    outcomes,
    create,
    remove,
    update,
    execute,
    session,
    updated,
    removed,
    headers,
    failed,
    permission,
  };
}

describe('background browser reader', () => {
  it('checks each external origin before opening it and reports missing access', async () => {
    const needed = vi.fn().mockResolvedValue(undefined);
    const s = setup({}, needed);
    s.permission.mockResolvedValue(false);
    await expect(
      s.reader.readInventoryPage('https://github.com/course/materials'),
    ).rejects.toThrow('Zugriff');
    expect(needed).toHaveBeenCalledWith('https://github.com');
    expect(s.create).not.toHaveBeenCalled();
    expect(s.update).not.toHaveBeenCalled();
  });
  it('reads an allowed external page only in inventory mode and observes only that helper origin', async () => {
    const s = setup();
    const url = 'https://github.com/course/materials/tree/main/slides';
    s.outcomes.set(url, { page: { ...snapshot(), url } });
    await expect(s.reader.readInventoryPage(url)).resolves.toMatchObject({
      url,
    });
    expect(s.permission).toHaveBeenCalledWith({
      origins: ['https://github.com/*'],
    });
    expect(s.headers.addListener).toHaveBeenLastCalledWith(
      expect.any(Function),
      { tabId: 99, urls: ['https://github.com/*'], types: ['main_frame'] },
      ['responseHeaders'],
    );
    expect(s.execute).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: [false, true] }),
    );
    await expect(s.reader.readPage(url)).rejects.toThrow('unterstützte ILIAS');
    expect(s.update).toHaveBeenCalledTimes(1);
  });
  it('revisits saved manual folders even when the course page does not link them', async () => {
    const s = setup();
    const manualUrl = KIT_ORIGIN + '/goto.php/fold/999';
    const material = {
      id: 'kit:file:222',
      type: 'file',
      title: 'Kapitel.pdf',
      url: KIT_ORIGIN + '/goto.php/file/222',
      uploadedOn: null,
    };
    s.outcomes.set(course.url, { page: snapshot() });
    s.outcomes.set(manualUrl, { page: snapshot([material]) });
    const run = s.reader.scan(
      'sync',
      [
        {
          ...course,
          materialRoots: [{ url: manualUrl, title: 'Vorlesungen' }],
        },
      ],
      {},
    );
    await vi.runAllTimersAsync();
    const result = await run;
    expect(result.complete).toBe(true);
    expect(s.update.mock.calls.map(([, properties]) => properties.url)).toEqual(
      [course.url, manualUrl],
    );
    expect(result.batch.courses[0]!.documents[0]).toMatchObject({
      id: material.id,
      folderIds: [course.id, 'kit:fold:999'],
    });
  });
  it('reads a redirected course in an inactive helper and removes only its own tab', async () => {
    const s = setup();
    s.outcomes.set(course.url, {
      url: KIT_ORIGIN + '/ilias.php?baseClass=ilRepositoryGUI&ref_id=100',
    });
    const result = await s.reader.scan('sync', [course], {});
    expect(result.complete).toBe(true);
    expect(result.batch.courses[0]!.id).toBe(course.id);
    expect(s.create).toHaveBeenCalledWith({
      url: 'about:blank',
      active: false,
    });
    expect(
      s.execute.mock.calls.every(
        ([request]) =>
          'target' in request &&
          (request.target as { tabId: number }).tabId === 99,
      ),
    ).toBe(true);
    await s.reader.close();
    expect(s.remove.mock.calls).toEqual([[99]]);
    expect(s.session.syncHelperTabId).toBeUndefined();
    expect(s.updated.listeners.size).toBe(0);
    expect(s.removed.listeners.size).toBe(0);
    expect(s.headers.listeners.size).toBe(0);
    expect(s.failed.listeners.size).toBe(0);
  });

  it.each([true, false])(
    'archives an empty inventory only when the rendered favourites block confirms it (confirmed=%s)',
    async (confirmed) => {
      const s = setup();
      s.outcomes.set(KIT_DASHBOARD_URL, {
        page: {
          ...snapshot(),
          url: KIT_DASHBOARD_URL,
          favoritesFound: true,
          favoritesEmptyConfirmed: confirmed,
        },
      });
      const result = await s.reader.scan('discovery', [], {});
      expect(result.discovery.emptyConfirmed).toBe(confirmed);
      expect(result.complete).toBe(confirmed);
    },
  );

  it('reuses one helper while following folders and sessions with document paths intact', async () => {
    const s = setup();
    const folder: IliasLink = {
      ...course,
      id: 'kit:fold:101',
      type: 'fold',
      title: 'Vorlesungen',
      url: KIT_ORIGIN + '/goto.php/fold/101',
    };
    const session: IliasLink = {
      ...folder,
      id: 'kit:sess:103',
      type: 'sess',
      title: 'Woche 1',
      url: KIT_ORIGIN + '/goto.php/sess/103',
    };
    const file: IliasLink = {
      ...session,
      id: 'kit:file:1',
      type: 'file',
      title: '01.pdf',
      url: KIT_ORIGIN + '/goto.php/file/1',
      uploadedOn: '2026-10-28',
    };
    s.outcomes.set(course.url, { page: snapshot([folder]) });
    s.outcomes.set(folder.url, { page: snapshot([session]) });
    s.outcomes.set(session.url, { page: snapshot([file]) });
    const task = s.reader.scan('sync', [course], {});
    await vi.runAllTimersAsync();
    const result = await task;
    expect(s.create).toHaveBeenCalledTimes(1);
    expect(s.update.mock.calls.map(([, props]) => props.url)).toEqual([
      course.url,
      folder.url,
      session.url,
    ]);
    expect(result.batch.courses[0]!.documents[0]).toMatchObject({
      title: '01.pdf',
      folderPath: ['Vorlesungen', 'Woche 1'],
      uploadedOn: '2026-10-28',
    });
  });

  it.each([KIT_ORIGIN + '/login.php', 'https://login.example/'])(
    'stops on a login redirect to %s',
    async (url) => {
      const s = setup();
      s.outcomes.set(course.url, { url });
      const result = await s.reader.scan(
        'sync',
        [
          course,
          {
            ...course,
            id: 'kit:crs:200',
            url: KIT_ORIGIN + '/goto.php/crs/200',
          },
        ],
        {},
      );
      expect(result.complete).toBe(false);
      expect(result.batch.courses).toHaveLength(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('ILIAS-Anmeldung erforderlich');
      expect(s.update).toHaveBeenCalledTimes(1);
      expect(s.execute).not.toHaveBeenCalled();
    },
  );

  it('recognizes login forms found by the page reader', async () => {
    const s = setup();
    s.outcomes.set(course.url, { error: 'ILIAS-Anmeldung erforderlich' });
    const result = await s.reader.scan('sync', [course], {});
    expect(result.complete).toBe(false);
    expect(result.warnings[0]).toContain('ILIAS-Anmeldung erforderlich');
  });

  it.each(['1800', 'Thu, 29 Oct 2026 10:30:00 GMT'])(
    'honours Retry-After %s and stops browsing',
    async (retryAfter) => {
      const s = setup();
      s.outcomes.set(course.url, { status: 503, retryAfter });
      const result = await s.reader.scan(
        'sync',
        [course, { ...course, url: KIT_ORIGIN + '/goto.php/crs/200' }],
        {},
      );
      expect(result.backoffUntil).toBe(Date.now() + 30 * 60000);
      expect(result.complete).toBe(false);
      expect(s.update).toHaveBeenCalledTimes(1);
      expect(s.execute).not.toHaveBeenCalled();
    },
  );

  it('reports browser network errors with course context', async () => {
    const s = setup();
    s.outcomes.set(course.url, { networkError: 'net::ERR_NAME_NOT_RESOLVED' });
    const result = await s.reader.scan('sync', [course], {});
    expect(result.warnings[0]).toContain('Analysis');
    expect(result.warnings[0]).toContain('Verbindung prüfen');
    expect(s.execute).not.toHaveBeenCalled();
  });

  it('bounds a page that never finishes loading and releases its listeners', async () => {
    const s = setup();
    s.outcomes.set(course.url, { hang: true });
    const task = s.reader.scan('sync', [course], {});
    await vi.waitFor(() => expect(s.update).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(30000);
    const result = await task;
    expect(result.warnings[0]).toContain('lädt zu lange');
    expect(s.updated.listeners.size).toBe(0);
    expect(s.removed.listeners.size).toBe(0);
  });

  it('stops cleanly if the helper tab is closed', async () => {
    const s = setup();
    s.outcomes.set(course.url, { closed: true });
    const result = await s.reader.scan('sync', [course], {});
    expect(result.complete).toBe(false);
    expect(result.warnings[0]).toContain('Hilfstab wurde geschlossen');
  });

  it('cleans up a helper left by an interrupted worker using browser-session state', async () => {
    const s = setup({ syncHelperTabId: 77 });
    await s.reader.scan('sync', [course], {});
    expect(s.remove.mock.calls).toEqual([[77]]);
    await s.reader.close();
    expect(s.remove.mock.calls).toEqual([[77], [99]]);
  });

  it('never opens a document download as a browsing target', async () => {
    const s = setup();
    const result = await s.reader.scan(
      'sync',
      [{ ...course, url: KIT_ORIGIN + '/goto.php/file/1' }],
      {},
    );
    expect(result.complete).toBe(false);
    expect(s.create).not.toHaveBeenCalled();
    expect(s.update).not.toHaveBeenCalled();
  });

  it('does not take the empty page a new tab starts with for the one it opens', async () => {
    const s = setup();
    const open = s.update.getMockImplementation()!;
    s.update.mockImplementation(async (id, properties) => {
      // Chrome may report these only now, after the tab was sent on.
      for (const status of ['loading', 'complete'] as const)
        s.updated.emit(id, { status }, {
          ...{ id, status, url: 'about:blank' },
        } as chrome.tabs.Tab);
      await open(id, properties);
    });
    await expect(s.reader.readPage(course.url)).resolves.toMatchObject({
      title: 'Analysis',
    });
  });
});
