// The encrypted vault and its inbox. The server only stores ciphertext here.
import { z } from 'zod';
import { privateInboxSchema } from '../../../../packages/domain/src/private-vault';
import { ApiError, ensure, result } from '../env';
import {
  jsonBody,
  ok,
  pushConfigured,
  uuid,
  webOnly,
  type RouteContext,
  type Routes,
  type VaultContext,
} from '../http';
import { privatePushTest } from '../private-push';
import {
  activatePrivateVault,
  exportPrivateLegacy,
  readPrivateVault,
  readPrivateVaultChunks,
  writePrivateVault,
} from '../private-vault';

/** Vault reads and writes; these need no knowledge of the vault's state. */
export const vaultRoutes: Routes<RouteContext> = {
  '/api/private-vault': {
    GET: webOnly(async ({ db, userId, url, requiresEncryption }) => {
      const known = url.searchParams.get('known');
      return Response.json({
        ...(await readPrivateVault(
          db,
          userId,
          known === null
            ? undefined
            : z.coerce.number().int().min(0).parse(known),
          url.searchParams.get('lean') === '1',
        )),
        requiresEncryption,
      });
    }),
    PUT: webOnly(async ({ db, userId, request }) =>
      Response.json(
        await writePrivateVault(
          db,
          userId,
          await jsonBody(request, 30_000_000),
        ),
      ),
    ),
  },
  '/api/private-vault/chunks': {
    POST: webOnly(async ({ db, userId, request }) =>
      Response.json(
        await readPrivateVaultChunks(
          db,
          userId,
          await jsonBody(request, 2_000_000),
        ),
      ),
    ),
  },
  '/api/private-vault/legacy': {
    GET: webOnly(async ({ db, userId }) =>
      Response.json(await exportPrivateLegacy(db, userId)),
    ),
  },
  '/api/private-vault/activate': {
    POST: webOnly(async ({ db, userId, request }) => {
      const body = z
        .object({
          revision: z.number().int().positive(),
          fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict()
        .parse(await jsonBody(request));
      return Response.json(
        await activatePrivateVault(db, userId, body.revision, body.fingerprint),
      );
    }),
  },
};

/** Routes that depend on whether the account's vault is active. */
export const privateRoutes: Routes<VaultContext> = {
  '/api/private-mode': {
    GET: ({ userId, encryptedAccount, requiresEncryption, vaultHeader }) =>
      Response.json({
        accountId: userId,
        active: encryptedAccount,
        requiresEncryption,
        publicKey: encryptedAccount
          ? ((vaultHeader as { inboxPublicKey?: unknown }).inboxPublicKey ??
            null)
          : null,
      }),
  },
  '/api/private-vault/metadata': {
    GET: webOnly(async ({ db, userId, env }) => {
      const [connections, devices] = await Promise.all([
        db
          .from('extension_connections')
          .select('id,label,extension_id,expires_at,last_used_at,revoked')
          .eq('user_id', userId),
        db
          .from('push_subscriptions')
          .select('id,label,active,created_at')
          .eq('user_id', userId),
      ]);
      return Response.json({
        connections: result(connections),
        devices: result(devices),
        pushConfigured: pushConfigured(env),
      });
    }),
  },
  '/api/private-inbox': {
    // The extension posts sealed uploads; only the app can open them.
    POST: async ({ db, userId, request, encryptedAccount }) => {
      if (!encryptedAccount)
        throw new ApiError(409, 'Encrypted upload storage is not active.');
      const message = privateInboxSchema.parse(
        await jsonBody(request, 30_000_000),
      );
      const saved = await db.rpc('post_private_inbox', {
        owner_id: userId,
        message_id: message.id,
        message,
      });
      if (saved.error?.message.includes('private_inbox_full'))
        throw new ApiError(
          429,
          'Encrypted uploads are waiting for the app to unlock. Existing uploads are retained.',
        );
      if (saved.error?.message.includes('private_inbox_id_reused'))
        throw new ApiError(409, 'Encrypted upload ID was already used.');
      return Response.json(result(saved));
    },
    GET: webOnly(async ({ db, userId }) =>
      Response.json({
        messages: result(
          await db
            .from('private_vault_inbox')
            .select('id,sequence,payload')
            .eq('user_id', userId)
            .order('sequence')
            .limit(100),
        ),
      }),
    ),
    DELETE: webOnly(async ({ db, userId, request }) => {
      const body = z
        .object({ ids: z.array(uuid).max(100) })
        .strict()
        .parse(await jsonBody(request));
      ensure(
        await db
          .from('private_vault_inbox')
          .delete()
          .eq('user_id', userId)
          .in('id', body.ids),
      );
      return ok();
    }),
  },
  '/api/private-vault/push-test': {
    // Only for encrypted accounts; others fall through to the gate.
    POST: async (c) => {
      if (!c.encryptedAccount) return null;
      if (c.extension)
        throw new ApiError(
          403,
          'Diese Aktion benötigt eine Website-Anmeldung.',
        );
      z.object({})
        .strict()
        .parse(await jsonBody(c.request));
      return Response.json(await privatePushTest(c.db, c.userId, c.env));
    },
  },
};
