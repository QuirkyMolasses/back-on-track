import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  respond: (value: unknown) => void,
) => boolean | undefined;
afterEach(() => {
  vi.doUnmock('../apps/extension/src/sync');
  vi.resetModules();
  vi.unstubAllGlobals();
});
async function setup() {
  const runSync = vi.fn().mockResolvedValue(undefined);
  const syncState = vi
    .fn()
    .mockResolvedValue({ running: false, message: 'Bereit' });
  const resetLocalRetryPause = vi.fn().mockResolvedValue(undefined);
  const enableDailySync = vi.fn().mockResolvedValue(undefined);
  const disableDailySync = vi.fn().mockResolvedValue(undefined);
  const runFileCheck = vi.fn().mockResolvedValue(undefined);
  const liveFileDetails = vi.fn().mockResolvedValue(null);
  vi.doMock('../apps/extension/src/sync', () => ({
    runSync,
    connectionConfig: vi
      .fn()
      .mockResolvedValue({ accountId: '00000000-0000-4000-8000-000000000001' }),
    syncState,
    resetLocalRetryPause,
    enableDailySync,
    disableDailySync,
    runFileCheck,
    liveFileDetails,
  }));
  const id = 'a'.repeat(32),
    handlers: { internal?: Listener; external?: Listener } = {};
  vi.stubGlobal('__APP_ORIGIN__', 'https://app.example');
  vi.stubGlobal('chrome', {
    runtime: {
      id,
      getURL: (path: string) => `chrome-extension://${id}/${path}`,
      onMessage: {
        addListener: (fn: Listener) => {
          handlers.internal = fn;
        },
      },
      onMessageExternal: {
        addListener: (fn: Listener) => {
          handlers.external = fn;
        },
      },
    },
  });
  await import('../apps/extension/src/background');
  return {
    runSync,
    syncState,
    resetLocalRetryPause,
    enableDailySync,
    handlers,
    disableDailySync,
    id,
    runFileCheck,
    liveFileDetails,
  };
}
const request = () => ({
  kind: 'back-on-track/popup-sync',
  version: 2,
  nonce: crypto.randomUUID(),
  mode: 'dashboard',
  tabId: 1,
});
describe('popup-to-background import boundary', () => {
  it('exposes live file details only after validating the paired account', async () => {
    const s = await setup();
    const request = {
      kind: 'back-on-track/file-check-details',
      version: 2,
      nonce: crypto.randomUUID(),
      accountId: '00000000-0000-4000-8000-000000000001',
      courseSourceId: 'kit:crs:100',
    };
    const sender = {
      origin: 'https://app.example',
      url: 'https://app.example/',
    };
    const respond = vi.fn();
    s.handlers.external!(request, sender, respond);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(s.liveFileDetails).toHaveBeenCalledWith(
      request.accountId,
      request.courseSourceId,
    );
    expect(respond.mock.calls[0]![0]).toMatchObject({
      ok: true,
      fileDetails: null,
    });
    s.liveFileDetails.mockClear();
    const rejected = vi.fn();
    s.handlers.external!(
      { ...request, accountId: '00000000-0000-4000-8000-000000000002' },
      sender,
      rejected,
    );
    await vi.waitFor(() => expect(rejected).toHaveBeenCalled());
    expect(s.liveFileDetails).not.toHaveBeenCalled();
    expect(rejected.mock.calls[0]![0]).toMatchObject({ ok: false });
  });
  it('routes an account-matched website file check and returns a schema-valid live status', async () => {
    const s = await setup(),
      respond = vi.fn();
    const command = {
      kind: 'back-on-track/check-files',
      version: 2,
      nonce: crypto.randomUUID(),
      accountId: '00000000-0000-4000-8000-000000000001',
    };
    expect(
      s.handlers.external!(
        command,
        { origin: 'https://app.example', url: 'https://app.example/' },
        respond,
      ),
    ).toBe(true);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(s.runFileCheck).toHaveBeenCalledTimes(1);
    expect(s.runSync).not.toHaveBeenCalled();
    const { extensionCommandResponseSchema } =
      await import('../packages/domain/src/index');
    expect(
      extensionCommandResponseSchema.parse(respond.mock.calls[0]![0]),
    ).toMatchObject({ ok: true, running: false, message: 'Bereit' });
  });
  it('runs a validated popup action in the background and correlates the response', async () => {
    const s = await setup(),
      respond = vi.fn(),
      message = request();
    expect(
      s.handlers.internal!(
        message,
        { id: s.id, url: `chrome-extension://${s.id}/popup.html` },
        respond,
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith({
        version: 2,
        nonce: message.nonce,
        ok: true,
      }),
    );
    expect(s.runSync).toHaveBeenCalledWith('dashboard', false, 1);
  });
  it('rejects content-script, foreign-extension and externally routed dashboard actions', async () => {
    const s = await setup(),
      respond = vi.fn(),
      message = request();
    expect(
      s.handlers.internal!(
        message,
        { id: s.id, url: 'https://ilias.studium.kit.edu/' },
        respond,
      ),
    ).toBe(false);
    expect(
      s.handlers.internal!(
        message,
        { id: 'b'.repeat(32), url: `chrome-extension://${s.id}/popup.html` },
        respond,
      ),
    ).toBe(false);
    expect(
      s.handlers.external!(
        message,
        { origin: 'https://app.example', url: 'https://app.example/' },
        respond,
      ),
    ).toBe(false);
    expect(s.runSync).not.toHaveBeenCalled();
  });
  it('rejects malformed requests and reports scan errors without losing the nonce', async () => {
    const s = await setup(),
      respond = vi.fn(),
      message = request();
    const sender = { id: s.id, url: `chrome-extension://${s.id}/popup.html` };
    expect(
      s.handlers.internal!({ ...message, tabId: -1 }, sender, respond),
    ).toBe(false);
    s.runSync.mockRejectedValueOnce(new Error('Dashboard öffnen'));
    s.handlers.internal!(message, sender, respond);
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith({
        version: 2,
        nonce: message.nonce,
        ok: false,
        error: 'Dashboard öffnen',
      }),
    );
  });

  it('lets the popup start sync without requiring an active ILIAS tab', async () => {
    const s = await setup(),
      respond = vi.fn();
    const message: Partial<ReturnType<typeof request>> = request();
    delete message.tabId;
    s.handlers.internal!(
      message,
      { id: s.id, url: `chrome-extension://${s.id}/popup.html` },
      respond,
    );
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(s.runSync).toHaveBeenCalledWith('dashboard', false, undefined);
  });

  it.each(['status', 'reset-pause', 'enable-daily', 'disable-daily'])(
    'authenticates and correlates popup control %s',
    async (action) => {
      const s = await setup(),
        respond = vi.fn();
      const message = {
        kind: 'back-on-track/popup-control',
        version: 2,
        nonce: crypto.randomUUID(),
        action,
      };
      expect(
        s.handlers.internal!(
          message,
          { id: s.id, url: 'https://ilias.studium.kit.edu/' },
          respond,
        ),
      ).toBe(false);
      expect(
        s.handlers.internal!(
          message,
          { id: 'b'.repeat(32), url: `chrome-extension://${s.id}/popup.html` },
          respond,
        ),
      ).toBe(false);
      expect(
        s.handlers.external!(
          message,
          { origin: 'https://app.example', url: 'https://app.example/' },
          respond,
        ),
      ).toBe(false);
      expect(s.syncState).not.toHaveBeenCalled();
      expect(
        s.handlers.internal!(
          message,
          { id: s.id, url: `chrome-extension://${s.id}/popup.html` },
          respond,
        ),
      ).toBe(true);
      await vi.waitFor(() =>
        expect(respond).toHaveBeenCalledWith({
          version: 2,
          nonce: message.nonce,
          ok: true,
          running: false,
          message: 'Bereit',
        }),
      );
      expect(s.resetLocalRetryPause).toHaveBeenCalledTimes(
        action === 'reset-pause' ? 1 : 0,
      );
      expect(s.enableDailySync).toHaveBeenCalledTimes(
        action === 'enable-daily' ? 1 : 0,
      );
      expect(s.disableDailySync).toHaveBeenCalledTimes(
        action === 'disable-daily' ? 1 : 0,
      );
    },
  );

  it('uses dashboard discovery and material import for website sync requests', async () => {
    const s = await setup(),
      respond = vi.fn();
    s.handlers.external!(
      {
        kind: 'back-on-track/run-sync',
        accountId: '00000000-0000-4000-8000-000000000001',
        version: 2,
        nonce: crypto.randomUUID(),
      },
      { origin: 'https://app.example', url: 'https://app.example/' },
      respond,
    );
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
    expect(s.runSync).toHaveBeenCalledWith('dashboard');
  });
});
