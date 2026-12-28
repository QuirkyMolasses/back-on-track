// How a request reaches the mail server. Browsers cannot open mail
// connections, so the app's server carries the bytes; they are encrypted
// between this device and the mail provider (mail-tls/tls.ts).
import {
  MAIL_RELAY,
  mailRelayPath,
  type MailRequest,
  type MailResult,
} from '../../../packages/domain/src/mail';
import {
  handleMail,
  type Connect,
} from '../../../packages/domain/src/mail-client';
import { accountAccessToken } from './api-transport';
import { secured, type Carrier } from './mail-tls/tls';
import packedTls from './mail-tls/tls.packed.bin?url';
import { unpacked } from './packed-code';

function relay(token: string, host: string, port: number): Promise<Carrier> {
  const address = new URL(mailRelayPath(host, port), location.href);
  address.protocol = address.protocol.replace('http', 'ws');
  // Browsers let a page set no other header here; addresses end up in logs.
  const socket = new WebSocket(address, [MAIL_RELAY, token]);
  socket.binaryType = 'arraybuffer';
  const early: Uint8Array[] = [];
  let receive = (data: Uint8Array): void => {
    early.push(data);
  };
  let end = () => {};
  let ended = false;
  socket.onmessage = ({ data }) => {
    if (data instanceof ArrayBuffer) receive(new Uint8Array(data));
  };
  return new Promise((resolve, reject) => {
    socket.onclose = () => {
      ended = true;
      end();
      reject(new Error('The mail connection could not be opened.'));
    };
    socket.onopen = () =>
      resolve({
        send: (data) => socket.send(data as Uint8Array<ArrayBuffer>),
        follow(onData, onEnd) {
          receive = onData;
          end = onEnd;
          early.splice(0).forEach(onData);
          if (ended) onEnd();
        },
        close: () => socket.close(),
      });
  });
}

export async function askMail(
  account: string,
  request: MailRequest,
): Promise<MailResult> {
  const connect: Connect = async (host, port) =>
    secured(
      host,
      await relay(await accountAccessToken(account), host, port),
      () => unpacked(packedTls),
    );
  return handleMail(request, connect);
}
