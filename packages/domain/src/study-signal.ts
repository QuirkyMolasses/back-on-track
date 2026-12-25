// The end of the running study time, sealed for the account's own phones.
// The secret is kept in the encrypted vault. The phone gets two values made
// from it: a token to fetch the sealed time and the key to open it, so
// neither the server nor its database can read the time.
import { vaultDecode, vaultEncode } from './vault-crypto';

export const STUDY_READER = 'bot_study_';
export type StudySource = { reader: string; key: string };

async function derive(secret: string, purpose: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    vaultDecode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const bytes = new TextEncoder().encode(
    `back-on-track/study-signal/v1/${purpose}`,
  );
  return vaultEncode(
    new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes)),
  );
}
export async function studySource(secret: string): Promise<StudySource> {
  return {
    reader: STUDY_READER + (await derive(secret, 'reader')),
    key: await derive(secret, 'key'),
  };
}
/** `until` in milliseconds, 0 when no study time runs. The length tells nothing. */
export async function sealStudyEnd(source: StudySource, until: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey(
    'raw',
    vaultDecode(source.key),
    'AES-GCM',
    false,
    ['encrypt'],
  );
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      new TextEncoder().encode(String(until).padStart(15, '0')),
    ),
  );
  const bytes = new Uint8Array(iv.length + sealed.length);
  bytes.set(iv);
  bytes.set(sealed, iv.length);
  return vaultEncode(bytes);
}
