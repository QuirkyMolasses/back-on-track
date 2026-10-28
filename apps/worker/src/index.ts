import { z } from 'zod';
import {
  integrationSettingsSchema,
  integrationStatusSchema,
  integrationCourseSchema,
  pushSubscriptionSchema,
  storedDocumentSchema,
  syncBatchSchema,
} from '../../../packages/domain/src/index';
import { base64url, digest, seal } from '../../../packages/push/src/index';
import { validFeedUrl } from '../../../packages/ilias/src/feed';
import {
  adminClient,
  ApiError,
  ensure,
  result,
  type Admin,
  type Env,
  type Context,
} from './env';
import { settingsFor, applyBatch } from './sync';
import { dispatchPush } from './delivery';
import { pollFeeds } from './feeds';
const uuid = z.string().uuid();
const publicCourse = integrationCourseSchema;
function pushConfigured(env: Env) {
  return Boolean(
    env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT,
  );
}
async function jsonBody(request: Request) {
  if (!request.headers.get('content-type')?.includes('application/json'))
    throw new ApiError(415, 'JSON erwartet.');
  const text = await request.text();
  if (new TextEncoder().encode(text).length > 5_000_000)
    throw new ApiError(413, 'Anfrage zu groß.');
  return JSON.parse(text) as unknown;
}
async function identity(request: Request, env: Env, db: Admin) {
  const token = request.headers
    .get('authorization')
    ?.match(/^Bearer (.+)$/)?.[1];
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
    return { userId: String(connection.user_id), extension: true };
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== env.APP_ORIGIN)
    throw new ApiError(403, 'Website-Origin nicht zugelassen.');
  const verified = await db.auth.getUser(token);
  if (verified.error || !verified.data.user)
    throw new ApiError(401, 'Anmeldung abgelaufen.');
  return { userId: verified.data.user.id, extension: false };
}
async function status(db: Admin, userId: string, env: Env, extension = false) {
  const { row, settings } = await settingsFor(db, userId);
  const courses = z
    .array(publicCourse)
    .parse(
      result(
        await db
          .from('ilias_courses')
          .select(
            'source_id,title,url,course_id,selected,notify,available,last_seen_at',
          )
          .eq('user_id', userId)
          .order('title'),
      ),
    );
  if (extension)
    return {
      settings,
      courses,
      last_checked_at: row.last_checked_at,
      last_success_at: row.last_success_at,
      last_error: row.last_error,
      discovery_coverage: row.discovery_coverage,
    };
  const [devices, events, feeds, connections, deliveries] = await Promise.all([
    db
      .from('push_subscriptions')
      .select('id,label,active,created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    db
      .from('notification_events')
      .select('id,title,category,url,course_id,created_at,read_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('ilias_feed_sources')
      .select(
        'id,course_source_id,enabled,last_success_at,last_checked_at,last_error',
      )
      .eq('user_id', userId),
    db
      .from('extension_connections')
      .select('id,label,extension_id,expires_at,last_used_at,revoked')
      .eq('user_id', userId),
    db
      .from('notification_deliveries')
      .select(
        'id,event_id,device_id,status,attempts,last_status,last_error,updated_at',
      )
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(100),
  ]);
  return integrationStatusSchema.parse({
    settings,
    courses,
    last_checked_at: row.last_checked_at,
    last_success_at: row.last_success_at,
    last_error: row.last_error,
    discovery_coverage: row.discovery_coverage,
    devices: result(devices),
    events: result(events),
    feeds: result(feeds),
    connections: result(connections),
    deliveries: result(deliveries),
    pushConfigured: pushConfigured(env),
    feedConfigured: Boolean(env.SOURCE_ENCRYPTION_KEY),
  });
}
async function api(
  request: Request,
  env: Env,
  ctx: Context,
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/api/config' && request.method === 'GET')
    return Response.json({
      vapidPublicKey: env.VAPID_PUBLIC_KEY ?? null,
      pushConfigured: pushConfigured(env),
      feedConfigured: Boolean(env.SOURCE_ENCRYPTION_KEY),
    });
  const db = adminClient(env);
  const { userId, extension } = await identity(request, env, db);
  const userOnly = () => {
    if (extension)
      throw new ApiError(403, 'Diese Aktion benötigt eine Website-Anmeldung.');
  };
  if (path === '/api/integration' && request.method === 'GET')
    return Response.json(await status(db, userId, env, extension));
  if (path === '/api/integration/settings' && request.method === 'PUT') {
    userOnly();
    const settings = integrationSettingsSchema.parse(await jsonBody(request));
    await settingsFor(db, userId);
    ensure(
      await db
        .from('ilias_integrations')
        .update({ ...settings, updated_at: new Date().toISOString() })
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/discovery' && request.method === 'POST') {
    const data = z
      .object({
        coverage: z.enum(['memberships', 'visible-only']),
        scope: z.literal('favorites').optional(),
        complete: z.boolean(),
        courses: z
          .array(
            z
              .object({
                id: z.string().regex(/^kit:crs:\d+$/),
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
    await settingsFor(db, userId);
    const now = new Date().toISOString();
    // Upsert source metadata only; never overwrite selection, mapping or user course names.
    const known = result(
      await db.from('ilias_courses').select('source_id').eq('user_id', userId),
    ) as { source_id: string }[];
    for (const course of data.courses) {
      if (known.some((c) => c.source_id === course.id))
        ensure(
          await db
            .from('ilias_courses')
            .update({
              title: course.title,
              url: course.url,
              available: true,
              last_seen_at: now,
            })
            .eq('user_id', userId)
            .eq('source_id', course.id),
        );
      else {
        const match = await db
          .from('courses')
          .select('id')
          .eq('user_id', userId)
          .eq('source_id', course.id)
          .is('archived_at', null)
          .maybeSingle();
        ensure(match);
        ensure(
          await db.from('ilias_courses').upsert(
            {
              user_id: userId,
              source_id: course.id,
              title: course.title,
              url: course.url,
              course_id: match.data?.id ?? null,
              last_seen_at: now,
            },
            { onConflict: 'user_id,source_id', ignoreDuplicates: true },
          ),
        );
      }
    }
    if (
      (data.coverage === 'memberships' || data.scope === 'favorites') &&
      data.complete
    )
      for (const previous of known.filter(
        (v) => !data.courses.some((c) => c.id === v.source_id),
      ))
        ensure(
          await db
            .from('ilias_courses')
            .update({ available: false })
            .eq('user_id', userId)
            .eq('source_id', previous.source_id),
        );
    ensure(
      await db
        .from('ilias_integrations')
        .update({ discovery_coverage: data.coverage })
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/courses' && request.method === 'PUT') {
    const data = z
      .object({
        sourceId: z.string().regex(/^kit:crs:\d+$/),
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
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/report' && request.method === 'POST') {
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
    return Response.json({ ok: true });
  }
  if (path === '/api/integration/sync' && request.method === 'POST') {
    const batch = syncBatchSchema.parse(await jsonBody(request));
    if (batch.sourceKey !== 'browser')
      throw new ApiError(400, 'Nur Browser-Synchronisation ist hier erlaubt.');
    batch.checkedAt = new Date().toISOString();
    for (const course of batch.courses)
      for (const doc of course.documents) doc.detectedAt = batch.checkedAt;
    const applied = await applyBatch(db, userId, batch);
    ctx.waitUntil(dispatchPush(env));
    return Response.json(applied);
  }
  if (path === '/api/integration/connections' && request.method === 'POST') {
    userOnly();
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
    const token = `bot_sync_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
    ensure(
      await db.from('extension_connections').insert({
        user_id: userId,
        extension_id: data.extensionId,
        label: data.label,
        token_hash: await digest(token),
      }),
    );
    return Response.json(
      { token },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (path === '/api/integration/connections' && request.method === 'DELETE') {
    userOnly();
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
    return Response.json({ ok: true });
  }
  if (path === '/api/documents' && request.method === 'GET') {
    userOnly();
    return Response.json(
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
    );
  }
  if (path === '/api/documents' && request.method === 'PATCH') {
    userOnly();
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
    if (!course.selected)
      throw new ApiError(409, 'Kurs zuerst zur Synchronisation auswählen.');
    const now = new Date().toISOString();
    const batch = syncBatchSchema.parse({
      version: 2,
      sourceKey: 'browser',
      checkedAt: now,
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
    return Response.json({ ok: true });
  }
  if (path === '/api/devices' && request.method === 'POST') {
    userOnly();
    if (!pushConfigured(env))
      throw new ApiError(503, 'VAPID-Schlüssel noch nicht konfiguriert.');
    const data = z
      .object({
        label: z.string().trim().min(1).max(100),
        subscription: pushSubscriptionSchema,
      })
      .strict()
      .parse(await jsonBody(request));
    const hash = await digest(data.subscription.endpoint);
    const old = await db
      .from('push_subscriptions')
      .select('id,user_id,active')
      .eq('endpoint_hash', hash)
      .maybeSingle();
    ensure(old);
    if (old.data && old.data.user_id !== userId)
      throw new ApiError(
        409,
        'Dieses Browser-Gerät ist noch mit einem anderen Konto verbunden. Dort zuerst entfernen.',
      );
    if (old.data && !old.data.active)
      throw new ApiError(410, 'Push-Abonnement abgelaufen. Neu verbinden.');
    const count = await db
      .from('push_subscriptions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    ensure(count);
    if (!old.data && (count.count ?? 0) >= 10)
      throw new ApiError(409, 'Maximal zehn Push-Geräte.');
    const device = z.object({ id: uuid }).parse(
      result(
        await db
          .from('push_subscriptions')
          .upsert(
            {
              ...old.data,
              user_id: userId,
              endpoint_hash: hash,
              subscription: data.subscription,
              label: data.label,
              active: true,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'endpoint_hash' },
          )
          .select('id')
          .single(),
      ),
    );
    return Response.json({ id: device.id });
  }
  if (path === '/api/devices' && request.method === 'DELETE') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('push_subscriptions')
        .delete()
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/notifications/read' && request.method === 'POST') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('notification_events')
        .update({ read_at: new Date().toISOString() })
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  if (path === '/api/notifications/test' && request.method === 'POST') {
    userOnly();
    if (!pushConfigured(env))
      throw new ApiError(503, 'Push-Backend nicht konfiguriert.');
    const { settings } = await settingsFor(db, userId);
    if (!settings.notifications.enabled || !settings.notifications.push)
      throw new ApiError(409, 'Push-Benachrichtigungen zuerst aktivieren.');
    const recent = await db
      .from('notification_events')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('category', 'Test')
      .gte('created_at', new Date(Date.now() - 60000).toISOString());
    ensure(recent);
    if (recent.count)
      throw new ApiError(429, 'Test erst nach einer Minute wiederholen.');
    ensure(
      await db.from('notification_events').insert({
        user_id: userId,
        event_key: `test:${crypto.randomUUID()}`,
        title: 'Testbenachrichtigung',
        category: 'Test',
        url: 'https://ilias.studium.kit.edu/',
        deliver_push: true,
        previews: false,
      }),
    );
    ctx.waitUntil(dispatchPush(env));
    return Response.json({ ok: true });
  }
  if (path === '/api/feeds' && request.method === 'POST') {
    userOnly();
    if (!env.SOURCE_ENCRYPTION_KEY)
      throw new ApiError(503, 'Feed-Verschlüsselung noch nicht konfiguriert.');
    const data = z
      .object({
        courseSourceId: z.string(),
        url: z.string().max(3000).refine(validFeedUrl),
        consent: z.literal(true),
      })
      .strict()
      .parse(await jsonBody(request));
    const course = await db
      .from('ilias_courses')
      .select('source_id')
      .eq('user_id', userId)
      .eq('source_id', data.courseSourceId)
      .eq('selected', true)
      .maybeSingle();
    ensure(course);
    if (!course.data) throw new ApiError(400, 'Kurs zuerst auswählen.');
    ensure(
      await db.from('ilias_feed_sources').upsert(
        {
          user_id: userId,
          course_source_id: data.courseSourceId,
          url_ciphertext: await seal(data.url, env.SOURCE_ENCRYPTION_KEY),
          enabled: true,
          next_check_at: new Date().toISOString(),
          lease_until: null,
        },
        { onConflict: 'user_id,course_source_id' },
      ),
    );
    ctx.waitUntil(pollFeeds(env).then(() => dispatchPush(env)));
    return Response.json({ ok: true });
  }
  if (path === '/api/feeds' && request.method === 'DELETE') {
    userOnly();
    const data = z
      .object({ id: uuid })
      .strict()
      .parse(await jsonBody(request));
    ensure(
      await db
        .from('ilias_feed_sources')
        .delete()
        .eq('id', data.id)
        .eq('user_id', userId),
    );
    return Response.json({ ok: true });
  }
  throw new ApiError(404, 'API-Endpunkt nicht gefunden.');
}
export default {
  async fetch(request: Request, env: Env, ctx: Context) {
    if (!new URL(request.url).pathname.startsWith('/api/'))
      return env.ASSETS.fetch(request);
    const origin = request.headers.get('origin');
    const allowed =
      !origin ||
      origin === env.APP_ORIGIN ||
      /^chrome-extension:\/\/[a-p]{32}$/.test(origin);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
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
      })(),
    );
  },
};
