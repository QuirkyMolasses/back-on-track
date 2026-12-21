// The ILIAS integration's state for the app (or a reduced view for the
// extension): settings, courses, devices, notifications and feeds.
import { z } from 'zod';
import {
  integrationCourseSchema,
  integrationStatusSchema,
} from '../../../packages/domain/src/index';
import { result, type Admin, type Env } from './env';
import { fileCheckStatuses } from './file-checks';
import { pushConfigured } from './http';
import { settingsFor } from './sync';

export async function integrationStatus(
  db: Admin,
  userId: string,
  env: Env,
  extension = false,
) {
  const { row, settings } = await settingsFor(db, userId);
  const courses = z
    .array(integrationCourseSchema)
    .parse(
      result(
        await db
          .from('ilias_courses')
          .select(
            'source_id,title,url,course_id,selected,notify,available,last_seen_at,folders,material_sources',
          )
          .eq('user_id', userId)
          .order('title'),
      ),
    );
  if (extension)
    return {
      accountId: userId,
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
    fileChecks: await fileCheckStatuses(db, userId),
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
