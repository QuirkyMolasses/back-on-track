// TLS that ends on this device (apps/mail-tls), over any connection that
// carries bytes. Whoever passes them on cannot read or change them.
import { Go } from './go-runtime';
import type { MailSocket } from '../../../../packages/domain/src/mail-client';

type Tls = {
  handshake(): Promise<void>;
  read(): Promise<Uint8Array | null>;
  write(data: Uint8Array): Promise<void>;
  receive(data: Uint8Array): void;
  end(): void;
};
type Open = (
  host: string,
  send: (data: Uint8Array) => void,
  authority?: string,
) => Tls;

let started: Promise<Open> | null = null;
function start(load: () => Promise<BufferSource>) {
  started ??= load().then(async (code) => {
    const go = new Go();
    const { instance } = await WebAssembly.instantiate(code, go.importObject);
    void go.run(instance);
    return (globalThis as unknown as { backOnTrackTls: Open }).backOnTrackTls;
  });
  started.catch(() => (started = null));
  return started;
}

/** The bytes on the way, encrypted. */
export type Carrier = {
  send(data: Uint8Array): void;
  /** Called once; `end` also when it breaks. */
  follow(receive: (data: Uint8Array) => void, end: () => void): void;
  close(): void;
};

/** Checks that `host` is who it says, then talks to it in secret. */
export async function secured(
  host: string,
  carrier: Carrier,
  load: () => Promise<BufferSource>,
  authority?: string,
): Promise<MailSocket> {
  try {
    const tls = (await start(load))(
      host,
      (data) => carrier.send(data),
      authority,
    );
    carrier.follow(
      (data) => tls.receive(data),
      () => tls.end(),
    );
    await tls.handshake();
    return {
      readable: new ReadableStream<Uint8Array>({
        async pull(controller) {
          const data = await tls.read();
          if (data) controller.enqueue(data);
          else controller.close();
        },
      }),
      writable: new WritableStream<Uint8Array>({
        write: (data) => tls.write(data),
      }),
      close: async () => {
        tls.end();
        carrier.close();
      },
    };
  } catch (error) {
    carrier.close();
    throw error;
  }
}
