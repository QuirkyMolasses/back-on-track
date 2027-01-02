// The user's account at Canva: signing in, and the requests to it. The access
// is kept in the encrypted vault; the server passes requests on and keeps
// nothing of them (apps/worker/src/canva.ts).
import {
  CANVA,
  canvaConnectionSchema,
  canvaReplySchemas,
  documentTemplateSchema,
  applicationDesignSchema,
  type CanvaConnection,
  type CanvaReply,
  type CanvaRequest,
} from '../../../packages/domain/src/canva';
import { vaultEncode } from '../../../packages/domain/src/vault-crypto';
import { ApiResponseError, apiTransport } from './api-transport';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const CONNECTION = '/api/assistant/canva';
const TEMPLATES = '/api/assistant/templates';
export const connectionList = vaultList(
  CONNECTION,
  'connections',
  canvaConnectionSchema,
  () => null,
);
/** The designs the assistant may make documents from. */
export const templateList = vaultList(
  TEMPLATES,
  'templates',
  documentTemplateSchema,
  () => null,
);
/** What was made from them for applications. */
export const designList = vaultList(
  '/api/applications/designs',
  'designs',
  applicationDesignSchema,
  () => null,
);
export const removeTemplate = (vault: PrivateVaultController, id: string) =>
  vault.api(TEMPLATES, 'DELETE', { id });

/** expired: the user has to connect again; refused: they did not allow it. */
export class CanvaProblem extends Error {
  constructor(public reason: 'missing' | 'expired' | 'refused' | 'closed') {
    super(`Canva: ${reason}`);
  }
}

async function send<K extends CanvaRequest['do']>(
  vault: PrivateVaultController,
  body: Extract<CanvaRequest, { do: K }>,
): Promise<CanvaReply<K>> {
  try {
    return canvaReplySchemas[body.do].parse(
      await apiTransport('/api/canva', 'POST', body, vault.account),
    ) as CanvaReply<K>;
  } catch (error) {
    if (error instanceof ApiResponseError && error.status === 409)
      throw new CanvaProblem('expired');
    throw error;
  }
}

async function withLock<R>(
  vault: PrivateVaultController,
  work: () => Promise<R>,
): Promise<R> {
  if (!navigator.locks) return work();
  return await navigator.locks.request(
    `back-on-track:canva:${vault.account}`,
    work,
  );
}

/** An access that still lasts for a while. */
const currentAccess = (vault: PrivateVaultController): Promise<string> =>
  withLock(vault, async () => {
    const [connection] = await connectionList.read(vault);
    if (!connection) throw new CanvaProblem('missing');
    if (Date.parse(connection.expiresAt) > Date.now() + 10 * 60_000)
      return connection.access;
    const renewed = await send(vault, {
      do: 'refresh',
      refresh: connection.refresh,
    });
    // Each renewal works once, so the next one is stored before it is used.
    await connectionList.save(vault, [{ ...connection, ...renewed }]);
    return renewed.access;
  });

type Without<T> = T extends { access: string } ? Omit<T, 'access'> : never;
export type CanvaCall = <K extends Without<CanvaRequest>['do']>(
  body: Extract<Without<CanvaRequest>, { do: K }>,
) => Promise<CanvaReply<K>>;
/** Requests to the connected account. */
export const canvaOf =
  (vault: PrivateVaultController): CanvaCall =>
  async (body) =>
    send(vault, {
      ...body,
      access: await currentAccess(vault),
    } as unknown as Extract<CanvaRequest, { do: typeof body.do }>);

const random = (bytes: number) =>
  vaultEncode(crypto.getRandomValues(new Uint8Array(bytes)));

/**
 * Opens Canva's own sign-in in a window and waits for its answer. This app
 * never sees the password.
 */
export async function connectCanva(vault: PrivateVaultController) {
  const verifier = random(48);
  const state = random(24);
  const challenge = vaultEncode(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    ),
  );
  const query = new URLSearchParams({
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: CANVA.scope,
    response_type: 'code',
    client_id: CANVA.client,
    state,
    redirect_uri: location.origin + CANVA.callback,
    resource: CANVA.resource,
  })
    .toString()
    .replace(/\+/g, '%20');
  const channel = new BroadcastChannel(CANVA.channel);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const code = await new Promise<string>((resolve, reject) => {
      channel.onmessage = ({ data }) => {
        const answer = new URLSearchParams(String(data));
        // Only the answer to this very sign-in counts.
        if (answer.get('state') !== state) return;
        const code = answer.get('code');
        if (code) resolve(code);
        else reject(new CanvaProblem('refused'));
      };
      timer = setTimeout(() => reject(new CanvaProblem('closed')), 10 * 60_000);
      if (!window.open(`${CANVA.authorize}?${query}`, '_blank'))
        reject(new CanvaProblem('closed'));
    });
    const tokens = await send(vault, { do: 'login', code, verifier });
    const connection: CanvaConnection = {
      id: 'canva',
      ...tokens,
      connectedAt: new Date().toISOString(),
    };
    await connectionList.save(vault, [connection]);
  } finally {
    clearTimeout(timer);
    channel.close();
  }
}

/** Gives the access back to Canva and forgets it, even if Canva is away. */
export const disconnectCanva = (vault: PrivateVaultController) =>
  withLock(vault, async () => {
    const [connection] = await connectionList.read(vault);
    if (!connection) return;
    await send(vault, { do: 'logout', refresh: connection.refresh }).catch(
      () => {},
    );
    await vault.api(CONNECTION, 'DELETE', { id: connection.id });
  });
