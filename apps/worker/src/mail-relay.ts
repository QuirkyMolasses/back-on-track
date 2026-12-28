// Carries the assistant's mail connections, which browsers cannot open. The
// device and the mail provider encrypt between each other; what passes here is
// unreadable, and only the providers' own servers can be reached.
import { MAIL_RELAY, relayedServer } from '../../../packages/domain/src/mail';
import { ApiError } from './env';

type Socket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
};
export type Dial = (hostname: string, port: number) => Promise<Socket>;
/** The parts of Cloudflare's WebSocket that are used. */
export type RelaySocket = {
  binaryType?: string;
  accept(): void;
  send(data: Uint8Array): void;
  close(code?: number): void;
  addEventListener(
    type: 'message' | 'close' | 'error',
    listener: (event: { data?: unknown }) => void,
  ): void;
};

const dial: Dial = async (hostname, port) => {
  const { connect } = await import('cloudflare:sockets');
  // Plain on purpose: the encryption is inside and ends on the device.
  return connect(
    { hostname, port },
    { secureTransport: 'off', allowHalfOpen: false },
  );
};

/** Far more than any request needs. */
const LIMIT = 10_000_000;
const SECONDS = 120;
/** Every TLS record starts with its kind (20-23) and version 3. */
const encrypted = (first: Uint8Array) =>
  first.length === 0 || (first[0]! >= 20 && first[0]! <= 23);

export async function carry(page: RelaySocket, server: Socket) {
  const writer = server.writable.getWriter();
  const reader = server.readable.getReader();
  let size = 0;
  let begun = false;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    void server.close().catch(() => {});
    try {
      page.close(1000);
    } catch {
      // Already closed.
    }
  };
  const timer = setTimeout(stop, SECONDS * 1000);
  const count = (data: Uint8Array) => {
    size += data.byteLength;
    return size <= LIMIT;
  };
  let sending = Promise.resolve();
  page.addEventListener('message', ({ data }) => {
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : null;
    // Nothing readable is ever passed on, whatever a page sends.
    if (!bytes || !count(bytes) || (!begun && !encrypted(bytes))) return stop();
    begun ||= bytes.length > 0;
    sending = sending.then(() => writer.write(bytes)).catch(stop);
  });
  page.addEventListener('close', stop);
  page.addEventListener('error', stop);
  // Cloudflare otherwise hands over Blobs, which are read later.
  page.binaryType = 'arraybuffer';
  page.accept();
  try {
    while (!done) {
      const { value, done: over } = await reader.read();
      if (over || !count(value)) break;
      page.send(value);
    }
  } catch {
    // The connection broke; the device sees that it ended.
  }
  stop();
}

export async function relayMail(
  request: Request,
  url: URL,
  waitUntil: (work: Promise<unknown>) => void,
): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    throw new ApiError(426, 'Reload the app: mail is encrypted on the device.');
  const server = relayedServer(url.searchParams.get('server'));
  if (!server) throw new ApiError(400, 'Unknown mail server.');
  const socket = await dial(server.host, server.port);
  const { WebSocketPair } = globalThis as unknown as {
    WebSocketPair: new () => [unknown, RelaySocket];
  };
  const pair = new WebSocketPair();
  waitUntil(carry(pair[1], socket));
  return new Response(null, {
    status: 101,
    headers: { 'Sec-WebSocket-Protocol': MAIL_RELAY },
    webSocket: pair[0],
  } as ResponseInit);
}
