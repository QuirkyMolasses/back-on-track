// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest';
vi.mock('../apps/web/src/persistence', () => ({
  cloud: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: {
          session: {
            access_token: 'fixture-token',
            user: { id: '00000000-0000-4000-8000-000000000001' },
          },
        },
        error: null,
      }),
    },
  },
}));
import { enablePush, pushSupport } from '../apps/web/src/push';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function browser() {
  const fresh = {
    toJSON: () => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/fixture',
      keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
    }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  };
  const subscribe = vi.fn().mockResolvedValue(fresh);
  const registration = {
    pushManager: {
      getSubscription: vi.fn().mockResolvedValue(null),
      subscribe,
    },
  };
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register: vi.fn().mockResolvedValue(registration),
      ready: Promise.resolve(registration),
    },
  });
  Object.defineProperty(navigator, 'platform', {
    configurable: true,
    value: 'Linux',
  });
  Object.defineProperty(navigator, 'maxTouchPoints', {
    configurable: true,
    value: 0,
  });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PushManager', function () {});
  window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  const permission = vi.fn().mockResolvedValue('granted');
  vi.stubGlobal('Notification', { requestPermission: permission });
  const fetcher = vi.fn().mockImplementation(async (url: string) =>
    url === '/api/config'
      ? new Response(JSON.stringify({ vapidPublicKey: 'B'.repeat(87) }), {
          headers: { 'Content-Type': 'application/json' },
        })
      : new Response(
          JSON.stringify({ id: '00000000-0000-4000-8000-000000000001' }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
  );
  vi.stubGlobal('fetch', fetcher);
  return { fresh, subscribe, registration, permission, fetcher };
}
describe('phone subscription UX', () => {
  it('requests permission from the explicit action and saves the push subscription to the authenticated backend', async () => {
    const b = browser();
    await enablePush('Phone');
    expect(b.permission).toHaveBeenCalledTimes(1);
    expect(b.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    expect(b.fetcher).toHaveBeenCalledWith(
      '/api/devices',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer fixture-token',
        }),
      }),
    );
    expect(localStorage.getItem('bot:push-device-id')).toBeTruthy();
  });
  it('handles denied permission without creating a subscription', async () => {
    const b = browser();
    b.permission.mockResolvedValue('denied');
    await expect(enablePush('Phone')).rejects.toThrow('nicht erlaubt');
    expect(b.subscribe).not.toHaveBeenCalled();
  });
  it('rolls back a new browser subscription if server registration fails', async () => {
    const b = browser();
    b.fetcher.mockImplementation(async (url: string) =>
      url === '/api/config'
        ? new Response(JSON.stringify({ vapidPublicKey: 'B'.repeat(87) }), {
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(JSON.stringify({ error: 'Backend unavailable' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          }),
    );
    await expect(enablePush('Phone')).rejects.toThrow('Backend unavailable');
    expect(b.fresh.unsubscribe).toHaveBeenCalledTimes(1);
  });
  it('provides Home Screen instructions on iPhone before trying to subscribe', async () => {
    const b = browser();
    Object.defineProperty(navigator, 'platform', {
      configurable: true,
      value: 'MacIntel',
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });
    expect(pushSupport().needsHomeScreen).toBe(true);
    await expect(enablePush('iPhone')).rejects.toThrow('Home-Bildschirm');
    expect(b.permission).not.toHaveBeenCalled();
  });
});
