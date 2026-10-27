import { afterEach, describe, it, expect, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import { dispatchPush } from '../apps/worker/src/delivery';
import { base64url } from '../packages/push/src/index';
import type { Env } from '../apps/worker/src/env';
const userId = '00000000-0000-4000-8000-000000000001';
function env(): Env {
  return {
    ASSETS: { fetch: vi.fn().mockResolvedValue(new Response('website')) },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://database.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'server-fixture',
  };
}
const ctx = { waitUntil: vi.fn() };
function json(value: unknown, status = 200) {
  return new Response(value === null ? null : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('Workers API authorization and deployment boundary', () => {
  it('preserves existing static routing and rejects missing auth on private APIs', async () => {
    const e = env();
    expect(
      await (
        await worker.fetch(new Request('https://app.example/'), e, ctx)
      ).text(),
    ).toBe('website');
    expect(e.ASSETS.fetch).toHaveBeenCalledTimes(1);
    expect(
      (
        await worker.fetch(
          new Request('https://app.example/api/integration'),
          e,
          ctx,
        )
      ).status,
    ).toBe(401);
  });
  it('exposes only the public VAPID key and configuration flags', async () => {
    const e = {
      ...env(),
      VAPID_PUBLIC_KEY: 'public-vapid',
      VAPID_PRIVATE_KEY: 'secret-vapid',
      SOURCE_ENCRYPTION_KEY: 'secret-source',
    };
    const response = await worker.fetch(
      new Request('https://app.example/api/config'),
      e,
      ctx,
    );
    const text = await response.text();
    expect(text).toContain('public-vapid');
    expect(text).not.toContain('secret-');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
  it('rejects arbitrary website origins before database access', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const r = await worker.fetch(
      new Request('https://app.example/api/integration', {
        headers: {
          Origin: 'https://evil.example',
          Authorization: 'Bearer fixture',
        },
      }),
      env(),
      ctx,
    );
    expect(r.status).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('allows only exact paired extension origins and refuses privilege escalation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () =>
        json({
          id: crypto.randomUUID(),
          user_id: userId,
          extension_id: 'a'.repeat(32),
          revoked: false,
          expires_at: '2099-01-01T00:00:00Z',
        }),
      ),
    );
    const bad = await worker.fetch(
      new Request('https://app.example/api/integration/connections', {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://' + 'b'.repeat(32),
          Authorization: 'Bearer bot_sync_fixture',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
      env(),
      ctx,
    );
    expect(bad.status).toBe(403);
    const scoped = await worker.fetch(
      new Request('https://app.example/api/integration/connections', {
        method: 'POST',
        headers: {
          Origin: 'chrome-extension://' + 'a'.repeat(32),
          Authorization: 'Bearer bot_sync_fixture',
          'Content-Type': 'application/json',
        },
        body: '{}',
      }),
      env(),
      ctx,
    );
    expect(scoped.status).toBe(403);
    expect(await scoped.text()).toContain('Website-Anmeldung');
  });
  it('reports revoked or expired pairing instead of silently synchronizing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        json({
          id: crypto.randomUUID(),
          user_id: userId,
          extension_id: 'a'.repeat(32),
          revoked: true,
          expires_at: '2099-01-01T00:00:00Z',
        }),
      ),
    );
    const r = await worker.fetch(
      new Request('https://app.example/api/integration', {
        headers: { Authorization: 'Bearer bot_sync_fixture' },
      }),
      env(),
      ctx,
    );
    expect(r.status).toBe(401);
  });
  it('validates subscription endpoints after authenticating the actual user', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(json({ id: userId, email: 'fixture@example.com' }));
    vi.stubGlobal('fetch', fetcher);
    const e = {
      ...env(),
      VAPID_PUBLIC_KEY: 'public',
      VAPID_PRIVATE_KEY: 'private',
      VAPID_SUBJECT: 'mailto:test@example.com',
    };
    const r = await worker.fetch(
      new Request('https://app.example/api/devices', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer user-fixture',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          label: 'Phone',
          subscription: {
            endpoint: 'http://127.0.0.1/private',
            keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
          },
        }),
      }),
      e,
      ctx,
    );
    expect(r.status).toBe(400);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

async function deliveryHarness(
  statusCode: number,
  attempts = 1,
  notifications = {
    enabled: true,
    desktop: false,
    push: true,
    previews: false,
    categories: [] as string[],
  },
) {
  const receiver = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const p256dh = base64url(
    new Uint8Array(await crypto.subtle.exportKey('raw', receiver.publicKey)),
  );
  const vapid = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', vapid.privateKey);
  const e = {
    ...env(),
    VAPID_PUBLIC_KEY: base64url(
      new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey)),
    ),
    VAPID_PRIVATE_KEY: jwk.d!,
    VAPID_SUBJECT: 'mailto:test@example.com',
  };
  const job = {
    delivery: {
      id: crypto.randomUUID(),
      lease_token: crypto.randomUUID(),
      attempts,
    },
    event: {
      id: crypto.randomUUID(),
      user_id: userId,
      course_source_id: null,
      title: 'Private title',
      category: 'Test',
      url: 'https://ilias.studium.kit.edu/goto.php/file/1',
      previews: true,
    },
    device: {
      id: crypto.randomUUID(),
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/test',
        keys: { p256dh, auth: base64url(new Uint8Array(16)) },
      },
    },
  };
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes('/rpc/claim_push_jobs')) return json([job]);
          if (url.includes('/ilias_integrations'))
            return json({ notifications });
          writes.push({
            path: url,
            body: JSON.parse(String(init?.body ?? '{}')),
          });
          return new Response(null, { status: 204 });
        },
      ),
  );
  const push = vi.fn().mockResolvedValue(
    new Response(null, {
      status: statusCode,
      headers: { 'Retry-After': '1200' },
    }),
  );
  return { e, push, writes, job };
}
describe('server-side push delivery', () => {
  it('sends encrypted messages without a website tab and tracks accepted delivery', async () => {
    const h = await deliveryHarness(201);
    await dispatchPush(h.e, h.push);
    expect(h.push).toHaveBeenCalledTimes(1);
    const init = h.push.mock.calls[0]![1];
    expect(init.headers['Content-Encoding']).toBe('aes128gcm');
    expect(Buffer.from(init.body).toString()).not.toContain('Private title');
    expect(
      h.writes.find((w) => w.path.includes('notification_deliveries'))!.body
        .status,
    ).toBe('sent');
  });
  it.each([404, 410])(
    'deactivates expired subscriptions on HTTP %s',
    async (code) => {
      const h = await deliveryHarness(code);
      await dispatchPush(h.e, h.push);
      expect(
        h.writes.find((w) => w.path.includes('push_subscriptions'))!.body
          .active,
      ).toBe(false);
      expect(
        h.writes.find((w) => w.path.includes('notification_deliveries'))!.body
          .status,
      ).toBe('expired');
    },
  );
  it.each([429, 503])(
    'retries temporary HTTP %s with bounded backoff and Retry-After',
    async (code) => {
      const h = await deliveryHarness(code);
      const before = Date.now();
      await dispatchPush(h.e, h.push);
      const update = h.writes.find((w) =>
        w.path.includes('notification_deliveries'),
      )!.body;
      expect(update.status).toBe('retry');
      expect(
        Date.parse(String(update.next_attempt_at)) - before,
      ).toBeGreaterThanOrEqual(1200000);
    },
  );
  it('caps retries after network failures', async () => {
    const h = await deliveryHarness(503, 5);
    h.push.mockRejectedValue(new Error('Network down'));
    await dispatchPush(h.e, h.push);
    expect(
      h.writes.find((w) => w.path.includes('notification_deliveries'))!.body
        .status,
    ).toBe('failed');
  });
  it('honors revocation of notification preferences before queued delivery', async () => {
    const h = await deliveryHarness(201, 1, {
      enabled: false,
      desktop: false,
      push: false,
      previews: false,
      categories: [],
    });
    await dispatchPush(h.e, h.push);
    expect(h.push).not.toHaveBeenCalled();
    expect(
      h.writes.find((w) => w.path.includes('notification_deliveries'))!.body
        .status,
    ).toBe('skipped');
  });
});
