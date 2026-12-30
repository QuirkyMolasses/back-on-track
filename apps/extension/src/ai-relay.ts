import {
  AI_PORT,
  aiPortRequestSchema,
  type AiPortReply,
  type AiPortRequest,
} from '../../../packages/domain/src/ai-connection';
import { mayAsk } from './ai-access';
import { WEB_SEARCH_ORIGINS } from '../../../packages/domain/src/web-search';

declare const __APP_ORIGIN__: string;

/**
 * Sends the app's requests to the AI service, which refuses web pages. They
 * go from this browser straight to it; nothing is stored or logged here.
 */
export function relayAiRequests() {
  chrome.runtime.onConnectExternal.addListener((port) => {
    if (port.name !== AI_PORT || port.sender?.origin !== __APP_ORIGIN__)
      return port.disconnect();
    const stopped = new AbortController();
    port.onDisconnect.addListener(() => stopped.abort());
    let begun = false;
    port.onMessage.addListener((message: unknown) => {
      // Later messages only keep this worker awake while the model thinks.
      if (begun) return;
      const request = aiPortRequestSchema.safeParse(message);
      if (!request.success) return port.disconnect();
      begun = true;
      const send = (reply: AiPortReply) => {
        if (!stopped.signal.aborted) port.postMessage(reply);
      };
      void relay(request.data, stopped.signal, send).catch((error: unknown) =>
        send({
          type: 'error',
          reason: 'failed',
          detail: (error instanceof Error ? error.message : '').slice(0, 200),
        }),
      );
    });
  });
}

async function relay(
  { url, method, headers, body }: AiPortRequest,
  signal: AbortSignal,
  send: (reply: AiPortReply) => void,
) {
  if (!(await chrome.permissions.contains({ origins: WEB_SEARCH_ORIGINS })))
    return send({ type: 'error', reason: 'permission' });
  if (!(await mayAsk(url)))
    return send({
      ...{ type: 'error', reason: 'permission' },
      detail: new URL(url).host.slice(0, 200),
    });
  const response = await fetch(url, {
    ...{ method, headers, signal },
    ...(body !== undefined && {
      body: Uint8Array.from(atob(body), (char) => char.charCodeAt(0)),
    }),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  send({
    type: 'head',
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
  });
  const reader = response.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    let binary = '';
    for (let i = 0; i < value.length; i += 0x8000)
      binary += String.fromCharCode(...value.subarray(i, i + 0x8000));
    send({ type: 'data', data: btoa(binary) });
  }
  send({ type: 'end' });
}
