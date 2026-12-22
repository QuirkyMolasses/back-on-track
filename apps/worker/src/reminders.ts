// Daily check-in reminders. The server knows only whether the reminder is
// on and at what time; the push says "your check-in is ready" and the app
// shows the details, decrypted in the browser.
import { z } from 'zod';
import { createPushRequest } from '../../../packages/push/src/index';
import { ensure, result, type Admin, type Env } from './env';

export const reminderSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  /** Minutes after midnight in the time zone, e.g. 480 for 08:00. */
  minuteOfDay: z.number().int().min(0).max(1439),
  timeZone: z
    .string()
    .min(1)
    .max(64)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, 'Unknown time zone'),
});
export type ReminderSettings = z.infer<typeof reminderSettingsSchema>;

export const DEFAULT_REMINDER: ReminderSettings = {
  enabled: false,
  minuteOfDay: 8 * 60,
  timeZone: 'Europe/Berlin',
};

export async function readReminder(
  db: Admin,
  userId: string,
): Promise<ReminderSettings> {
  const read = await db
    .from('daily_reminders')
    .select('enabled,minute_of_day,time_zone')
    .eq('user_id', userId)
    .maybeSingle();
  ensure(read);
  const row = z
    .object({
      enabled: z.boolean(),
      minute_of_day: z.number(),
      time_zone: z.string(),
    })
    .nullable()
    .parse(read.data);
  return row
    ? {
        enabled: row.enabled,
        minuteOfDay: row.minute_of_day,
        timeZone: row.time_zone,
      }
    : DEFAULT_REMINDER;
}

export async function saveReminder(
  db: Admin,
  userId: string,
  settings: ReminderSettings,
) {
  ensure(
    await db.from('daily_reminders').upsert(
      {
        user_id: userId,
        enabled: settings.enabled,
        minute_of_day: settings.minuteOfDay,
        time_zone: settings.timeZone,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' },
    ),
  );
}

const claimedSchema = z.array(
  z.object({
    user_id: z.string(),
    devices: z.array(z.object({ id: z.string(), subscription: z.unknown() })),
  }),
);

/** Sends the reminders that are due now; each at most once a day. */
export async function dispatchDailyReminders(
  env: Env,
  db: Admin,
  fetcher: typeof fetch = fetch,
) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT)
    return 0;
  const claimed = claimedSchema.parse(
    result(await db.rpc('claim_daily_reminders')),
  );
  let sent = 0;
  for (const owner of claimed)
    for (const device of owner.devices) {
      const eventId = crypto.randomUUID();
      try {
        const request = await createPushRequest(
          device.subscription,
          {
            version: 1,
            eventId,
            title: 'Back on Track',
            body: 'Dein täglicher Check-in ist bereit. · Your daily check-in is ready.',
            url: env.APP_ORIGIN + '/#overview',
            tag: 'bot:daily-check-in',
          },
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
          signal: AbortSignal.timeout(10_000),
        });
        if (response.ok) sent++;
        if (response.status === 404 || response.status === 410)
          ensure(
            await db
              .from('push_subscriptions')
              .update({ active: false })
              .eq('user_id', owner.user_id)
              .eq('id', device.id),
          );
      } catch {
        // One unreachable device does not stop the others.
      }
    }
  return sent;
}
