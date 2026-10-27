import { z } from 'zod';
import {
  documentInputSchema,
  syncRuleSchema,
  notificationPreferencesSchema,
} from './integration';
import { dateSchema, iliasUrlSchema } from './model';
const timestamp = z.string();
export const storedDocumentSchema = documentInputSchema
  .extend({
    courseSourceId: z.string(),
    courseId: z.string().uuid(),
    taskId: z.string().uuid().nullable(),
    category: z.string().max(100),
    relevant: z.boolean(),
    confidence: z.number().min(0).max(1),
    needsReview: z.boolean(),
    firstSeenAt: timestamp,
    lastSeenAt: timestamp,
    missing: z.boolean(),
    overrides: z
      .object({
        relevant: z.boolean().optional(),
        category: z.string().trim().min(1).max(100).optional(),
        uploadedOn: dateSchema.nullable().optional(),
        taskKey: z.string().max(150).optional(),
      })
      .strict(),
  })
  .strict();
export const integrationCourseSchema = z.object({
  source_id: z.string().regex(/^kit:crs:\d+$/),
  title: z.string().max(300),
  url: iliasUrlSchema,
  course_id: z.string().uuid().nullable(),
  selected: z.boolean(),
  notify: z.boolean(),
  available: z.boolean(),
  last_seen_at: timestamp,
});
export const integrationSettingsSchema = z
  .object({
    rules: z.array(syncRuleSchema).max(100),
    notifications: notificationPreferencesSchema,
    automatic: z.boolean(),
    interval_minutes: z.number().int().min(60).max(1440),
  })
  .strict();
export const integrationStatusSchema = z.object({
  settings: integrationSettingsSchema,
  last_checked_at: timestamp.nullable(),
  last_success_at: timestamp.nullable(),
  last_error: z.string().nullable(),
  discovery_coverage: z.enum(['memberships', 'visible-only']),
  courses: z.array(integrationCourseSchema),
  devices: z.array(
    z.object({
      id: z.string().uuid(),
      label: z.string(),
      active: z.boolean(),
      created_at: timestamp,
    }),
  ),
  events: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      category: z.string(),
      url: iliasUrlSchema,
      course_id: z.string().uuid().nullable(),
      created_at: timestamp,
      read_at: timestamp.nullable(),
    }),
  ),
  feeds: z.array(
    z.object({
      id: z.string().uuid(),
      course_source_id: z.string(),
      enabled: z.boolean(),
      last_success_at: timestamp.nullable(),
      last_checked_at: timestamp.nullable(),
      last_error: z.string().nullable(),
    }),
  ),
  connections: z.array(
    z.object({
      id: z.string().uuid(),
      label: z.string(),
      extension_id: z.string(),
      expires_at: timestamp,
      last_used_at: timestamp.nullable(),
      revoked: z.boolean(),
    }),
  ),
  deliveries: z
    .array(
      z.object({
        id: z.string(),
        event_id: z.string(),
        device_id: z.string(),
        status: z.string(),
        attempts: z.number(),
        last_status: z.number().nullable(),
        last_error: z.string().nullable(),
        updated_at: z.string(),
      }),
    )
    .optional(),
  pushConfigured: z.boolean(),
  feedConfigured: z.boolean(),
});
export type IntegrationStatus = z.infer<typeof integrationStatusSchema>;
