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
  vi.doMock('../apps/extension/src/sync', () => ({ runSync }));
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
  return { runSync, handlers, id };
}
const request = () => ({
  kind: 'back-on-track/popup-sync',
  version: 2,
  nonce: crypto.randomUUID(),
  mode: 'dashboard',
  tabId: 1,
});
describe('popup-to-background import boundary', () => {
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
});
