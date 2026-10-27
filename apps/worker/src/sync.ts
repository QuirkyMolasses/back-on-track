import { z } from 'zod';
import {
  DEFAULT_SYNC_RULES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  emptyWorkspace,
  integrationSettingsSchema,
  storedDocumentSchema,
  documentInputSchema,
  synchronizeDocuments,
  notificationAllowed,
  workspaceSchema,
  type SyncBatch,
  type StoredDocument,
} from '../../../packages/domain/src/index';
import { result, ensure, ApiError, type Admin } from './env';
export async function settingsFor(db: Admin, userId: string) {
  const first = await db
    .from('ilias_integrations')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  ensure(first);
  if (!first.data) {
    ensure(
      await db.from('ilias_integrations').upsert(
        {
          user_id: userId,
          rules: DEFAULT_SYNC_RULES,
          notifications: DEFAULT_NOTIFICATION_PREFERENCES,
        },
        { onConflict: 'user_id', ignoreDuplicates: true },
      ),
    );
  }
  const row = z
    .object({
      rules: z.unknown(),
      notifications: z.unknown(),
      automatic: z.boolean(),
      interval_minutes: z.number(),
      last_checked_at: z.string().nullable(),
      last_success_at: z.string().nullable(),
      last_error: z.string().nullable(),
      discovery_coverage: z.enum(['memberships', 'visible-only']),
    })
    .parse(
      result(
        await db
          .from('ilias_integrations')
          .select('*')
          .eq('user_id', userId)
          .single(),
      ),
    );
  return {
    row,
    settings: integrationSettingsSchema.parse({
      rules: row.rules,
      notifications: row.notifications,
      automatic: row.automatic,
      interval_minutes: row.interval_minutes,
    }),
  };
}
const remoteSchema = z.object({
  revision: z.number().int().nonnegative(),
  workspace: workspaceSchema.nullable(),
});
const catalogSchema = z.array(
  z.object({
    source_id: z.string(),
    selected: z.boolean(),
    course_id: z.string().nullable(),
    notify: z.boolean(),
    title: z.string(),
    url: z.string(),
  }),
);
export async function applyBatch(
  db: Admin,
  userId: string,
  batch: SyncBatch,
  correction?: {
    courseSourceId: string;
    sourceId: string;
    overrides: StoredDocument['overrides'];
  },
) {
  const { settings } = await settingsFor(db, userId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = remoteSchema.parse(
      result(await db.rpc('read_sync_workspace', { owner_id: userId })),
    );
    const catalog = catalogSchema.parse(
      result(
        await db
          .from('ilias_courses')
          .select('source_id,selected,course_id,notify,title,url')
          .eq('user_id', userId),
      ),
    );
    const baseline = result(
      await db
        .from('ilias_baselines')
        .select('course_source_id')
        .eq('user_id', userId)
        .eq('source_key', batch.sourceKey),
    ) as { course_source_id: string }[];
    const stored = z
      .array(z.object({ data: storedDocumentSchema }))
      .parse(
        result(
          await db.from('ilias_documents').select('data').eq('user_id', userId),
        ),
      )
      .map((v) => v.data);
    if (correction) {
      const target = stored.find(
        (d) =>
          d.courseSourceId === correction.courseSourceId &&
          d.id === correction.sourceId,
      );
      if (!target) throw new ApiError(404, 'Dokument nicht gefunden.');
      target.overrides = { ...target.overrides, ...correction.overrides };
      batch = {
        ...batch,
        courses: batch.courses.map((c) => ({
          ...c,
          documents: stored
            .filter((d) => d.courseSourceId === c.id)
            .map((d) => documentInputSchema.strip().parse(d)),
        })),
      };
    }
    const workspace = remote.workspace ?? emptyWorkspace();
    const merged = synchronizeDocuments({
      workspace,
      batch,
      existing: stored,
      states: catalog.map((c) => ({
        sourceId: c.source_id,
        selected: c.selected,
        courseId: c.course_id,
        baseline: baseline.some((b) => b.course_source_id === c.source_id),
      })),
      rules: settings.rules,
    });
    const events = merged.events.map((e) => {
      const allowed = notificationAllowed(
        settings.notifications,
        e.category,
        catalog.find((c) => c.source_id === e.courseSourceId)?.notify ?? false,
      );
      return {
        ...e,
        deliverPush: allowed && settings.notifications.push,
        desktop: allowed && settings.notifications.desktop,
        previews: settings.notifications.previews,
      };
    });
    const baselines = batch.courses
      .filter(
        (c) =>
          c.complete && catalog.some((v) => v.source_id === c.id && v.selected),
      )
      .map((c) => ({
        courseSourceId: c.id,
        sourceKey: batch.sourceKey,
        at: batch.checkedAt,
      }));
    const saved = await db.rpc('commit_ilias_sync', {
      owner_id: userId,
      expected_revision: remote.revision,
      payload: merged.workspace,
      documents: merged.documents,
      events,
      baselines,
    });
    if (saved.error?.message.includes('revision_conflict') && attempt < 2)
      continue;
    const revision = z.number().parse(result(saved));
    const warnings = batch.courses.flatMap((c) => c.warnings);
    ensure(
      await db
        .from('ilias_integrations')
        .update({
          last_checked_at: batch.checkedAt,
          ...(batch.courses.length && batch.courses.every((c) => c.complete)
            ? { last_success_at: batch.checkedAt }
            : {}),
          last_error: warnings.length
            ? warnings.join(' ').slice(0, 2000)
            : null,
        })
        .eq('user_id', userId),
    );
    return {
      revision,
      events: events.filter((e) => e.desktop),
      documents: merged.documents.length,
    };
  }
  throw new Error('Concurrent synchronization; retry later');
}
