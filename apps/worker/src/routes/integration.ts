// The ILIAS integration: settings, course selection, the extension's sync
// reports, file checks and per-document overrides.
import { z } from 'zod';
import {
  fileCheckRequestSchema,
  integrationSettingsSchema,
  localClassificationRequestSchema,
  materialSourceId,
  materialSourcesSchema,
  storedDocumentSchema,
  syncBatchSchema,
} from '../../../../packages/domain/src/index';
import { base64url, digest } from '../../../../packages/push/src/index';
import { dispatchPush } from '../delivery';
import { ApiError, ensure, result } from '../env';
import {
  applyFileCheck,
  fileCheckDetails,
  fileCheckStatuses,
} from '../file-checks';
import {
  jsonBody,
  ok,
  uuid,
  webOnly,
  type Routes,
  type VaultContext,
} from '../http';
import { integrationStatus } from '../integration-status';
import { applyBatch, reclassifyDocuments, settingsFor } from '../sync';

const courseSourceId = z.string().regex(/^kit:crs:\d+$/);
const foreignAccount = 'Verbindung gehört zu einem anderen Konto.';

export const integrationRoutes: Routes<VaultContext> = {
  '/api/integration': {
    GET: async ({ db, userId, env, extension }) =>
      Response.json(await integrationStatus(db, userId, env, extension)),
  },
  '/api/integration/settings': {
    PUT: webOnly(async ({ db, userId, request }) => {
      const settings = integrationSettingsSchema.parse(await jsonBody(request));
      await settingsFor(db, userId);
      ensure(
        await db
          .from('ilias_integrations')
          .update({ ...settings, updated_at: new Date().toISOString() })
          .eq('user_id', userId),
      );
      await reclassifyDocuments(db, userId);
      return ok();
    }),
  },
  '/api/integration/material-sources': {
    PUT: webOnly(async ({ db, userId, request }) => {
      const data = z
        .object({
          sourceId: courseSourceId,
          materialSources: materialSourcesSchema,
        })
        .strict()
        .parse(await jsonBody(request));
      for (const role of [
        'lectures',
        'exercises',
        'worksheets',
        'tutorials',
        'tutorialSheets',
      ] as const) {
        const choice = data.materialSources[role];
        if (!choice) continue;
        const id = choice.url && materialSourceId(choice.url);
        if (id?.startsWith('kit:crs:') && id !== data.sourceId)
          throw new ApiError(
            400,
            'Bitte einen Materialordner dieses Kurses wählen.',
          );
      }
      const { lectures, exercises } = data.materialSources;
      if (lectures.url && lectures.url === exercises.url)
        throw new ApiError(
          400,
          'Bitte unterschiedliche Ordner für Vorlesungen und Übungen wählen.',
        );
      await reclassifyDocuments(db, userId, data);
      return ok();
    }),
  },
  '/api/integration/discovery': {
    // The extension reports the user's ILIAS favourites.
    POST: async ({ db, userId, request }) => {
      const data = z
        .object({
          coverage: z.enum(['memberships', 'visible-only']),
          scope: z.literal('favorites').optional(),
          complete: z.boolean(),
          sourceFound: z.boolean().optional(),
          accountId: uuid.optional(),
          emptyConfirmed: z.boolean().optional(),
          courses: z
            .array(
              z
                .object({
                  id: courseSourceId,
                  title: z.string().trim().min(1).max(300),
                  url: z
                    .string()
                    .url()
                    .refine((v) =>
                      /^https:\/\/ilias\.studium\.kit\.edu\/goto\.php\/crs\/\d+$/.test(
                        v,
                      ),
                    ),
                })
                .strict(),
            )
            .max(500),
        })
        .strict()
        .parse(await jsonBody(request));
      if (data.accountId && data.accountId !== userId)
        throw new ApiError(403, foreignAccount);
      await settingsFor(db, userId);
      if (data.scope !== 'favorites')
        throw new ApiError(400, 'Bitte die aktuelle Erweiterung verwenden.');
      // An empty list only counts when the extension saw the list itself.
      const confirmed =
        (data.sourceFound ?? data.courses.length > 0) &&
        (data.courses.length > 0 || data.emptyConfirmed === true);
      if (!confirmed)
        throw new ApiError(
          400,
          'Favoriten konnten nicht sicher gelesen werden. Vorhandene Kurse bleiben erhalten.',
        );
      const revision = result(
        await db.rpc('reconcile_favourites', {
          owner_id: userId,
          inventory: data.courses,
          complete: data.complete,
          confirmed,
        }),
      );
      return Response.json({ ok: true, revision });
    },
  },
  '/api/integration/courses': {
    PUT: async ({ db, userId, request }) => {
      const data = z
        .object({
          sourceId: courseSourceId,
          selected: z.boolean(),
          notify: z.boolean(),
          courseId: uuid.nullable(),
        })
        .strict()
        .parse(await jsonBody(request));
      if (data.courseId) {
        const owned = await db
          .from('courses')
          .select('id')
          .eq('id', data.courseId)
          .eq('user_id', userId)
          .is('archived_at', null)
          .maybeSingle();
        ensure(owned);
        if (!owned.data) throw new ApiError(403, 'Unbekannter Zielkurs.');
      }
      ensure(
        await db
          .from('ilias_courses')
          .update({
            selected: data.selected,
            notify: data.notify,
            course_id: data.courseId,
          })
          .eq('user_id', userId)
          .eq('source_id', data.sourceId),
      );
      return ok();
    },
  },
  '/api/integration/report': {
    POST: async ({ db, userId, request }) => {
      const data = z
        .object({ error: z.string().max(2000) })
        .strict()
        .parse(await jsonBody(request));
      await settingsFor(db, userId);
      ensure(
        await db
          .from('ilias_integrations')
          .update({
            last_checked_at: new Date().toISOString(),
            last_error: data.error,
          })
          .eq('user_id', userId),
      );
      return ok();
    },
  },
  '/api/integration/local-classification': {
    POST: async ({ db, userId, request }) => {
      const data = localClassificationRequestSchema.parse(
        await jsonBody(request),
      );
      if (data.accountId !== userId) throw new ApiError(403, foreignAccount);
      const applied = await applyBatch(
        db,
        userId,
        {
          version: 2,
          sourceKey: 'local-ai',
          checkedAt: new Date().toISOString(),
          courses: [],
        },
        undefined,
        data.requestId,
        undefined,
        data.items,
      );
      return Response.json({
        revision: applied.revision,
        applied: applied.localAiApplied ?? [],
      });
    },
  },
  '/api/integration/sync': {
    POST: async ({ db, userId, env, ctx, request }) => {
      const raw = z
        .object({ requestId: uuid.optional(), accountId: uuid.optional() })
        .passthrough()
        .parse(await jsonBody(request));
      const { requestId, accountId, ...payload } = raw;
      if (accountId && accountId !== userId)
        throw new ApiError(
          403,
          'Die Erweiterung ist mit einem anderen Konto verbunden. Bitte neu verbinden.',
        );
      const batch = syncBatchSchema.parse(payload);
      if (batch.sourceKey !== 'browser')
        throw new ApiError(
          400,
          'Nur Browser-Synchronisation ist hier erlaubt.',
        );
      // The server's clock decides when something was detected.
      batch.checkedAt = new Date().toISOString();
      for (const course of batch.courses)
        for (const doc of course.documents) doc.detectedAt = batch.checkedAt;
      const applied = await applyBatch(db, userId, batch, undefined, requestId);
      ctx.waitUntil(dispatchPush(env));
      return Response.json(applied);
    },
  },
  '/api/integration/file-checks': {
    GET: async ({ db, userId }) =>
      Response.json({ courses: await fileCheckStatuses(db, userId) }),
    POST: async ({ db, userId, env, ctx, request }) => {
      const applied = await applyFileCheck(
        db,
        userId,
        fileCheckRequestSchema.parse(await jsonBody(request, 10_000_000)),
      );
      ctx.waitUntil(dispatchPush(env));
      return Response.json(applied);
    },
  },
  '/api/integration/file-checks/details': {
    GET: webOnly(async ({ db, userId, url }) => {
      const courseId = courseSourceId.parse(
        url.searchParams.get('courseSourceId'),
      );
      return Response.json(await fileCheckDetails(db, userId, courseId));
    }),
  },
  '/api/documents': {
    GET: webOnly(async ({ db, userId }) =>
      Response.json(
        z
          .array(z.object({ data: storedDocumentSchema }))
          .parse(
            result(
              await db
                .from('ilias_documents')
                .select('data')
                .eq('user_id', userId),
            ),
          )
          .map((v) => v.data),
      ),
    ),
    PATCH: webOnly(async ({ db, userId, request }) => {
      const data = z
        .object({
          courseSourceId: z.string(),
          sourceId: z.string(),
          overrides: storedDocumentSchema.shape.overrides,
        })
        .strict()
        .parse(await jsonBody(request));
      const course = z
        .object({ title: z.string(), url: z.string(), selected: z.boolean() })
        .parse(
          result(
            await db
              .from('ilias_courses')
              .select('title,url,selected')
              .eq('user_id', userId)
              .eq('source_id', data.courseSourceId)
              .single(),
          ),
        );
      // An override is applied as an empty batch for its course.
      const batch = syncBatchSchema.parse({
        version: 2,
        sourceKey: 'browser',
        checkedAt: new Date().toISOString(),
        courses: [
          {
            id: data.courseSourceId,
            title: course.title,
            url: course.url,
            complete: false,
            documents: [],
            warnings: [],
          },
        ],
      });
      await applyBatch(db, userId, batch, data);
      return ok();
    }),
  },
};

/** Extension connections: allowed even for encrypted accounts. */
export const connectionRoutes: Routes<VaultContext> = {
  '/api/integration/connections': {
    POST: webOnly(async ({ db, userId, request, encryptedAccount }) => {
      const data = z
        .object({
          extensionId: z.string().regex(/^[a-p]{32}$/),
          label: z.string().trim().min(1).max(100),
        })
        .strict()
        .parse(await jsonBody(request));
      const count = await db
        .from('extension_connections')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('revoked', false);
      ensure(count);
      if ((count.count ?? 0) >= 10)
        throw new ApiError(
          409,
          'Maximal zehn Verbindungen. Alte Verbindung zuerst widerrufen.',
        );
      // Only a hash of the token is stored; the token is shown once.
      const token = `bot_sync_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
      const createdConnection = z.object({ id: uuid }).parse(
        result(
          await db
            .from('extension_connections')
            .insert({
              user_id: userId,
              extension_id: data.extensionId,
              label: encryptedAccount ? 'Encrypted connection' : data.label,
              token_hash: await digest(token),
            })
            .select('id')
            .single(),
        ),
      );
      return Response.json(
        { token, id: createdConnection.id },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }),
    DELETE: webOnly(async ({ db, userId, request }) => {
      const data = z
        .object({ id: uuid })
        .strict()
        .parse(await jsonBody(request));
      ensure(
        await db
          .from('extension_connections')
          .update({ revoked: true })
          .eq('user_id', userId)
          .eq('id', data.id),
      );
      return ok();
    }),
  },
};
