import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type SyncBatch,
} from '../packages/domain/src/index';
import type { IliasLink } from '../packages/ilias/src/index';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup(initial: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-28T10:00:00Z'));
  const state: Record<string, unknown> = {
    connectionToken: 'test-connection',
    ...initial,
  };
  const fetch = vi.fn().mockImplementation(async () =>
    Response.json({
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
  const execute = vi.fn().mockResolvedValue([{ result: scan }]);
  const listen = { addListener: vi.fn() };
  vi.stubGlobal('__APP_ORIGIN__', 'https://example.com');
  vi.stubGlobal('fetch', fetch);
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
    permissions: { contains: vi.fn().mockResolvedValue(true) },
    tabs: { query: tabs },
    scripting: { executeScript: execute },
    alarms: { onAlarm: listen },
    runtime: { onInstalled: listen, onStartup: listen },
    notifications: { onClicked: listen },
  });
  const { runSync, resetLocalRetryPause, currentSyncStatus } =
    await import('../apps/extension/src/sync');
  return {
    runSync,
    resetLocalRetryPause,
    currentSyncStatus,
    state,
    fetch,
    tabs,
    execute,
    scan,
  };
}

describe('extension synchronization pauses', () => {
  it('keeps an active pause fixed across repeated clicks and shows the retry time', async () => {
    const until = Date.parse('2026-10-28T10:15:00Z');
    const s = await setup({ backoffUntil: until, failures: 2 });
    for (let i = 0; i < 3; i++) {
      await expect(s.runSync('discovery')).rejects.toThrow('Erneut ab');
      expect(s.state.backoffUntil).toBe(until);
      expect(s.state.failures).toBe(2);
      vi.advanceTimersByTime(1000);
    }
    expect(s.fetch).not.toHaveBeenCalled();
    expect(s.execute).not.toHaveBeenCalled();
  });

  it('does not turn the one-minute manual interval into exponential backoff', async () => {
    const s = await setup();
    s.state.lastAttempt = Date.now() - 10000;
    for (let i = 0; i < 2; i++)
      await expect(s.runSync('discovery')).rejects.toThrow('eine Minute');
    expect(s.state.backoffUntil).toBeUndefined();
    expect(s.state.failures).toBeUndefined();
    expect(s.execute).not.toHaveBeenCalled();
    vi.advanceTimersByTime(50000);
    await s.runSync('discovery');
    expect(s.execute).toHaveBeenCalledTimes(2);
  });

  it('allows immediate recovery after opening a missing ILIAS tab', async () => {
    const s = await setup();
    s.tabs.mockResolvedValueOnce([]);
    await expect(s.runSync('discovery')).rejects.toThrow('ILIAS-Registerkarte');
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
    expect(s.execute).not.toHaveBeenCalled();
    await s.runSync('discovery');
    expect(s.state.failures).toBe(0);
  });

  it('backs off a real adapter failure once, then recovers after the fixed deadline', async () => {
    const s = await setup();
    s.execute.mockRejectedValueOnce(new Error('ILIAS nicht erreichbar'));
    await expect(s.runSync('discovery')).rejects.toThrow(
      'ILIAS nicht erreichbar',
    );
    const until = Date.now() + 120000;
    expect(s.state.backoffUntil).toBe(until);
    expect(s.state.failures).toBe(1);
    expect(s.state.syncLease).toBeUndefined();
    await expect(s.runSync('discovery')).rejects.toThrow('Lokale Fehlerpause');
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

  it('does not penalize or remove a lease held by another running scan', async () => {
    const lease = { id: 'other', until: Date.parse('2026-10-28T10:05:00Z') };
    const s = await setup({ syncLease: lease });
    await expect(s.runSync('discovery')).rejects.toThrow('Eine Prüfung läuft');
    expect(s.state.syncLease).toEqual(lease);
    expect(s.state.failures).toBeUndefined();
    expect(s.state.backoffUntil).toBeUndefined();
    expect(s.fetch).not.toHaveBeenCalled();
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
    expect(status).toContain('16 Std. 57 Min.');
    expect(status).not.toContain('61005');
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
    expect(s.execute).toHaveBeenCalledTimes(2);
  });

  it('caps actual local scan-failure backoff at five minutes and records the cause', async () => {
    const s = await setup({ failures: 10 });
    s.execute.mockRejectedValueOnce(new Error('ILIAS-Adapter fehlt'));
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

  it('does not reset a local pause while another scan holds a lease', async () => {
    const s = await setup({
      syncLease: { id: 'other', until: Date.parse('2026-10-28T10:05:00Z') },
    });
    await expect(s.resetLocalRetryPause()).rejects.toThrow(
      'Eine Prüfung läuft',
    );
    expect(s.state.syncLease).toHaveProperty('id', 'other');
  });
});

async function dashboardSetup() {
  const s = await setup();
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
  s.execute
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ result: s.scan }])
    .mockResolvedValueOnce([{ result: material }]);
  s.fetch.mockImplementation(async (url: string) =>
    Response.json(
      url.endsWith('/sync')
        ? { revision: 1, events: [], documents: 1 }
        : url.endsWith('/discovery')
          ? { ok: true }
          : config,
    ),
  );
  return { ...s, config, material };
}
describe('single dashboard action', () => {
  it('discovers favorites and imports selected materials under one lease and cooldown check', async () => {
    const s = await dashboardSetup();
    await s.runSync('dashboard');
    expect(s.execute).toHaveBeenCalledTimes(3);
    expect(s.execute.mock.calls[1]![0].args[0]).toBe('discovery');
    expect(s.execute.mock.calls[2]![0].args[0]).toBe('sync');
    expect(
      s.execute.mock.calls[2]![0].args[1].map((c: IliasLink) => c.id),
    ).toEqual(['kit:crs:100']);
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
  it('reports required initial course selection instead of claiming an empty sync succeeded', async () => {
    const s = await dashboardSetup();
    s.config.courses = [];
    await expect(s.runSync('dashboard')).rejects.toThrow(
      'einmalig unter Import & Backup',
    );
    expect(s.fetch.mock.calls.some(([u]) => u.endsWith('/sync'))).toBe(false);
    expect(s.execute).toHaveBeenCalledTimes(2);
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
  it('rejects unconfigured ordinary sync before starting an ILIAS scan', async () => {
    const s = await setup();
    await expect(s.runSync('sync')).rejects.toThrow(
      'Kurse zur Synchronisation auswählen',
    );
    expect(s.execute).not.toHaveBeenCalled();
    expect(s.state.lastAttempt).toBeUndefined();
  });
});
