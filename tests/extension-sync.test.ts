import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../packages/domain/src/index';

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
    warnings: [],
    cache: {},
    backoffUntil: null as number | null,
    discovery: { coverage: 'memberships', courses: [] },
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
