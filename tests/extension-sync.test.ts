import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type SyncBatch,
} from '../packages/domain/src/index';
const accountId = '00000000-0000-4000-8000-000000000001';
import type { IliasLink } from '../packages/ilias/src/index';

afterEach(() => {
  vi.doUnmock('../apps/extension/src/browser-reader');
  vi.doUnmock('../apps/extension/src/local-ai');
  vi.doUnmock('../apps/extension/src/automatic-checks');
  checksPaused = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

// Automatic checks are paused in the shipped extension; most tests cover the
// checking logic itself, which still exists for when they are resumed.
let checksPaused = false;

async function setup(initial: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  const paused = checksPaused;
  vi.doMock('../apps/extension/src/automatic-checks', () => ({
    AUTOMATIC_CHECKS_PAUSED: paused,
    PAUSED_MESSAGE: 'Automatische ILIAS-Prüfungen sind pausiert.',
  }));
  vi.setSystemTime(new Date('2026-10-28T10:00:00Z'));
  const state: Record<string, unknown> = {
    connectionToken: 'test-connection',
    ...initial,
  };
  const fetch = vi.fn().mockImplementation(async () =>
    Response.json({
      accountId,
      settings: {
        automatic: true,
        interval_minutes: 360,
        rules: [],
        notifications: DEFAULT_NOTIFICATION_PREFERENCES,
      },
      courses: [],
    }),
  );
  const tabs = vi
    .fn()
    .mockResolvedValue([
      { id: 1, url: 'https://ilias.studium.kit.edu/goto.php/crs/100' },
    ]);
  const scan = {
    complete: true,
    warnings: [] as string[],
    cache: {},
    backoffUntil: null as number | null,
    discovery: {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      courses: [] as IliasLink[],
    },
    batch: {
      version: 2,
      sourceKey: 'browser',
      checkedAt: new Date().toISOString(),
      courses: [],
    } as SyncBatch,
  };
  const read = vi.fn().mockResolvedValue(scan);
  const closeReader = vi.fn().mockResolvedValue(undefined);
  const rawRead = vi.fn().mockResolvedValue({
    url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
    title: 'Kurs',
    course: null,
    category: null,
    links: [],
    warnings: [],
  });
  const beginAI = vi.fn().mockResolvedValue(undefined);
  const drainAI = vi.fn().mockResolvedValue(undefined);
  const enqueueAI = vi.fn().mockResolvedValue(undefined);
  vi.doMock('../apps/extension/src/local-ai', () => ({
    beginLocalSourceDiscovery: beginAI,
    endLocalSourceDiscovery: vi.fn(),
    enqueueLocalAI: enqueueAI,
    flushLocalAI: drainAI,
    localAISettings: vi
      .fn()
      .mockResolvedValue({ enabled: false, modelId: null }),
  }));
  const permission = vi.fn().mockResolvedValue(true);
  vi.doMock('../apps/extension/src/browser-reader', () => ({
    createBrowserReader: () => ({
      scan: read,
      readPage: rawRead,
      readInventoryPage: rawRead,
      close: closeReader,
    }),
  }));
  const listen = { addListener: vi.fn() };
  const alarmListener = vi.fn();
  const createAlarm = vi.fn().mockResolvedValue(undefined);
  const clearAlarm = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('__APP_ORIGIN__', 'https://example.com');
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).pathname === '/api/private-mode')
      return Promise.resolve(
        Response.json({ accountId, active: false, publicKey: null }),
      );
    return fetch(input, init);
  });
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: async () => structuredClone(state),
        set: async (v: Record<string, unknown>) => Object.assign(state, v),
        remove: async (key: string) => {
          delete state[key];
        },
      },
    },
    permissions: { contains: permission },
    tabs: { query: tabs },
    alarms: {
      onAlarm: { addListener: alarmListener },
      create: createAlarm,
      clear: clearAlarm,
    },
    runtime: { onInstalled: listen, onStartup: listen },
    notifications: { onClicked: listen },
  });
  const {
    runSync,
    runFileCheck,
    flushFileCheckUploads,
    resetLocalRetryPause,
    currentSyncStatus,
    syncState,
    enableDailySync,
    disableDailySync,
    flushPendingUploads,
  } = await import('../apps/extension/src/sync');
  return {
    runSync,
    runFileCheck,
    flushFileCheckUploads,
    resetLocalRetryPause,
    currentSyncStatus,
    syncState,
    enableDailySync,
    flushPendingUploads,
    alarmListener,
    clearAlarm,
    listen,
    disableDailySync,
    createAlarm,
    state,
    fetch,
    tabs,
    read,
    closeReader,
    rawRead,
    beginAI,
    drainAI,
    enqueueAI,
    permission,
    scan,
  };
}

describe('extension synchronization pauses', () => {
  it.each(['server-response'])(
    'keeps an active %s pause fixed across repeated clicks and shows the retry time',
    async (backoffKind) => {
      const until = Date.parse('2026-10-28T10:15:00Z');
      const s = await setup({ backoffUntil: until, backoffKind, failures: 2 });
      for (let i = 0; i < 3; i++) {
        await expect(s.runSync('discovery')).rejects.toThrow('Erneut ab');
        expect(s.state.backoffUntil).toBe(until);
        expect(s.state.failures).toBe(2);
        vi.advanceTimersByTime(1000);
      }
      expect(s.fetch).not.toHaveBeenCalled();
      expect(s.read).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, 'legacy'])(
    'recovers a legacy pause with kind %s and preserves data when preflight fails',
    async (backoffKind) => {
      const lastAttempt = Date.parse('2026-10-28T09:58:00Z');
      const s = await setup({
        ...(backoffKind === undefined ? {} : { backoffKind }),
        backoffUntil: Date.parse('2026-10-28T10:44:00Z'),
        backoffCause: 'Alte Fehlermeldung',
        failures: 10,
        lastAttempt,
        pending: { documents: ['retained'] },
        pageCache: { retained: true },
        cursor: 3,
      });
      s.permission.mockResolvedValueOnce(false);
      await expect(s.runSync('discovery')).rejects.toThrow('ILIAS-Zugriff');
      expect(s.state).toMatchObject({
        backoffUntil: 0,
        backoffKind: null,
        backoffCause: null,
        failures: 0,
        lastAttempt,
        pending: { documents: ['retained'] },
        pageCache: { retained: true },
        cursor: 3,
        connectionToken: 'test-connection',
      });
      expect(s.read).not.toHaveBeenCalled();
      await s.runSync('discovery');
      expect(s.read).toHaveBeenCalledTimes(1);
    },
  );

  it('retains a legacy pause during automatic checks without making requests', async () => {
    const until = Date.parse('2026-10-28T10:44:00Z');
    const s = await setup({ backoffUntil: until, failures: 10 });
    for (let i = 0; i < 2; i++) {
      await expect(s.runSync('sync', true)).resolves.toBeUndefined();
      expect(s.state.backoffUntil).toBe(until);
      expect(s.state.failures).toBe(10);
      expect(s.state.backoffKind).toBeUndefined();
      vi.advanceTimersByTime(1000);
    }
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.read).not.toHaveBeenCalled();
  });

  it('retains the one-minute interval after recovering a legacy pause', async () => {
    const s = await setup({
      backoffUntil: Date.parse('2026-10-28T10:44:00Z'),
      failures: 10,
    });
    const lastAttempt = Date.now() - 10000;
    s.state.lastAttempt = lastAttempt;
    for (let i = 0; i < 2; i++) {
      await expect(s.runSync('discovery')).rejects.toThrow('eine Minute');
      expect(s.state.backoffUntil).toBe(0);
      expect(s.state.failures).toBe(0);
      expect(s.state.lastAttempt).toBe(lastAttempt);
    }
    expect(s.read).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50000);
    await s.runSync('discovery');
    expect(s.read).toHaveBeenCalledTimes(1);
  });

  it('recovers an orphaned lease and legacy pause after a worker restart', async () => {
    const until = Date.parse('2026-10-28T10:44:00Z');
    const lease = { id: 'other', until: Date.parse('2026-10-28T10:05:00Z') };
    const s = await setup({
      syncLease: lease,
      backoffUntil: until,
      failures: 10,
    });
    expect(await s.syncState()).toMatchObject({ running: false });
    expect(await s.currentSyncStatus()).toContain('unterbrochen');
    await s.runSync('discovery');
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.failures).toBe(0);
    expect(s.state.syncLease).toBeUndefined();
    expect(s.read).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh failure count if the adapter fails after legacy recovery', async () => {
    const s = await setup({
      backoffUntil: Date.parse('2026-10-28T10:44:00Z'),
      failures: 10,
    });
    s.read.mockRejectedValueOnce(new Error('ILIAS nicht erreichbar'));
    await expect(s.runSync('discovery')).rejects.toThrow(
      'ILIAS nicht erreichbar',
    );
    expect(s.state.failures).toBe(1);
    expect(s.state.backoffUntil).toBe(Date.now() + 120000);
    expect(s.state.backoffKind).toBe('scan-failure');
    expect(s.state.backoffCause).toBe('ILIAS nicht erreichbar');
    expect(s.state.syncLease).toBeUndefined();
  });

  it('does not turn the one-minute manual interval into exponential backoff', async () => {
    const s = await setup();
    s.state.lastAttempt = Date.now() - 10000;
    for (let i = 0; i < 2; i++)
      await expect(s.runSync('discovery')).rejects.toThrow('eine Minute');
    expect(s.state.backoffUntil).toBeUndefined();
    expect(s.state.failures).toBeUndefined();
    expect(s.read).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50000);
    await s.runSync('discovery');
    expect(s.read).toHaveBeenCalledTimes(1);
  });

  it('allows immediate recovery after granting missing ILIAS access', async () => {
    const s = await setup();
    s.permission.mockResolvedValueOnce(false);
    await expect(s.runSync('discovery')).rejects.toThrow('ILIAS-Zugriff');
    expect(s.state.backoffUntil).toBeUndefined();
    expect(s.state.lastAttempt).toBeUndefined();
    await s.runSync('discovery');
    expect(s.state.failures).toBe(0);
  });

  it('does not assign an ILIAS pause to a website authentication failure', async () => {
    const s = await setup();
    s.fetch.mockResolvedValueOnce(
      Response.json({ error: 'Verbindung abgelaufen' }, { status: 401 }),
    );
    await expect(s.runSync('discovery')).rejects.toThrow(
      'Verbindung abgelaufen',
    );
    expect(s.state.backoffUntil).toBeUndefined();
    expect(s.read).not.toHaveBeenCalled();
    await s.runSync('discovery');
    expect(s.state.failures).toBe(0);
  });

  it('backs off a real adapter failure once, then recovers after the fixed deadline', async () => {
    const s = await setup();
    s.read.mockRejectedValueOnce(new Error('ILIAS nicht erreichbar'));
    await expect(s.runSync('discovery')).rejects.toThrow(
      'ILIAS nicht erreichbar',
    );
    const until = Date.now() + 120000;
    expect(s.state.backoffUntil).toBe(until);
    expect(s.state.failures).toBe(1);
    expect(s.state.syncLease).toBeUndefined();
    await expect(s.runSync('discovery', true)).resolves.toBeUndefined();
    expect(s.state.backoffUntil).toBe(until);
    expect(s.state.failures).toBe(1);
    vi.advanceTimersByTime(120000);
    await s.runSync('discovery');
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.failures).toBe(0);
  });

  it('preserves an explicit KIT rate-limit pause even if the backend upload fails', async () => {
    const s = await setup();
    const until = Date.now() + 900000;
    s.scan.backoffUntil = until;
    s.fetch
      .mockResolvedValueOnce(
        Response.json({
          accountId,
          settings: {
            automatic: true,
            interval_minutes: 360,
            rules: [],
            notifications: DEFAULT_NOTIFICATION_PREFERENCES,
          },
          courses: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: 'Backend unavailable' }, { status: 503 }),
      );
    await expect(s.runSync('discovery')).rejects.toThrow('Backend unavailable');
    expect(s.state.backoffUntil).toBe(until);
    expect(s.state.failures).toBeUndefined();
    await expect(s.runSync('discovery')).rejects.toThrow('HTTP 429/503');
    expect(s.state.backoffUntil).toBe(until);
  });

  it('protects a live sync and reset while reporting its actual running state', async () => {
    const s = await setup();
    let release!: (result: unknown) => void;
    s.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = s.runSync('discovery');
    await vi.waitFor(() => expect(s.read).toHaveBeenCalledTimes(1));
    expect((await s.syncState()).running).toBe(true);
    const lease = structuredClone(s.state.syncLease);
    await expect(s.runSync('discovery')).rejects.toThrow('Eine Prüfung läuft');
    await expect(s.resetLocalRetryPause()).rejects.toThrow(
      'Eine Prüfung läuft',
    );
    expect(s.state.syncLease).toEqual(lease);
    expect(s.state.failures).toBeUndefined();
    expect(s.state.backoffUntil).toBeUndefined();
    release(s.scan);
    await first;
    expect((await s.syncState()).running).toBe(false);
    expect(s.state.syncLease).toBeUndefined();
  });

  it('identifies a legacy 17-hour pause as unknown and resets it without deleting pairing or imported data', async () => {
    const s = await setup({
      failures: 10,
      pending: { documents: ['retained'] },
      pageCache: { retained: true },
      cursor: 3,
    });
    s.state.backoffUntil = Date.now() + 61005000;
    s.state.lastAttempt = Date.now();
    const status = await s.currentSyncStatus();
    expect(status).toContain('Ursache unbekannt');
    expect(status).toContain(
      'Manuelles Synchronisieren setzt diese Pause zurück',
    );
    expect(status).not.toContain('Erneut ab');
    await s.resetLocalRetryPause();
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.failures).toBe(0);
    expect(s.state.pending).toEqual({ documents: ['retained'] });
    expect(s.state.pageCache).toEqual({ retained: true });
    expect(s.state.connectionToken).toBe('test-connection');
    expect(s.state.cursor).toBe(3);
    expect(s.fetch).not.toHaveBeenCalled();
    // Resetting a local error cannot bypass normal request spacing.
    await expect(s.runSync('discovery')).rejects.toThrow('eine Minute');
    vi.advanceTimersByTime(60000);
    await s.runSync('discovery');
    expect(s.read).toHaveBeenCalledTimes(1);
  });

  it('caps actual local scan-failure backoff at five minutes and records the cause', async () => {
    const s = await setup({ failures: 10 });
    s.read.mockRejectedValueOnce(new Error('ILIAS-Adapter fehlt'));
    await expect(s.runSync('discovery')).rejects.toThrow('ILIAS-Adapter fehlt');
    expect(s.state.backoffUntil).toBe(Date.now() + 300000);
    expect(s.state.backoffKind).toBe('scan-failure');
    expect(await s.currentSyncStatus()).toContain('ILIAS-Adapter fehlt');
    await s.resetLocalRetryPause();
    expect(s.state.failures).toBe(0);
    expect(s.state.backoffUntil).toBe(0);
  });

  it('cannot reset a known server-response pause even when it is much longer than the local cap', async () => {
    const s = await setup();
    const until = Date.now() + 18 * 3600000;
    s.scan.backoffUntil = until;
    await s.runSync('discovery');
    expect(s.state.backoffKind).toBe('server-response');
    expect(await s.currentSyncStatus()).toContain('HTTP 429/503');
    await expect(s.resetLocalRetryPause()).rejects.toThrow('HTTP 429/503');
    expect(s.state.backoffUntil).toBe(until);
    await expect(s.runSync('discovery')).rejects.toThrow('HTTP 429/503');
    expect(s.state.backoffUntil).toBe(until);
  });

  it('clears an interrupted lease when explicitly resetting a local pause', async () => {
    const s = await setup({
      syncLease: { id: 'other', until: Date.parse('2026-10-28T10:05:00Z') },
    });
    await s.resetLocalRetryPause();
    expect(s.state.syncLease).toBeUndefined();
    expect(s.state.backoffUntil).toBe(0);
  });

  it('allows a manual retry of a local failure after normal request spacing', async () => {
    const s = await setup({
      backoffKind: 'scan-failure',
      backoffUntil: Date.parse('2026-10-28T10:05:00Z'),
      backoffCause: 'ILIAS-Adapter fehlt',
      failures: 4,
    });
    expect(await s.currentSyncStatus()).toContain(
      'Manuelles Synchronisieren versucht es erneut',
    );
    await s.runSync('discovery');
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.failures).toBe(0);
    expect(s.read).toHaveBeenCalledTimes(1);
  });
});

async function dashboardSetup(initial: Record<string, unknown> = {}) {
  const s = await setup(initial);
  const course = {
    source_id: 'kit:crs:100',
    title: 'Analysis',
    url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
    course_id: null,
    selected: true,
    notify: false,
    available: true,
    last_seen_at: new Date().toISOString(),
  };
  const config = {
    accountId,
    settings: {
      automatic: true,
      interval_minutes: 360,
      rules: [],
      notifications: DEFAULT_NOTIFICATION_PREFERENCES,
    },
    courses: [course, { ...course, source_id: 'kit:crs:999' }],
  };
  s.scan.discovery.courses = [
    {
      id: course.source_id,
      title: course.title,
      url: course.url,
      type: 'crs',
      uploadedOn: null,
    },
  ];
  const material = {
    ...s.scan,
    batch: {
      ...s.scan.batch,
      courses: [
        {
          id: course.source_id,
          title: course.title,
          url: course.url,
          complete: true,
          warnings: [],
          documents: [
            {
              id: 'kit:file:1',
              title: 'Vorlesung 1.pdf',
              url: 'https://ilias.studium.kit.edu/goto.php/file/1',
              objectType: 'file',
              objectId: null,
              documentId: null,
              folderPath: [],
              format: 'pdf',
              description: '',
              uploadedOn: null,
              modifiedOn: null,
              detectedAt: new Date().toISOString(),
            },
          ],
        },
      ],
    },
  };
  s.read.mockImplementation(async (mode: string) =>
    mode === 'discovery' ? s.scan : material,
  );
  s.fetch.mockImplementation(async (url: string, init?: RequestInit) =>
    Response.json(
      url.endsWith('/sync')
        ? {
            revision: 1,
            events: [],
            documents: JSON.parse(String(init?.body)).courses.reduce(
              (n: number, c: { documents: unknown[] }) =>
                n + c.documents.length,
              0,
            ),
            acceptedCourseIds: JSON.parse(String(init?.body)).courses.map(
              (c: { id: string }) => c.id,
            ),
          }
        : url.endsWith('/discovery')
          ? { ok: true }
          : config,
    ),
  );
  return { ...s, config, material };
}
describe('single dashboard action', () => {
  it('shows the server retry time immediately when a course cannot be read during a pause', async () => {
    const s = await dashboardSetup();
    const until = Date.now() + 1800000;
    s.material.batch.courses = [];
    s.material.backoffUntil = until;
    s.material.complete = false;
    s.material.warnings = ['ILIAS bittet um eine Pause'];
    await expect(s.runSync('dashboard')).rejects.toThrow('HTTP 429/503');
    expect(s.state.syncStatus).toContain('Erneut ab');
    expect(s.state.backoffUntil).toBe(until);
    expect(s.state.backoffKind).toBe('server-response');
    expect(s.fetch.mock.calls.some(([url]) => url.endsWith('/sync'))).toBe(
      false,
    );
    expect(s.closeReader).toHaveBeenCalledTimes(1);
  });
  it('reads courses without an existing ILIAS tab and closes the helper reader', async () => {
    const s = await dashboardSetup();
    s.tabs.mockResolvedValue([]);
    await s.runSync('dashboard');
    expect(s.tabs).not.toHaveBeenCalled();
    expect(s.state.syncStatus).toContain('1 Material gelesen');
    expect(s.closeReader).toHaveBeenCalledTimes(1);
  });

  it('does not publish an empty inventory after a login failure and still closes the reader', async () => {
    const s = await dashboardSetup();
    s.scan.discovery.sourceFound = false;
    s.scan.discovery.courses = [];
    s.scan.complete = false;
    s.scan.warnings = ['ILIAS-Anmeldung erforderlich'];
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'ILIAS-Anmeldung erforderlich',
    );
    expect(
      s.fetch.mock.calls.some(
        ([url]) => url.endsWith('/discovery') || url.endsWith('/sync'),
      ),
    ).toBe(false);
    expect(s.closeReader).toHaveBeenCalledTimes(1);
  });
  it('recovers a 44-minute legacy pause and imports selected materials in the same click', async () => {
    const s = await dashboardSetup({
      backoffUntil: Date.parse('2026-10-28T10:44:00Z'),
      failures: 10,
    });
    await s.runSync('dashboard');
    expect(s.read).toHaveBeenCalledTimes(2);
    expect(
      s.fetch.mock.calls.filter(([u]) => u.endsWith('/sync')),
    ).toHaveLength(1);
    expect(s.state.syncStatus).toContain('1 Material gelesen');
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.failures).toBe(0);
  });

  it('discovers favorites and imports selected materials under one lease and cooldown check', async () => {
    const s = await dashboardSetup();
    await s.runSync('dashboard');
    expect(s.read).toHaveBeenCalledTimes(2);
    expect(s.read.mock.calls[0]![0]).toBe('discovery');
    expect(s.read.mock.calls[1]![0]).toBe('sync');
    expect(s.read.mock.calls[1]![1].map((c: IliasLink) => c.id)).toEqual([
      'kit:crs:100',
    ]);
    expect(
      s.fetch.mock.calls.filter(([u]) => u.endsWith('/api/integration')),
    ).toHaveLength(2);
    expect(
      s.fetch.mock.calls.filter(([u]) => u.endsWith('/sync')),
    ).toHaveLength(1);
    expect(s.state.syncStatus).toContain('1 Material gelesen');
    expect(s.state.syncLease).toBeUndefined();
    expect(s.state.lastAttempt).toBe(Date.now());
    expect(s.state.lastSuccess).toBe(Date.now());
  });
  it('rejects a discovery that the backend did not acknowledge', async () => {
    const s = await dashboardSetup();
    s.config.courses = [];
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'Favoriten noch nicht in der Cloud bestätigt',
    );
    expect(s.fetch.mock.calls.some(([u]) => u.endsWith('/sync'))).toBe(false);
    expect(s.read).toHaveBeenCalledTimes(1);
    expect(s.state.backoffUntil).toBe(0);
    expect(s.state.lastSuccess).toBeUndefined();
  });
  it('reports unreadable course pages without publishing an empty successful import', async () => {
    const s = await dashboardSetup();
    s.material.batch.courses = [];
    s.material.warnings = ['Kursseite nicht gelesen'];
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'Keine Kursseiten gelesen',
    );
    expect(s.fetch.mock.calls.some(([u]) => u.endsWith('/sync'))).toBe(false);
    expect(s.state.lastSuccess).toBeUndefined();
  });
  it('keeps partial discovery warnings visible after importing the available material', async () => {
    const s = await dashboardSetup();
    s.scan.complete = false;
    s.scan.warnings.push('Eine Favoritenseite fehlt.');
    await s.runSync('dashboard');
    expect(s.state.syncStatus).toContain('Eine Favoritenseite fehlt.');
    expect(s.state.lastSuccess).toBeNull();
  });
  it('reads favourites before any material sync and retains data when none are recognized', async () => {
    const s = await setup();
    await expect(s.runSync('sync')).rejects.toThrow(
      'Keine Favoriten-Kurse erkannt',
    );
    expect(s.read).toHaveBeenCalledTimes(1);
    expect(s.state.lastSuccess).toBeUndefined();
  });
});

async function monitorSetup(initial: Record<string, unknown> = {}) {
  const s = await dashboardSetup(initial);
  const normal = s.fetch.getMockImplementation()!;
  s.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/file-checks')) {
      if (init?.method === 'POST') {
        const request = JSON.parse(String(init.body));
        return Response.json({
          requestId: request.requestId,
          revision: request.baseRevision + Number(request.complete),
          baseline: request.complete,
          files: request.entries.filter(
            (e: { type: string }) => e.type === 'file',
          ).length,
          added: 0,
          complete: request.complete,
          events: [],
        });
      }
      return Response.json({ courses: [] });
    }
    return normal(url, init);
  });
  return s;
}
async function monitored(
  s: Awaited<ReturnType<typeof monitorSetup>>,
  automatic = true,
) {
  const promise = s.runFileCheck(automatic);
  await vi.advanceTimersByTimeAsync(2000);
  await promise;
}
describe('daily file monitoring without AI', () => {
  it('keeps permission failures due and recovers when access is granted', async () => {
    const s = await monitorSetup();
    s.permission.mockResolvedValueOnce(false);
    await expect(s.runFileCheck(true)).rejects.toThrow('ILIAS-Zugriff');
    expect(s.state.lastAttempt).toBeUndefined();
    await monitored(s);
    expect(s.state.lastFileCheckSuccess).toBe(Date.now());
    expect(s.beginAI).not.toHaveBeenCalled();
  });
  it('checks once per 24 hours while manual AI sync remains available', async () => {
    const s = await monitorSetup();
    await monitored(s);
    expect(s.rawRead).toHaveBeenCalledTimes(1);
    expect(s.beginAI).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3600000);
    await s.runFileCheck(true);
    expect(s.rawRead).toHaveBeenCalledTimes(1);
    await s.runSync('dashboard');
    expect(s.beginAI).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(23 * 3600000);
    await monitored(s);
    expect(s.rawRead).toHaveBeenCalledTimes(2);
    expect(s.beginAI).toHaveBeenCalledTimes(1);
    expect(s.drainAI).not.toHaveBeenCalled();
  });
  it('honors the same request spacing as manual sync', async () => {
    const s = await monitorSetup();
    await s.runSync('dashboard');
    await s.runFileCheck(true);
    expect(s.rawRead).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60000);
    await monitored(s);
    expect(s.rawRead).toHaveBeenCalledTimes(1);
  });
  it('preserves opt-outs and migrates existing daily opt-ins to monitoring', async () => {
    const s = await monitorSetup({ dailySyncEnabled: false });
    await s.runSync('dashboard', true);
    expect(s.fetch).not.toHaveBeenCalled();
    await s.enableDailySync();
    expect(s.createAlarm).toHaveBeenCalledWith('ilias-files', {
      periodInMinutes: 60,
    });
    await monitored(s);
    expect(s.state.dailySyncEnabled).toBe(true);
    expect(s.beginAI).not.toHaveBeenCalled();
    await s.disableDailySync();
    expect(s.state.dailySyncEnabled).toBe(false);
  });
  it('leaves failed pages queued and resumes after a worker interruption', async () => {
    const s = await monitorSetup();
    s.rawRead.mockRejectedValueOnce(new Error('Verbindung unterbrochen'));
    await monitored(s);
    expect(s.state.lastFileCheckSuccess).toBeUndefined();
    expect(s.state.fileCheckWork).toMatchObject({
      'kit:crs:100': {
        checkpoint: { queue: [{ url: s.config.courses[0]!.url }] },
      },
    });
    // A failed manual inventory must remain due even if an earlier full check was recent.
    s.state.lastFileCheckSuccess = Date.now();
    vi.advanceTimersByTime(3600000);
    await monitored(s);
    expect(s.state.fileCheckWork).toEqual({});
    expect(s.state.lastFileCheckSuccess).toBe(Date.now());
  });
  it('journals interrupted uploads and retries the same ID without model inference or another page read', async () => {
    const s = await monitorSetup();
    const normal = s.fetch.getMockImplementation()!;
    let offline = true;
    s.fetch.mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith('/file-checks') && init?.method === 'POST' && offline
        ? Response.json({ error: 'offline' }, { status: 503 })
        : normal(url, init),
    );
    const task = s.runFileCheck();
    const rejected = expect(task).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(2000);
    await rejected;
    const queued = structuredClone(s.state.fileCheckUploads) as {
      requestId: string;
    }[];
    expect(queued).toHaveLength(1);
    offline = false;
    await s.flushFileCheckUploads(accountId);
    expect(s.state.fileCheckUploads).toEqual([]);
    expect(s.rawRead).toHaveBeenCalledTimes(1);
    expect(s.beginAI).not.toHaveBeenCalled();
    expect(
      s.fetch.mock.calls
        .filter(
          ([u, init]) => u.endsWith('/file-checks') && init?.method === 'POST',
        )
        .map(([, init]) => JSON.parse(String(init?.body)).requestId),
    ).toEqual([queued[0]!.requestId, queued[0]!.requestId]);
  });
  it('routes legacy alarms to file monitoring and never calls AI on upload alarms', async () => {
    const s = await monitorSetup();
    const alarm = s.alarmListener.mock.calls[0]![0] as (alarm: {
      name: string;
    }) => void;
    alarm({ name: 'ilias-sync' });
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(s.state.lastFileCheckSuccess).toBeDefined());
    alarm({ name: 'ilias-upload' });
    await vi.advanceTimersByTimeAsync(1);
    expect(s.beginAI).not.toHaveBeenCalled();
    expect(s.drainAI).not.toHaveBeenCalled();
    expect(s.read.mock.calls.every(([mode]) => mode === 'discovery')).toBe(
      true,
    );
  });
  it('makes no automatic ILIAS checks while they are paused, but keeps manual checks', async () => {
    checksPaused = true;
    const s = await monitorSetup();
    const alarm = s.alarmListener.mock.calls[0]![0] as (alarm: {
      name: string;
    }) => void;
    alarm({ name: 'ilias-files' });
    alarm({ name: 'ilias-sync' });
    // Browser start and extension updates clear the hourly alarm.
    // onInstalled/onStartup listeners take no arguments (unlike clicks).
    for (const [listener] of s.listen.addListener.mock.calls)
      if ((listener as () => void).length === 0) (listener as () => void)();
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.read).not.toHaveBeenCalled();
    expect(s.clearAlarm).toHaveBeenCalledWith('ilias-files');
    expect(s.createAlarm).not.toHaveBeenCalledWith('ilias-files', {
      periodInMinutes: 60,
    });
    await expect(s.runFileCheck(true)).resolves.toBeUndefined();
    expect(s.read).not.toHaveBeenCalled();
    await expect(s.enableDailySync()).rejects.toThrow('pausiert');
    const manual = s.runFileCheck();
    await vi.advanceTimersByTimeAsync(2000);
    await manual;
    expect(s.read).toHaveBeenCalled();
  });
  it('prevents manual sync and file scans from sharing an active helper tab', async () => {
    const s = await monitorSetup();
    const task = s.runFileCheck();
    await vi.waitFor(() => expect(s.read).toHaveBeenCalledTimes(1));
    await expect(s.runSync('dashboard')).rejects.toThrow('Eine Prüfung läuft');
    await vi.advanceTimersByTimeAsync(2000);
    await task;
  });
});

describe('durable acknowledged uploads', () => {
  it('retains an interrupted upload and retries its request ID without rereading ILIAS', async () => {
    const s = await dashboardSetup();
    const normal = s.fetch.getMockImplementation()!;
    let fail = true;
    s.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/sync') && fail)
        return Response.json({ error: 'offline' }, { status: 503 });
      return normal(url, init);
    });
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'Upload wird automatisch',
    );
    const queued = structuredClone(s.state.pendingUploads) as {
      requestId: string;
      accountId: string;
    }[];
    expect(queued).toHaveLength(1);
    expect(s.state.lastAutomaticSuccess).toBeUndefined();
    fail = false;
    await s.flushPendingUploads(accountId);
    expect(s.state.pendingUploads).toEqual([]);
    expect(s.read).toHaveBeenCalledTimes(2);
    const uploads = s.fetch.mock.calls.filter(([url]) => url.endsWith('/sync'));
    expect(
      uploads.map(([, init]) => JSON.parse(String(init?.body)).requestId),
    ).toEqual([queued[0]!.requestId, queued[0]!.requestId]);
  });
  it('keeps courses that are read while an earlier upload is being finished', async () => {
    const s = await dashboardSetup();
    const normal = s.fetch.getMockImplementation()!;
    let fail = true;
    s.fetch.mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith('/sync') && fail
        ? Response.json({ error: 'offline' }, { status: 503 })
        : normal(url, init),
    );
    await expect(s.runSync('dashboard')).rejects.toThrow();
    const [first] = structuredClone(s.state.pendingUploads) as object[];
    const second = { ...first, requestId: crypto.randomUUID() };
    fail = false;
    // The next courses arrive between the answer and the tidying up after it.
    s.enqueueAI.mockImplementationOnce(async () => {
      s.state.pendingUploads = [
        ...(s.state.pendingUploads as object[]),
        second,
      ];
    });
    await s.flushPendingUploads(accountId);
    const sent = s.fetch.mock.calls
      .filter(([url]) => url.endsWith('/sync'))
      .map(([, init]) => JSON.parse(String(init?.body)).requestId);
    expect(sent).toContain(second.requestId);
    expect(s.state.pendingUploads).toEqual([]);
  });
  it('does not report success if the cloud acknowledges fewer documents', async () => {
    const s = await dashboardSetup();
    const normal = s.fetch.getMockImplementation()!;
    s.fetch.mockImplementation(async (url: string, init?: RequestInit) =>
      url.endsWith('/sync')
        ? Response.json({
            revision: 1,
            events: [],
            documents: 0,
            acceptedCourseIds: ['kit:crs:100'],
          })
        : normal(url, init),
    );
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'Upload wird automatisch',
    );
    expect(s.state.pendingUploads).toHaveLength(1);
    expect(s.state.lastSuccess).toBeUndefined();
  });
  it('reads all available favourites even when the legacy selected flag is false', async () => {
    const s = await dashboardSetup();
    s.config.courses[0]!.selected = false;
    await s.runSync('dashboard');
    expect(s.read.mock.calls[1]![1]).toHaveLength(1);
    expect(s.state.syncStatus).toContain('In Back on Track gespeichert');
  });
});
