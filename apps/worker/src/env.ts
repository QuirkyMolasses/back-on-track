import { createClient } from '@supabase/supabase-js';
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
  ASSISTANT_API_KEY?: string;
  ASSISTANT_API_BASE_URL?: string;
  ASSISTANT_CHAT_MODEL?: string;
  ASSISTANT_COURSE_MODEL?: string;
  ASSISTANT_AGENT_BASE_URL?: string;
  ASSISTANT_AGENT_API_KEY?: string;
  ASSISTANT_AGENT_MODEL?: string;
  ASSISTANT_TRANSCRIPTION_MODEL?: string;
  ASSISTANT_SPEECH_MODEL?: string;
  ASSISTANT_SPEECH_VOICE?: string;
  /** Paid models the external agent may use, comma-separated (optional). */
  ASSISTANT_EXTERNAL_MODELS?: string;
  ASSISTANT_USER_ID?: string;
  /** Email of the administrator who approves new accounts. */
  ADMIN_EMAIL?: string;
}
export interface Context {
  waitUntil: (promise: Promise<unknown>) => void;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
/**
 * What may be written to the operator's log. Error texts of the database can
 * quote what a user entered; only plain identifiers stay readable.
 */
export function loggable(error: unknown) {
  if (!(error instanceof Error)) return 'unknown error';
  const text = error.message
    .replace(/\S+@\S+/g, '[email]')
    .replace(/=\([^)]*\)/g, '=([value])')
    .replace(/"([^"]*)"|'([^']*)'/g, (quoted, a?: string, b?: string) =>
      /^[a-z_][a-z0-9_.]{0,62}$/.test(a ?? b ?? '') ? quoted : '[value]',
    );
  return `${error.name}: ${text.slice(0, 300)}`;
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
