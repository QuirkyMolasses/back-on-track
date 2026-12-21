// Small HTTP building blocks shared by the route modules.
import { z } from 'zod';
import { ApiError, type Admin, type Context, type Env } from './env';

export const uuid = z.string().uuid();

/** The signed-in caller of one API request and what it may use. */
export type RouteContext = {
  request: Request;
  url: URL;
  env: Env;
  ctx: Context;
  db: Admin;
  userId: string;
  /** True for an extension token rather than a website sign-in. */
  extension: boolean;
  /** This account must keep its content encrypted (the assistant owner). */
  requiresEncryption: boolean;
};

/** Context once the account's encrypted vault state is known. */
export type VaultContext = RouteContext & {
  /** The account's encrypted vault is active. */
  encryptedAccount: boolean;
  vaultHeader: unknown;
};

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** A handler may return null to let later route groups handle the request. */
export type Handler<C> = (c: C) => Response | null | Promise<Response | null>;
/** Path → method → handler; '*' answers every method of that path. */
export type Routes<C> = Record<
  string,
  Partial<Record<Method | '*', Handler<C>>>
>;

export async function handle<C extends RouteContext>(
  routes: Routes<C>,
  c: C,
): Promise<Response | null> {
  const byMethod = routes[c.url.pathname];
  const handler = byMethod?.[c.request.method as Method] ?? byMethod?.['*'];
  return handler ? handler(c) : null;
}

/** Only for website sign-ins; extension tokens are refused. */
export function webOnly<C extends RouteContext>(
  handler: Handler<C>,
): Handler<C> {
  return (c) => {
    if (c.extension)
      throw new ApiError(403, 'Diese Aktion benötigt eine Website-Anmeldung.');
    return handler(c);
  };
}

export async function jsonBody(request: Request, maxBytes = 5_000_000) {
  if (!request.headers.get('content-type')?.includes('application/json'))
    throw new ApiError(415, 'JSON erwartet.');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes)
    throw new ApiError(413, 'Anfrage zu groß.');
  return JSON.parse(text) as unknown;
}

export function pushConfigured(env: Env) {
  return Boolean(
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT,
  );
}

export const ok = () => Response.json({ ok: true });
