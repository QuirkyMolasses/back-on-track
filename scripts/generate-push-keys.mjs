import { Buffer } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { open } from 'node:fs/promises';
const pair = await webcrypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey);
const pub = Buffer.from(
  await webcrypto.subtle.exportKey('raw', pair.publicKey),
).toString('base64url');
const encryption = Buffer.from(
  webcrypto.getRandomValues(new Uint8Array(32)),
).toString('base64url');
const file = await open('.dev.vars', 'wx', 0o600);
await file.writeFile(
  `SUPABASE_URL=REPLACE_WITH_PROJECT_URL\nSUPABASE_ANON_KEY=REPLACE_WITH_PUBLIC_KEY\nSUPABASE_SERVICE_ROLE_KEY=REPLACE_WITH_SERVER_ONLY_KEY\nVAPID_PUBLIC_KEY=${pub}\nVAPID_PRIVATE_KEY=${jwk.d}\nVAPID_SUBJECT=mailto:REPLACE_WITH_YOUR_CONTACT_EMAIL\nSOURCE_ENCRYPTION_KEY=${encryption}\n`,
);
await file.close();
console.log(
  'Generated .dev.vars (gitignored, private permissions). Fill Supabase/contact settings and upload with wrangler secret bulk. Existing files are never overwritten.',
);
