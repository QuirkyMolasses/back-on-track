// Privatemode's models: the request is encrypted here and only read inside
// enclaves whose code this device has checked before (remote attestation).
// Loaded when the first question for them is asked; it is 6 MB.
import { PrivatemodeAI } from 'privatemode-ai';

/** Packed by scripts/pack-privatemode.mjs: the host takes no larger files. */
const PACKED = '/privatemode.packed.bin';

async function unpacked() {
  const packed = await fetch(PACKED);
  if (!packed.ok || !packed.body)
    throw new Error("Privatemode's encryption could not be loaded.");
  const code = await new Response(
    packed.body.pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer();
  return URL.createObjectURL(new Blob([code], { type: 'application/wasm' }));
}

let open: { key: string; client: Promise<PrivatemodeAI> } | null = null;
function clientFor(key: string) {
  if (open?.key === key) return open.client;
  void open?.client.then((client) => client.close()).catch(() => {});
  const client = unpacked().then(
    (browserWasmURL) =>
      new PrivatemodeAI({
        ...{ apiKey: key, browserWasmURL },
        // The key is the user's own, from their encrypted vault.
        dangerouslyAllowBrowser: true,
        enableWasmLogging: false,
        // Repeated here by ai-service.ts, like for every service.
        openAIOptions: { maxRetries: 0 },
      }),
  );
  open = { key, client };
  client.catch(() => {
    if (open?.client === client) open = null;
  });
  return client;
}

/** While checking the servers, a wrong key is only told in words. */
const refused = (error: unknown) =>
  /status code: 40[13]/.test(String((error as Error)?.message));

/** Checks now that Privatemode's servers run the published code. */
export const checkPrivatemode = async (key: string) => {
  try {
    await (await clientFor(key)).verify();
  } catch (error) {
    if (refused(error)) throw new Error('Privatemode refused this key.');
    throw error;
  }
};

/** Answers like the service itself would, so that nothing else differs. */
export const privatemodeFetch =
  (key: string) =>
  async (url: string, init: RequestInit): Promise<Response> => {
    if (!url.endsWith('/chat/completions') || typeof init.body !== 'string')
      throw new Error('Privatemode is only used for chats.');
    const client = await clientFor(key);
    const signal = init.signal ?? undefined;
    try {
      return await client.chat.completions
        .create(JSON.parse(init.body), { signal })
        .asResponse();
    } catch (error) {
      signal?.throwIfAborted();
      const {
        status,
        message,
        error: body,
      } = error as {
        status?: number;
        message?: string;
        error?: unknown;
      };
      if (refused(error)) return Response.json({}, { status: 401 });
      if (!status) throw error;
      return Response.json({ error: body ?? { message } }, { status });
    }
  };
