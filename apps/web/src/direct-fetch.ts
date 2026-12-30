// Requests to an AI service that refuses web pages: this device's extension
// or the Android app sends them, straight to the service.
import {
  aiAddress,
  AI_PORT,
  aiPortReplySchema,
  type AiPortRequest,
} from '../../../packages/domain/src/ai-connection';
import { ApiError } from '../../../packages/domain/src/api-error';

export const NO_WAY =
  'This device cannot reach the AI service by itself. It needs the browser extension (version 1.20 or newer) or the Android app (version 1.15 or newer).';
/** Older ones only know KIT's address. */
export const NO_WAY_OWN =
  'To reach your own API, this device needs the browser extension in version 1.21 or newer, or the Android app in version 1.16 or newer.';
export const DENIED =
  'Your own API was not allowed on this phone. Ask again to decide anew.';
export const allowHost = (host: string) =>
  `Open the menu of the browser extension and allow the AI service ${host}. The extension asks this once for every new address.`;
const NOT_ALLOWED =
  'Allow web access in the menu of the browser extension, so that it can reach the AI service.';
/** An extension without messages is put to sleep after 30 seconds. */
const AWAKE = 20_000;

const encode = (bytes: Uint8Array) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const decode = (data: string) =>
  Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

/** The request as plain data; the browser writes a form's own header. */
export async function portable(
  url: string,
  init: RequestInit,
): Promise<AiPortRequest> {
  const method = init.method === 'POST' ? 'POST' : 'GET';
  const whole = new Request('https://request.invalid/', {
    ...{ method, headers: init.headers },
    ...(init.body != null && { body: init.body }),
  });
  return {
    ...{ type: 'request', url, method },
    headers: Object.fromEntries(whole.headers),
    ...(init.body != null && {
      body: encode(new Uint8Array(await whole.arrayBuffer())),
    }),
  };
}

/** Not installed here, or too old to know this kind of request. */
class NoAnswer extends Error {}

function through(id: string, request: AiPortRequest, signal: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted();
    const port = chrome.runtime.connect(id, { name: AI_PORT });
    let body: ReadableStreamDefaultController<Uint8Array> | null = null;
    const awake = setInterval(() => port.postMessage({ type: 'wait' }), AWAKE);
    const close = () => {
      clearInterval(awake);
      signal.removeEventListener('abort', stop);
      port.disconnect();
    };
    const fail = (error: unknown) => {
      close();
      if (body) body.error(error);
      else reject(error as Error);
    };
    const stop = () => fail(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      fail(body ? new Error('The extension stopped.') : new NoAnswer());
    });
    port.onMessage.addListener((message: unknown) => {
      const reply = aiPortReplySchema.safeParse(message);
      if (!reply.success) return;
      const { data } = reply;
      if (data.type === 'head')
        resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start: (controller) => void (body = controller),
              cancel: close,
            }),
            {
              status: data.status,
              headers: { 'Content-Type': data.contentType },
            },
          ),
        );
      else if (data.type === 'data') body?.enqueue(decode(data.data));
      else if (data.type === 'end') {
        close();
        body?.close();
      } else
        fail(
          data.reason === 'permission'
            ? new ApiError(
                503,
                data.detail ? allowHost(data.detail) : NOT_ALLOWED,
              )
            : new TypeError(data.detail || 'The service was not reached.'),
        );
    });
    port.postMessage(request);
  });
}

/** Tries the account's extensions until one that is installed here answers. */
export const extensionFetch =
  (extensions: () => Promise<string[]>) =>
  async (url: string, init: RequestInit): Promise<Response> => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.connect)
      throw new ApiError(503, NO_WAY);
    const request = await portable(url, init);
    const signal = init.signal ?? new AbortController().signal;
    for (const id of await extensions())
      try {
        return await through(id, request, signal);
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
      }
    throw new ApiError(503, aiAddress(url) ? NO_WAY : NO_WAY_OWN);
  };
