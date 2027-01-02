import { createClient } from '@supabase/supabase-js';
import { ApiError } from '../../../packages/domain/src/api-error';
export { ApiError, loggable } from '../../../packages/domain/src/api-error';
export interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  APP_ORIGIN: string;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  SOURCE_ENCRYPTION_KEY?: string;
  ASSISTANT_USER_ID?: string;
  /** Of the app at Canva whose public part is CANVA.client. */
  CANVA_CLIENT_SECRET?: string;
  /** Email of the administrator who approves new accounts. */
  ADMIN_EMAIL?: string;
}
export interface Context {
  waitUntil: (promise: Promise<unknown>) => void;
}
export function adminClient(env: Env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)
    throw new ApiError(
      503,
      'Benachrichtigungs-Backend noch nicht konfiguriert.',
    );
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
export type Admin = ReturnType<typeof adminClient>;
export function result(r: {
  data: unknown;
  error: { message: string; code?: string } | null;
}): unknown {
  if (r.error) throw new Error(r.error.message);
  if (r.data === null) throw new Error('Missing database result');
  return r.data;
}
export function ensure(r: { error: { message: string } | null }) {
  if (r.error) throw new Error(r.error.message);
}
