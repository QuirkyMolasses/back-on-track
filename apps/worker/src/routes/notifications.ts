// Push devices, notification events and ILIAS feeds.
import { z } from 'zod';
import {
  readReminder,
  reminderSettingsSchema,
  saveReminder,
} from '../reminders';
import { pushSubscriptionSchema } from '../../../../packages/domain/src/index';
import { validFeedUrl } from '../../../../packages/ilias/src/feed';
import { digest, seal } from '../../../../packages/push/src/index';
import { dispatchPush } from '../delivery';
import { ApiError, ensure, result } from '../env';
import { pollFeeds } from '../feeds';
import {
  jsonBody,
  ok,
  pushConfigured,
  uuid,
  webOnly,
  type Routes,
  type VaultContext,
} from '../http';
import { saveStudySignal } from '../study-signal';
import { settingsFor } from '../sync';

const idBody = z.object({ id: uuid }).strict();

/** Push devices: allowed even for encrypted accounts. */
export const deviceRoutes: Routes<VaultContext> = {
  '/api/reminders': {
    GET: webOnly(async ({ db, userId }) =>
      Response.json(await readReminder(db, userId)),
    ),
    PUT: webOnly(async ({ db, userId, request }) => {
      const settings = reminderSettingsSchema.parse(await jsonBody(request));
      await saveReminder(db, userId, settings);
      return Response.json(settings);
    }),
  },

  // Encrypted for the account's phones, which read it without a sign-in.
  '/api/study-time': {
    PUT: webOnly(async ({ db, userId, request }) => {
      await saveStudySignal(db, userId, await jsonBody(request, 1_000));
      return ok();
    }),
  },

  '/api/devices': {
    POST: webOnly(async ({ db, userId, env, request, encryptedAccount }) => {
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
                label: encryptedAccount ? 'Encrypted device' : data.label,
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
    }),
    DELETE: webOnly(async ({ db, userId, request }) => {
      const data = idBody.parse(await jsonBody(request));
      ensure(
        await db
          .from('push_subscriptions')
          .delete()
          .eq('id', data.id)
          .eq('user_id', userId),
      );
      return ok();
    }),
  },
};

export const notificationRoutes: Routes<VaultContext> = {
  '/api/notifications/read': {
    POST: webOnly(async ({ db, userId, request }) => {
      const data = idBody.parse(await jsonBody(request));
      ensure(
        await db
          .from('notification_events')
          .update({ read_at: new Date().toISOString() })
          .eq('id', data.id)
          .eq('user_id', userId),
      );
      return ok();
    }),
  },
  '/api/notifications/test': {
    POST: webOnly(async ({ db, userId, env, ctx }) => {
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
      return ok();
    }),
  },
  '/api/feeds': {
    POST: webOnly(async ({ db, userId, env, ctx, request }) => {
      if (!env.SOURCE_ENCRYPTION_KEY)
        throw new ApiError(
          503,
          'Feed-Verschlüsselung noch nicht konfiguriert.',
        );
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
      // The feed URL contains a private token, so it is stored sealed.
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
      return ok();
    }),
    DELETE: webOnly(async ({ db, userId, request }) => {
      const data = idBody.parse(await jsonBody(request));
      ensure(
        await db
          .from('ilias_feed_sources')
          .delete()
          .eq('id', data.id)
          .eq('user_id', userId),
      );
      return ok();
    }),
  },
};
