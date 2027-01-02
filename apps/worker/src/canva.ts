// Passes the assistant's requests on to Canva. Signing in needs this site's
// secret, and Canva's interface takes no requests from web pages, so both go
// through here. Nothing is stored or logged; the access comes with each
// request from the user's encrypted vault.
import { z } from 'zod';
import {
  CANVA,
  canvaPage,
  canvaRequestSchema,
  designIn,
  type CanvaReply,
  type CanvaRequest,
} from '../../../packages/domain/src/canva';
import { vaultEncode } from '../../../packages/domain/src/vault-crypto';
import { ApiError } from './env';

const OAUTH = 'https://api.canva.com/rest/v1/oauth';
/** The PDF of a document; application forms take no larger ones either. */
const PDF_BYTES = 6_000_000;
const SECONDS = 25;

const send = (url: string, init: RequestInit = {}) =>
  fetch(url, {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(SECONDS * 1_000),
  }).catch(() => {
    throw new ApiError(502, 'Canva cannot be reached right now.');
  });
/** 409: the user has to connect Canva again. */
const signInAgain = () =>
  new ApiError(409, 'Canva no longer accepts the connection.');

async function oauth(
  secret: string,
  path: 'token' | 'revoke',
  body: Record<string, string>,
) {
  const response = await send(`${OAUTH}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${CANVA.client}:${secret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body).toString(),
  });
  if (response.ok) return response.json();
  const problem = z
    .object({ error: z.string().optional(), code: z.string().optional() })
    .catch({})
    .parse(await response.json().catch(() => null));
  const code = problem.error ?? problem.code ?? '';
  if (/invalid_client/.test(code))
    throw new ApiError(503, 'The Canva secret on the server is not valid.');
  if (response.status >= 500 || response.status === 429)
    throw new ApiError(502, 'Canva cannot sign in right now.');
  throw signInAgain();
}
async function tokens(secret: string, body: Record<string, string>) {
  const { access_token, refresh_token, expires_in } = z
    .object({
      access_token: z.string(),
      refresh_token: z.string(),
      expires_in: z.number(),
    })
    .parse(await oauth(secret, 'token', body));
  return {
    access: access_token,
    refresh: refresh_token,
    expiresAt: new Date(Date.now() + expires_in * 1_000).toISOString(),
  };
}

const resultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

/** One use of a tool of Canva's interface for assistants. */
async function tool(access: string, name: string, args: object) {
  let session: string | null = null;
  const rpc = async (method: string, params: object, id?: number) => {
    const response = await send(CANVA.resource, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${access}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(method !== 'initialize' && {
          'MCP-Protocol-Version': '2025-06-18',
        }),
        ...(session && { 'Mcp-Session-Id': session }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        ...(id && { id }),
        method,
        params,
      }),
    });
    session = response.headers.get('mcp-session-id') ?? session;
    if (response.status === 401) throw signInAgain();
    if (!response.ok)
      throw new ApiError(502, `Canva answered with ${response.status}.`);
    const text = await response.text();
    if (!id) return null;
    const messages = (
      response.headers.get('content-type')?.includes('event-stream')
        ? text
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5))
        : [text]
    ).map((part) => JSON.parse(part) as { id?: number; result?: unknown });
    const reply = messages.find((message) => message.id === id);
    if (!reply?.result) throw new ApiError(502, 'Canva refused the request.');
    return reply.result;
  };
  await rpc(
    'initialize',
    {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'back-on-track', version: '1.0.0' },
    },
    1,
  );
  await rpc('notifications/initialized', {});
  const { isError, content } = resultSchema.parse(
    await rpc(
      'tools/call',
      {
        name,
        arguments: {
          ...args,
          user_intent: 'Prepare a document for a job application',
        },
      },
      2,
    ),
  );
  const text = content.find((part) => part.type === 'text')?.text ?? '';
  if (isError) throw new ApiError(502, `Canva refused "${name}".`);
  return JSON.parse(text) as unknown;
}

const contentSchema = z.object({
  transaction: z.object({ transaction_id: z.string() }),
  design_content: z.object({ pages: z.array(z.unknown()) }),
});
const editedSchema = z.object({ document: z.object({ page: z.unknown() }) });

async function answer(
  secret: string,
  origin: string,
  body: CanvaRequest,
): Promise<CanvaReply<CanvaRequest['do']>> {
  switch (body.do) {
    case 'login':
      return tokens(secret, {
        grant_type: 'authorization_code',
        code: body.code,
        code_verifier: body.verifier,
        redirect_uri: origin + CANVA.callback,
        resource: CANVA.resource,
      });
    case 'refresh':
      return tokens(secret, {
        grant_type: 'refresh_token',
        refresh_token: body.refresh,
      });
    case 'logout':
      await oauth(secret, 'revoke', { token: body.refresh });
      return { ok: true };
    case 'find': {
      const found = JSON.stringify(
        await tool(body.access, 'resolve-shortlink', {
          shortlink_id: body.link.split('/').at(-1),
        }),
      );
      const link = /https:\/\/www\.canva\.com\/design\/[\w-]+/.exec(found);
      const design = designIn(link?.[0] ?? '');
      if (!design) throw new ApiError(404, 'This link leads to no design.');
      return { design };
    }
    case 'title': {
      const { design_metadata } = z
        .object({ design_metadata: z.object({ title: z.string() }).partial() })
        .parse(
          await tool(body.access, 'read-design', {
            design_id: body.design,
            filter: { fields: ['design_metadata'] },
          }),
        );
      return { title: design_metadata.title ?? '' };
    }
    case 'copy': {
      const { design } = z
        .object({ design: z.object({ id: z.string() }) })
        .parse(
          await tool(body.access, 'copy-design', { design_id: body.design }),
        );
      if (design.id === body.design)
        throw new ApiError(502, 'Canva made no copy.');
      return { design: design.id };
    }
    case 'open': {
      const { transaction, design_content } = contentSchema.parse(
        await tool(body.access, 'read-design', {
          design_id: body.design,
          open_transaction: true,
          filter: { fields: ['design_content'] },
        }),
      );
      return {
        transaction: transaction.transaction_id,
        pages: design_content.pages.map((page, index) =>
          canvaPage(page, index + 1),
        ),
      };
    }
    case 'edit': {
      const { document } = editedSchema.parse(
        await tool(body.access, 'edit-design', {
          transaction_id: body.transaction,
          page_index: body.page,
          finalize: 'keep_open',
          operations: [
            ...(body.title
              ? [{ type: 'update_title', title: body.title }]
              : []),
            ...body.edits.map(({ element, find, replace }) => ({
              type: 'find_and_replace_text',
              locator_id: element,
              find_text: find,
              replace_text: replace,
            })),
          ],
        }),
      );
      return { page: canvaPage(document.page, body.page) };
    }
    case 'save':
    case 'discard':
      await tool(body.access, 'edit-design', {
        transaction_id: body.transaction,
        finalize: body.do === 'save' ? 'commit' : 'cancel',
      });
      return { ok: true };
    case 'pdf': {
      const { job } = z
        .object({ job: z.object({ urls: z.array(z.string()).min(1) }) })
        .parse(
          await tool(body.access, 'export-design', {
            design_id: body.design,
            format: { type: 'pdf', export_quality: 'regular' },
          }),
        );
      const url = new URL(job.urls[0]!);
      if (url.origin !== 'https://export-download.canva.com')
        throw new ApiError(502, 'Canva offered no file.');
      const file = await send(url.href);
      const data = new Uint8Array(await file.arrayBuffer());
      if (!file.ok || data.length > PDF_BYTES)
        throw new ApiError(502, 'The PDF could not be loaded from Canva.');
      return { data: vaultEncode(data) };
    }
  }
}

export async function canva(
  secret: string | undefined,
  origin: string,
  raw: unknown,
) {
  if (!secret)
    throw new ApiError(503, 'Canva is not set up on the server yet.');
  const body = canvaRequestSchema.parse(raw);
  try {
    return await answer(secret, origin, body);
  } catch (error) {
    // Canva changed its answers; a wrong request never gets this far.
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      throw new ApiError(502, 'Canva answered in an unknown form.');
    throw error;
  }
}

/** Hands Canva's answer to the app's own window and closes this one. */
export function canvaCallback() {
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Back on Track</title><p>You can close this window. / Du kannst dieses Fenster schließen.</p><script nonce="${nonce}">new BroadcastChannel(${JSON.stringify(CANVA.channel)}).postMessage(location.search);history.replaceState(null,'',location.pathname);setTimeout(()=>window.close(),300)</script>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Strict-Transport-Security': 'max-age=31536000',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}
