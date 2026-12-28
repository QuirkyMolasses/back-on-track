// The whole way of an email: the device's TLS, the server's relay and a real
// TLS mail server. The relay must never see anything readable.
import { readFile } from 'node:fs/promises';
import { connect as open, type AddressInfo } from 'node:net';
import { Duplex } from 'node:stream';
import { createServer, type Server } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import {
  carry,
  relayMail,
  type RelaySocket,
} from '../apps/worker/src/mail-relay';
import { secured, type Carrier } from '../apps/web/src/mail-tls/tls';
import { mailRelayPath, relayedServer } from '../packages/domain/src/mail';
import { handleMail } from '../packages/domain/src/mail-client';

const pem = await readFile('tests/fixtures/mail-server.pem', 'utf8');
const load = async () =>
  gunzipSync(await readFile('apps/web/src/mail-tls/tls.packed.bin'));
const mailbox = {
  ...{ address: 'helper@gmail.com', password: 'app-password-fixture' },
  ...{ name: 'Helper', provider: 'gmail' as const },
};

let server: Server | undefined;
afterEach(() => {
  server?.close();
  vi.unstubAllGlobals();
});
async function mailServer() {
  const said: string[] = [];
  server = createServer({ key: pem, cert: pem }, (socket) => {
    socket.on('error', () => {});
    socket.write('220 hello\r\n');
    let data = false;
    let pending = '';
    socket.on('data', (part) => {
      pending += part.toString();
      for (let end; (end = pending.indexOf('\r\n')) >= 0;) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        said.push(line);
        if (data && line !== '.') continue;
        data = line === 'DATA';
        socket.write(
          data
            ? '354 go\r\n'
            : line.startsWith('AUTH')
              ? '235 ok\r\n'
              : '250 ok\r\n',
        );
      }
    });
  });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  return { said, port: (server.address() as AddressInfo).port };
}

/** The relay between both, and all bytes it carried. */
async function relayed(port: number) {
  const seen: Uint8Array[] = [];
  const socket = open(port, '127.0.0.1');
  socket.on('error', () => {});
  const on: Record<string, (event: { data?: unknown }) => void> = {};
  let receive: (data: Uint8Array) => void = () => {};
  let end = () => {};
  const page: RelaySocket = {
    // As on Cloudflare: Blobs, unless asked for otherwise.
    binaryType: 'blob',
    accept() {},
    send(data) {
      seen.push(data.slice());
      receive(data);
    },
    close: () => end(),
    addEventListener: (type, listener) => void (on[type] = listener),
  };
  const streams = Duplex.toWeb(socket) as unknown as {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  };
  const running = carry(page, {
    ...streams,
    close: async () => void socket.destroy(),
  });
  const carrier: Carrier = {
    send(data) {
      seen.push(data.slice());
      const { buffer } = data.slice();
      on.message!({
        data: page.binaryType === 'arraybuffer' ? buffer : new Blob([buffer]),
      });
    },
    follow(onData, onEnd) {
      receive = onData;
      end = onEnd;
    },
    close: () => on.close!({}),
  };
  return { seen, carrier, running, on };
}

it('sends an email without the relay seeing any of it', async () => {
  const { said, port } = await mailServer();
  const { seen, carrier, running } = await relayed(port);
  const result = await handleMail(
    {
      ...{ action: 'send', mailbox, to: 'amt@berlin.de' },
      ...{ subject: 'Secret subject', text: 'Secret text. '.repeat(3_000) },
      ...{ messageId: '<one@gmail.com>', references: [] },
    },
    (host) => secured(host, carrier, load, pem),
  );
  expect(result).toEqual({ ok: true });
  await running;
  expect(said).toContain('RCPT TO:<amt@berlin.de>');
  expect(said).toContain('Subject: Secret subject');
  const carried = Buffer.concat(seen).toString('latin1');
  expect(carried.length).toBeGreaterThan(39_000);
  const login = Buffer.from('\0helper@gmail.com\0app-password-fixture');
  for (const secret of [
    ...['helper@', 'app-password', 'amt@berlin.de', 'Subject', 'AUTH PLAIN'],
    ...[login.toString('base64').slice(4, 40), btoa('Secret text. ')],
  ])
    expect(carried).not.toContain(secret);
});

it('gives nothing to a server that cannot prove who it is', async () => {
  const { said, port } = await mailServer();
  const check = async (host: string, authority?: string) => {
    const { carrier } = await relayed(port);
    return secured(host, carrier, load, authority);
  };
  // No trusted authority vouches for it; then: vouched for as someone else.
  await expect(check('imap.gmail.com')).rejects.toThrow(/unknown authority/);
  await expect(check('imap.gmx.net', pem)).rejects.toThrow(
    /not imap\.gmx\.net/,
  );
  expect(said).toEqual([]);
});

it('carries only encrypted bytes, and only to mail providers', async () => {
  const { said, port } = await mailServer();
  const { on, running } = await relayed(port);
  on.message!({ data: new TextEncoder().encode('AUTH PLAIN x\r\n').buffer });
  await running;
  expect(said).toEqual([]);

  expect(relayedServer('imap.gmail.com:993')).toBeTruthy();
  for (const other of ['imap.gmail.com:25', 'evil.example:993', '', null])
    expect(relayedServer(other)).toBeNull();
  const ask = (path: string, headers?: Record<string, string>) => {
    const url = new URL(path, 'https://app.example');
    return relayMail(new Request(url, { headers }), url, () => {});
  };
  await expect(ask(mailRelayPath('imap.gmail.com', 993))).rejects.toMatchObject(
    { status: 426 },
  );
});

it('is open only to the signed-in owner of the mailbox', async () => {
  const owner = '00000000-0000-4000-8000-000000000001';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ id: owner })),
  );
  const status = async (user: string, protocol?: string, method = 'GET') => {
    const response = await worker.fetch(
      new Request(`https://app.example${mailRelayPath('evil.example', 993)}`, {
        method,
        headers: {
          upgrade: 'websocket',
          ...(protocol && { 'sec-websocket-protocol': protocol }),
        },
      }),
      {
        ...{
          SUPABASE_URL: 'https://db.example',
          APP_ORIGIN: 'https://app.example',
        },
        ...{ SUPABASE_SERVICE_ROLE_KEY: 'x', ASSISTANT_USER_ID: user },
      } as Parameters<typeof worker.fetch>[1],
      { waitUntil() {} } as unknown as Parameters<typeof worker.fetch>[2],
    );
    return response.status;
  };
  const signedIn = 'back-on-track-mail, a.b-c_d';
  expect(await status(owner)).toBe(401);
  expect(await status('somebody-else', signedIn)).toBe(403);
  // Let in, and even then only to a mail provider.
  expect(await status(owner, signedIn)).toBe(400);
  // How earlier versions sent emails, readable: not taken any more.
  expect(await status(owner, signedIn, 'POST')).toBeGreaterThanOrEqual(404);
});
