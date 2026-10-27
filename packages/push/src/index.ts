import {
  isPushEndpoint,
  pushSubscriptionSchema,
} from '../../domain/src/integration';
export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
export function unbase64url(value: string): Uint8Array<ArrayBuffer> {
  const s = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s + '='.repeat((4 - (s.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}
function concat(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
}
const utf8 = (s: string) => new TextEncoder().encode(s);
async function hkdf(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bits: number,
) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
    'deriveBits',
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      key,
      bits,
    ),
  );
}
/** RFC 8291 / 8188 aes128gcm, one bounded record, with RFC 8292 VAPID authorization. */
export async function createPushRequest(
  subscription: unknown,
  message: unknown,
  config: { publicKey: string; privateKey: string; subject: string },
  now = Date.now(),
) {
  const sub = pushSubscriptionSchema.parse(subscription);
  if (!isPushEndpoint(sub.endpoint))
    throw new Error('Unsupported push endpoint');
  if (!/^(mailto:|https:\/\/)/.test(config.subject))
    throw new Error('VAPID subject must be a contact URI');
  const plaintext = utf8(JSON.stringify(message));
  if (plaintext.length > 3000) throw new Error('Push payload too large');
  const clientPublic = unbase64url(sub.keys.p256dh),
    auth = unbase64url(sub.keys.auth);
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const serverPublic = new Uint8Array(
    await crypto.subtle.exportKey('raw', ephemeral.publicKey),
  );
  const clientKey = await crypto.subtle.importKey(
    'raw',
    clientPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const secret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: clientKey },
      ephemeral.privateKey,
      256,
    ),
  );
  const ikm = await hkdf(
    secret,
    auth,
    concat(utf8('WebPush: info\0'), clientPublic, serverPublic),
    256,
  );
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyBytes = await hkdf(
    ikm,
    salt,
    utf8('Content-Encoding: aes128gcm\0'),
    128,
  );
  const nonce = await hkdf(ikm, salt, utf8('Content-Encoding: nonce\0'), 96);
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, [
    'encrypt',
  ]);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      key,
      concat(plaintext, new Uint8Array([2])),
    ),
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, 4096, false);
  const body = concat(
    salt,
    size,
    new Uint8Array([serverPublic.length]),
    serverPublic,
    encrypted,
  );
  const publicKey = unbase64url(config.publicKey),
    privateKey = unbase64url(config.privateKey);
  if (publicKey.length !== 65 || privateKey.length !== 32)
    throw new Error('Invalid VAPID key pair');
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: base64url(publicKey.slice(1, 33)),
      y: base64url(publicKey.slice(33)),
      d: base64url(privateKey),
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const token =
    base64url(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))) +
    '.' +
    base64url(
      utf8(
        JSON.stringify({
          aud: new URL(sub.endpoint).origin,
          exp: Math.floor(now / 1000) + 12 * 60 * 60,
          sub: config.subject,
        }),
      ),
    );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      utf8(token),
    ),
  );
  return {
    url: sub.endpoint,
    body,
    headers: {
      Authorization: `vapid t=${token}.${base64url(signature)},k=${config.publicKey}`,
      TTL: '86400',
      Urgency: 'normal',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
    },
  };
}
export async function seal(value: string, key: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey(
    'raw',
    unbase64url(key),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, utf8(value)),
  );
  return base64url(concat(iv, encrypted));
}
export async function unseal(value: string, key: string) {
  const bytes = unbase64url(value);
  const k = await crypto.subtle.importKey(
    'raw',
    unbase64url(key),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(0, 12) },
      k,
      bytes.slice(12),
    ),
  );
}
export async function digest(value: string) {
  return base64url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(value))),
  );
}
