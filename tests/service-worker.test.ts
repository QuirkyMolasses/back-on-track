import { describe, it, expect, vi, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
async function setup() {
  const callbacks: Record<string, (event: unknown) => void> = {};
  const showNotification = vi.fn().mockResolvedValue(undefined),
    openWindow = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('self', {
    location: { origin: 'https://app.example' },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(), openWindow },
    registration: { showNotification },
    addEventListener: (name: string, callback: (event: unknown) => void) => {
      callbacks[name] = callback;
    },
  });
  const module = await import('../apps/web/src/service-worker');
  return { callbacks, showNotification, openWindow, ...module };
}
describe('PWA push service worker', () => {
  it('validates click targets and rejects arbitrary or script URLs', async () => {
    const { safePushPayload } = await setup();
    const payload = {
      version: 1,
      eventId: crypto.randomUUID(),
      title: 'Title',
      body: 'Body',
      url: 'javascript:alert(1)',
    };
    expect(safePushPayload(payload, 'https://app.example')).toBeNull();
    expect(
      safePushPayload(
        { ...payload, url: 'https://evil.test/' },
        'https://app.example',
      ),
    ).toBeNull();
    expect(
      safePushPayload(
        { ...payload, url: 'https://ilias.studium.kit.edu/goto.php/file/1' },
        'https://app.example',
      ),
    ).not.toBeNull();
  });
  it('persists event deduplication across push events and handles notification clicks', async () => {
    const s = await setup();
    const payload = {
      version: 1,
      eventId: crypto.randomUUID(),
      title: 'Back on Track',
      body: 'New material',
      url: 'https://ilias.studium.kit.edu/goto.php/file/1',
    };
    async function push() {
      let promise: Promise<unknown> | undefined;
      s.callbacks.push!({
        data: { json: () => payload },
        waitUntil: (p: Promise<unknown>) => {
          promise = p;
        },
      });
      await promise;
    }
    await push();
    await push();
    expect(s.showNotification).toHaveBeenCalledTimes(1);
    let clicked: Promise<unknown> | undefined;
    s.callbacks.notificationclick!({
      notification: { close: vi.fn(), data: { url: payload.url } },
      waitUntil: (p: Promise<unknown>) => {
        clicked = p;
      },
    });
    await clicked;
    expect(s.openWindow).toHaveBeenCalledWith(payload.url);
  });
  it('accepts external course documents only with a matching source identity', async () => {
    const { safePushPayload } = await setup();
    const url = 'https://github.com/uni/course/blob/main/01.pdf';
    const payload = {
      version: 1,
      eventId: crypto.randomUUID(),
      title: 'Title',
      body: 'Body',
      url,
    };
    expect(safePushPayload(payload, 'https://app.example')).toBeNull();
    expect(
      safePushPayload(
        { ...payload, documentSourceId: 'web:' + url },
        'https://app.example',
      ),
    ).toMatchObject({ url });
    expect(
      safePushPayload(
        {
          ...payload,
          documentSourceId:
            'web:https://github.com/uni/course/blob/main/02.pdf',
        },
        'https://app.example',
      ),
    ).toBeNull();
    const privateUrl = 'https://github.com/uni/course?token=private';
    expect(
      safePushPayload(
        { ...payload, url: privateUrl, documentSourceId: 'web:' + privateUrl },
        'https://app.example',
      ),
    ).toBeNull();
  });
  it('does not intercept navigation or API fetches', async () => {
    const s = await setup();
    const respondWith = vi.fn();
    s.callbacks.fetch!({
      request: new Request('https://app.example/api/integration'),
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });
});
