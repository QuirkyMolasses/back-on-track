import { cloud } from './persistence';
import { APPROVAL_REQUIRED } from '../../../packages/domain/src/account-access';
export class ApiResponseError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
/** Fired when the server reports that this account is not approved. */
export const ACCESS_CHANGED_EVENT = 'bot:access-changed';
export async function accountAccessToken(expectedAccount?: string) {
  if (
    typeof location !== 'undefined' &&
    location.protocol !== 'https:' &&
    !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  )
    throw new Error('Account access requires an encrypted HTTPS connection.');
  if (!cloud) throw new Error('Supabase ist nicht konfiguriert.');
  const { data, error } = await cloud.auth.getSession();
  if (error) throw error;
  if (!data.session) throw new Error('Bitte zuerst anmelden.');
  if (expectedAccount && data.session.user.id !== expectedAccount)
    throw new Error(
      'Das Konto wurde gewechselt. Änderungen bleiben im ursprünglichen Konto gespeichert.',
    );
  return data.session.access_token;
}
export async function apiTransport(
  path: string,
  method = 'GET',
  body?: unknown,
  expectedAccount?: string,
): Promise<unknown> {
  const token = await accountAccessToken(expectedAccount);
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(30000),
  });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error(
      'Workers-Backend nicht verfügbar. Backend und neue Migrationen bereitstellen.',
    );
  const raw: unknown = await response.json().catch(() => null);
  if (
    response.status === 403 &&
    raw &&
    typeof raw === 'object' &&
    'error' in raw &&
    raw.error === APPROVAL_REQUIRED
  )
    window.dispatchEvent(new Event(ACCESS_CHANGED_EVENT));
  if (!response.ok)
    throw new ApiResponseError(
      response.status,
      raw && typeof raw === 'object' && 'error' in raw
        ? String(raw.error)
        : `API HTTP ${response.status}`,
    );
  return raw;
}
