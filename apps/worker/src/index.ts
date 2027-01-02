// Worker entry: serves the app's static files and the /api routes.
//
// Every API request passes these checks in order (see api()):
//   1. who is calling (a website sign-in or an extension token),
//   2. the account is approved by the administrator,
//   3. assistant routes: only the configured owner,
//   4. encrypted vault routes,
//   5. accounts with client-side encryption are refused plaintext routes;
//      only device and extension-connection management stays open. When
//      approvals are on, every account must use client-side encryption.
import { z } from 'zod';
import { CANVA } from '../../../packages/domain/src/canva';
import { digest } from '../../../packages/push/src/index';
import { deleteAccount } from './account';
import {
  accountAccess,
  approvalsEnabled,
  APPROVAL_REQUIRED,
  decideAccount,
  listAccounts,
} from './approvals';
import { canvaCallback } from './canva';
import { dispatchPush } from './delivery';
import {
  adminClient,
  ApiError,
  ensure,
  loggable,
  type Admin,
  type Context,
  type Env,
} from './env';
import { pollFeeds } from './feeds';
import {
  handle,
  jsonBody,
  ok,
  pushConfigured,
  type RouteContext,
  type Routes,
  type VaultContext,
} from './http';
import { vaultRecord } from './private-vault';
import { assistantRoutes } from './routes/assistant';
import { dispatchDailyReminders } from './reminders';
import { contentRoutes } from './routes/content';
import { connectionRoutes, integrationRoutes } from './routes/integration';
import { readStudySignal, studyReader } from './study-signal';
import { deviceRoutes, notificationRoutes } from './routes/notifications';
import { privateRoutes, vaultRoutes } from './routes/private-vault';

async function identity(request: Request, env: Env, db: Admin) {
  const token =
    request.headers.get('authorization')?.match(/^Bearer (.+)$/)?.[1] ??
    // A page can set no other header for a WebSocket.
    request.headers
      .get('sec-websocket-protocol')
      ?.match(/^back-on-track-mail, ?([\w.-]+)$/)?.[1];
  if (!token)
    throw new ApiError(401, 'Bitte anmelden oder Erweiterung verbinden.');
  if (token.startsWith('bot_sync_')) {
    const found = await db
      .from('extension_connections')
      .select('id,user_id,extension_id,expires_at,revoked')
      .eq('token_hash', await digest(token))
      .maybeSingle();
    ensure(found);
    const connection = found.data;
    if (
      !connection ||
      connection.revoked ||
      Date.parse(connection.expires_at) < Date.now()
    )
      throw new ApiError(
        401,
        'Erweiterungsverbindung abgelaufen oder widerrufen.',
      );
    const origin = request.headers.get('origin');
    if (origin && origin !== `chrome-extension://${connection.extension_id}`)
      throw new ApiError(403, 'Erweiterungs-Origin stimmt nicht überein.');
    ensure(
      await db
        .from('extension_connections')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', connection.id),
    );
    return {
      userId: String(connection.user_id),
      extension: true,
      email: null,
    };
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== env.APP_ORIGIN)
    throw new ApiError(403, 'Website-Origin nicht zugelassen.');
  const verified = await db.auth.getUser(token);
  if (verified.error || !verified.data.user)
    throw new ApiError(401, 'Anmeldung abgelaufen.');
  return {
    userId: verified.data.user.id,
    extension: false,
    email: verified.data.user.email ?? null,
  };
}

/** Routes still open to accounts whose content is encrypted. */
const infrastructure: Routes<VaultContext> = {
  ...deviceRoutes,
  ...connectionRoutes,
};
/** Routes that read or write plaintext content. */
const plaintext: Routes<VaultContext> = {
  ...contentRoutes,
  ...integrationRoutes,
  ...notificationRoutes,
};

async function api(
  request: Request,
  env: Env,
  ctx: Context,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/api/config' && request.method === 'GET')
    return Response.json({
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
      pushConfigured: pushConfigured(env),
      feedConfigured: Boolean(env.SOURCE_ENCRYPTION_KEY),
    });
  const db = adminClient(env);
  // A phone asks for its account's encrypted study time; good for nothing else.
  const reader = studyReader(request);
  if (reader) {
    if (path !== '/api/study-time' || request.method !== 'GET')
      throw new ApiError(403, 'This token only reads the study time.');
    return Response.json(await readStudySignal(db, reader));
  }
  const { userId, extension, email } = await identity(request, env, db);
  // Open to accounts waiting for approval too: it is their data as well.
  if (path === '/api/account' && request.method === 'DELETE') {
    if (extension) throw new ApiError(403, 'Sign in on the website for this.');
    await deleteAccount(db, { userId, email }, await jsonBody(request, 1_000));
    return ok();
  }
  // Admin approval gates every account API; /api/access reports the status.
  const access = await accountAccess(db, env, userId, email);
  if (path === '/api/access' && request.method === 'GET')
    return Response.json({
      ...access,
      approvalsEnabled: approvalsEnabled(env),
    });
  if (access.status !== 'approved') throw new ApiError(403, APPROVAL_REQUIRED);
  if (path === '/api/admin/accounts') {
    if (extension || !access.admin)
      throw new ApiError(403, 'Administrator access required.');
    if (request.method === 'GET') return Response.json(await listAccounts(db));
    if (request.method === 'POST')
      return Response.json(
        await decideAccount(db, userId, await jsonBody(request)),
      );
    throw new ApiError(405, 'Method not allowed.');
  }
  const c: RouteContext = {
    request,
    url,
    env,
    ctx,
    db,
    userId,
    extension,
    // With account approvals on, every account keeps its content encrypted
    // with a password only its owner knows; readable uploads are refused.
    requiresEncryption:
      approvalsEnabled(env) || env.ASSISTANT_USER_ID?.trim() === userId,
  };
  const early =
    (await handle(assistantRoutes, c)) ?? (await handle(vaultRoutes, c));
  if (early) return early;
  const vault = await vaultRecord(db, userId, false);
  const v: VaultContext = {
    ...c,
    encryptedAccount: vault?.active === true,
    vaultHeader: vault?.header,
  };
  const privateResponse = await handle(privateRoutes, v);
  if (privateResponse) return privateResponse;
  if ((v.encryptedAccount || v.requiresEncryption) && !(path in infrastructure))
    throw new ApiError(
      423,
      'This account uses client-side encryption. Unlock it in the updated Back on Track app. Plaintext content writes are refused.',
    );
  const response =
    (await handle(infrastructure, v)) ?? (await handle(plaintext, v));
  if (response) return response;
  throw new ApiError(404, 'API-Endpunkt nicht gefunden.');
}
export default {
  async fetch(request: Request, env: Env, ctx: Context) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // Canva leads the user's browser here; the page only hands on the answer.
    if (url.pathname === CANVA.callback && request.method === 'GET')
      return canvaCallback();
    const origin = request.headers.get('origin');
    const allowed =
      !origin ||
      origin === env.APP_ORIGIN ||
      /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (url.protocol === 'https:')
      headers.set('Strict-Transport-Security', 'max-age=31536000');
    else if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return Response.json(
        { error: 'Account access requires an encrypted HTTPS connection.' },
        { status: 426, headers },
      );
    if (allowed && origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Headers', 'Authorization,Content-Type');
      headers.set(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      );
      return new Response(null, { status: allowed ? 204 : 403, headers });
    }
    let response: Response;
    try {
      if (!allowed) throw new ApiError(403, 'Origin nicht zugelassen.');
      response = await api(request, env, ctx);
    } catch (e) {
      const status =
        e instanceof ApiError
          ? e.status
          : e instanceof z.ZodError || e instanceof SyntaxError
            ? 400
            : 500;
      // Operator diagnostics: method, path and error text only (no bodies).
      if (status >= 500)
        console.error(
          `${request.method} ${new URL(request.url).pathname} -> ${status}:`,
          loggable(e),
        );
      response = Response.json(
        {
          error:
            e instanceof ApiError
              ? e.message
              : status === 400
                ? 'Ungültige Anfrage.'
                : 'Backend-Fehler. Migrationen und Server-Konfiguration prüfen.',
        },
        { status },
      );
    }
    for (const [key, value] of headers) response.headers.set(key, value);
    return response;
  },
  async scheduled(_event: unknown, env: Env, ctx: Context) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
    ctx.waitUntil(
      (async () => {
        await pollFeeds(env);
        await dispatchPush(env);
        await dispatchDailyReminders(env, adminClient(env)).catch((error) =>
          console.warn('Daily reminders failed:', loggable(error)),
        );
      })(),
    );
  },
};
