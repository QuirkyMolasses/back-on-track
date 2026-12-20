import { z } from 'zod';
import { createPushRequest } from '../../../packages/push/src/index';
import { ApiError, result, ensure, type Admin, type Env } from './env';
export async function privatePushTest(
  db: Admin,
  owner: string,
  env: Env,
  fetcher: typeof fetch = fetch,
) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT)
    throw new ApiError(503, 'Push service is not configured.');
  const claimed = await db.rpc('claim_private_push_test', { owner_id: owner });
  if (claimed.error?.message.includes('private_push_rate_limit'))
    throw new ApiError(429, 'Wait one minute before another push test.');
  const devices = z
    .array(z.object({ id: z.string(), subscription: z.unknown() }))
    .parse(result(claimed));
  if (!devices.length)
    throw new ApiError(409, 'Register an active push device first.');
  const eventId = crypto.randomUUID();
  let sent = 0;
  for (const device of devices) {
    const message = {
      version: 1,
      eventId,
      title: 'Back on Track',
      body: 'Verschlüsselte Inhalte sind zum Öffnen bereit.',
      url: env.APP_ORIGIN + '/#settings',
      tag: 'bot:' + eventId,
    };
    const request = await createPushRequest(device.subscription, message, {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT,
    });
    const response = await fetcher(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) sent++;
    if (response.status === 404 || response.status === 410)
      ensure(
        await db
          .from('push_subscriptions')
          .update({ active: false })
          .eq('user_id', owner)
          .eq('id', device.id),
      );
  }
  return { ok: true, sent };
}
