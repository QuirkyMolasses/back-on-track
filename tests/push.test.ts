import { describe, it, expect } from 'vitest';
import {
  createDecipheriv,
  hkdfSync,
  createPublicKey,
  verify,
} from 'node:crypto';
import {
  base64url,
  unbase64url,
  createPushRequest,
  seal,
  unseal,
} from '../packages/push/src/index';
import { isPushEndpoint } from '../packages/domain/src/index';
async function keys() {
  const receiver = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey('raw', receiver.publicKey),
  );
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const vapid = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', vapid.privateKey);
  const vapidPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', vapid.publicKey),
  );
  return {
    receiver,
    publicKey,
    auth,
    jwk,
    config: {
      publicKey: base64url(vapidPub),
      privateKey: jwk.d!,
      subject: 'mailto:test@example.com',
    },
    subscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test',
      keys: { p256dh: base64url(publicKey), auth: base64url(auth) },
    },
  };
}
describe('standards-based encrypted Web Push', () => {
  it('decrypts the RFC 8291 aes128gcm record with independent Node crypto primitives', async () => {
    const k = await keys();
    const message = {
      version: 1,
      title: 'Back on Track',
      body: 'Private fixture',
    };
    const request = await createPushRequest(
      k.subscription,
      message,
      k.config,
      0,
    );
    const body = Buffer.from(request.body);
    const salt = body.subarray(0, 16);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body[20]).toBe(65);
    const server = body.subarray(21, 86);
    const sender = await crypto.subtle.importKey(
      'raw',
      server,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const secret = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'ECDH', public: sender },
        k.receiver.privateKey,
        256,
      ),
    );
    const info = Buffer.concat([
      Buffer.from('WebPush: info\0'),
      Buffer.from(k.publicKey),
      server,
    ]);
    const ikm = Buffer.from(hkdfSync('sha256', secret, k.auth, info, 32));
    const cek = Buffer.from(
      hkdfSync(
        'sha256',
        ikm,
        salt,
        Buffer.from('Content-Encoding: aes128gcm\0'),
        16,
      ),
    );
    const nonce = Buffer.from(
      hkdfSync(
        'sha256',
        ikm,
        salt,
        Buffer.from('Content-Encoding: nonce\0'),
        12,
      ),
    );
    const cipher = body.subarray(86);
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(cipher.subarray(-16));
    const plain = Buffer.concat([
      decipher.update(cipher.subarray(0, -16)),
      decipher.final(),
    ]);
    expect(plain.at(-1)).toBe(2);
    expect(JSON.parse(plain.subarray(0, -1).toString())).toEqual(message);
  });
  it('signs valid VAPID claims scoped to the push endpoint origin', async () => {
    const k = await keys();
    const request = await createPushRequest(
      k.subscription,
      { test: true },
      k.config,
      0,
    );
    const jwt = request.headers.Authorization.match(/t=([^,]+)/)![1]!;
    const parts = jwt.split('.');
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString());
    expect(claims).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: 43200,
      sub: 'mailto:test@example.com',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(parts[0] + '.' + parts[1]),
        {
          key: createPublicKey({
            key: { kty: 'EC', crv: 'P-256', x: k.jwk.x!, y: k.jwk.y! },
            format: 'jwk',
          }),
          dsaEncoding: 'ieee-p1363',
        },
        Buffer.from(parts[2]!, 'base64url'),
      ),
    ).toBe(true);
  });
  it('rejects local/private/arbitrary subscription endpoints and oversized payloads', async () => {
    for (const url of [
      'http://127.0.0.1/x',
      'https://169.254.169.254/x',
      'https://evil.test/x',
      'https://fcm.googleapis.com.evil.test/x',
      'https://user:pass@fcm.googleapis.com/x',
    ])
      expect(isPushEndpoint(url)).toBe(false);
    expect(isPushEndpoint('https://web.push.apple.com/token')).toBe(true);
    const k = await keys();
    await expect(
      createPushRequest(k.subscription, 'x'.repeat(4000), k.config),
    ).rejects.toThrow('too large');
  });
  it('encrypts capability feed URLs at rest and authenticates ciphertext', async () => {
    const key = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const secret =
      'https://ilias.studium.kit.edu/feed.php?private_token=fixture';
    const encrypted = await seal(secret, key);
    expect(encrypted).not.toContain('private_token');
    expect(await unseal(encrypted, key)).toBe(secret);
    const bytes = unbase64url(encrypted);
    bytes[20] = bytes[20]! ^ 1;
    await expect(unseal(base64url(bytes), key)).rejects.toThrow();
  });
});
