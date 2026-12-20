import { z } from 'zod';
import {
  pushMessage,
  retryAt,
  notificationPreferencesSchema,
  notificationAllowed,
} from '../../../packages/domain/src/index';
import { createPushRequest } from '../../../packages/push/src/index';
import { adminClient, result, ensure, type Env } from './env';
const jobSchema = z.object({
  delivery: z.object({
    id: z.string(),
    lease_token: z.string(),
    attempts: z.number(),
  }),
  event: z.object({
    id: z.string(),
    user_id: z.string(),
    course_source_id: z.string().nullable(),
    document_source_id: z.string().nullable().optional(),
    title: z.string(),
    category: z.string(),
    url: z.string(),
    previews: z.boolean(),
  }),
  device: z.object({ id: z.string(), subscription: z.unknown() }),
});
export async function dispatchPush(env: Env, fetcher: typeof fetch = fetch) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT)
    return;
  const db = adminClient(env);
  const jobs = z
    .array(jobSchema)
    .parse(result(await db.rpc('claim_push_jobs', { batch_size: 5 })));
  // Serial delivery bounds endpoint concurrency and runtime/subrequest usage.
  for (const job of jobs) {
    let status = 'retry',
      httpStatus: number | null = null,
      retryAfter = 0;
    try {
      const preferencesRow = z
        .object({ notifications: notificationPreferencesSchema })
        .parse(
          result(
            await db
              .from('ilias_integrations')
              .select('notifications')
              .eq('user_id', job.event.user_id)
              .single(),
          ),
        );
      let courseEnabled = true;
      if (job.event.course_source_id) {
        const course = z
          .object({ notify: z.boolean(), selected: z.boolean() })
          .nullable()
          .parse(
            result(
              await db
                .from('ilias_courses')
                .select('notify,selected')
                .eq('user_id', job.event.user_id)
                .eq('source_id', job.event.course_source_id)
                .single(),
            ),
          );
        courseEnabled = Boolean(course?.notify && course.selected);
      }
      const preferences = preferencesRow.notifications;
      if (
        !preferences.enabled ||
        !preferences.push ||
        (job.event.category !== 'Test' &&
          !notificationAllowed(preferences, job.event.category, courseEnabled))
      ) {
        ensure(
          await db
            .from('notification_deliveries')
            .update({
              status: 'skipped',
              last_error: 'Notification preferences disabled delivery',
              lease_until: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', job.delivery.id)
            .eq('lease_token', job.delivery.lease_token),
        );
        continue;
      }
      const message = pushMessage(
        { ...job.event, documentSourceId: job.event.document_source_id },
        job.event.previews && preferences.previews,
      );
      const request = await createPushRequest(
        job.device.subscription,
        message,
        {
          publicKey: env.VAPID_PUBLIC_KEY,
          privateKey: env.VAPID_PRIVATE_KEY,
          subject: env.VAPID_SUBJECT,
        },
      );
      const response = await fetcher(request.url, {
        method: 'POST',
        headers: request.headers,
        body: request.body,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      httpStatus = response.status;
      status = response.ok
        ? 'sent'
        : [404, 410].includes(response.status)
          ? 'expired'
          : [408, 429].includes(response.status) || response.status >= 500
            ? 'retry'
            : 'failed';
      const raw = response.headers.get('Retry-After');
      if (raw) {
        const seconds = Number(raw);
        retryAfter = Number.isFinite(seconds)
          ? seconds
          : Math.max(0, (Date.parse(raw) - Date.now()) / 1000);
      }
    } catch {
      status = 'retry';
    }
    if (job.delivery.attempts >= 5 && status === 'retry') status = 'failed';
    ensure(
      await db
        .from('notification_deliveries')
        .update({
          status,
          last_status: httpStatus,
          last_error:
            status === 'sent'
              ? null
              : status === 'expired'
                ? 'Subscription expired'
                : 'Push delivery failed',
          next_attempt_at: new Date(
            retryAt(job.delivery.attempts, Date.now(), retryAfter),
          ).toISOString(),
          lease_until: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.delivery.id)
        .eq('lease_token', job.delivery.lease_token),
    );
    if (status === 'expired')
      ensure(
        await db
          .from('push_subscriptions')
          .update({ active: false })
          .eq('id', job.device.id),
      );
  }
}
