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
  materialSourcesSchema,
  emptyMaterialSources,
  materialFolderSchema,
  validLocalClassification,
  mergeMaterialDiscovery,
  type LocalClassificationPatch,
  type MaterialSources,
  type SyncBatch,
  type StoredDocument,
  type NewDocumentEvent,
} from '../../../packages/domain/src/index';
import { result, ensure, ApiError, type Admin } from './env';
import { localClassificationBatch } from './local-classification';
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
      workspace_sync_version: z.number().int().default(0),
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
    available: z.boolean().default(true),
    course_id: z.string().nullable(),
    notify: z.boolean(),
    title: z.string(),
    url: z.string(),
    material_sources: materialSourcesSchema.default(emptyMaterialSources),
    folders: z.array(materialFolderSchema).default([]),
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
  requestId?: string,
  sources?: { sourceId: string; materialSources: MaterialSources },
  localSuggestions?: LocalClassificationPatch[],
) {
  const { settings } = await settingsFor(db, userId);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (requestId) {
      const prior = await db
        .from('workspace_requests')
        .select('result')
        .eq('user_id', userId)
        .eq('id', requestId)
        .maybeSingle();
      ensure(prior);
      if (prior.data)
        return prior.data.result as {
          revision: number;
          events: (NewDocumentEvent & { previews: boolean })[];
          documents: number;
          acceptedCourseIds: string[];
          added: number;
          updated: number;
          localAiApplied?: string[];
        };
    }
    const remote = remoteSchema.parse(
      result(await db.rpc('read_sync_workspace', { owner_id: userId })),
    );
    const catalog = catalogSchema.parse(
      result(
        await db
          .from('ilias_courses')
          .select(
            'source_id,selected,available,course_id,notify,title,url,material_sources,folders',
          )
          .eq('user_id', userId),
      ),
    );
    if (sources) {
      const requested = sources;
      const target = catalog.find(
        (c) => c.source_id === requested.sourceId && c.available,
      );
      if (!target) throw new ApiError(404, 'Kurs nicht gefunden.');
      target.material_sources = {
        ...target.material_sources,
        ...sources.materialSources,
        ...(target.material_sources.discovery
          ? { discovery: target.material_sources.discovery }
          : {}),
      };
      sources = { ...sources, materialSources: target.material_sources };
    }
    const discoveryChoices: {
      sourceId: string;
      materialSources: MaterialSources;
    }[] = [];
    for (const course of batch.courses) {
      const target = catalog.find(
        (c) => c.source_id === course.id && c.available,
      );
      if (
        target &&
        course.sourceDiscovery &&
        (!target.material_sources.discovery ||
          course.sourceDiscovery.checkedAt >=
            target.material_sources.discovery.checkedAt)
      ) {
        target.material_sources = {
          ...target.material_sources,
          discovery: mergeMaterialDiscovery(
            target.material_sources.discovery,
            course.sourceDiscovery,
          ),
        };
        discoveryChoices.push({
          sourceId: course.id,
          materialSources: target.material_sources,
        });
      }
    }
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
    let localAiApplied: string[] | undefined;
    if (localSuggestions) {
      const resolved = localClassificationBatch(
        catalog,
        stored,
        localSuggestions,
        batch.checkedAt,
      );
      batch = resolved.batch;
      localAiApplied = resolved.accepted;
      if (!localAiApplied.length)
        return {
          revision: remote.revision,
          events: [],
          documents: 0,
          acceptedCourseIds: [],
          added: 0,
          updated: 0,
          localAiApplied,
        };
    } else {
      // A normal scan must retain an unchanged folder's local hint, but a move
      // or rename invalidates it. Confirmed source choices are never changed.
      batch = {
        ...batch,
        courses: batch.courses.map((course) => ({
          ...course,
          ...(course.folders
            ? {
                folders: course.folders.map((folder) => {
                  const old = catalog
                    .find((c) => c.source_id === course.id)
                    ?.folders.find((f) => f.id === folder.id);
                  const hint =
                    folder.localClassification ?? old?.localClassification;
                  const current = { ...folder };
                  delete current.localClassification;
                  if (
                    hint &&
                    validLocalClassification({
                      ...folder,
                      localClassification: hint,
                    })
                  )
                    current.localClassification = hint;
                  return current;
                }),
              }
            : {}),
        })),
      };
    }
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
    if (
      batch.courses.some(
        (c) =>
          !catalog.some((known) => known.source_id === c.id && known.available),
      )
    )
      throw new ApiError(
        409,
        'Dieser Kurs ist nicht in den gelesenen Favoriten verfügbar. Favoriten erneut lesen.',
      );
    const workspace = remote.workspace ?? emptyWorkspace();
    const merged = synchronizeDocuments({
      workspace,
      batch,
      existing: stored,
      states: catalog
        .filter((c) => c.available)
        .map((c) => ({
          sourceId: c.source_id,
          selected: true,
          courseId: c.course_id,
          baseline: baseline.some((b) => b.course_source_id === c.source_id),
          materialSources: c.material_sources,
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
          c.complete &&
          catalog.some((v) => v.source_id === c.id && v.available),
      )
      .map((c) => ({
        courseSourceId: c.id,
        sourceKey: batch.sourceKey,
        at: batch.checkedAt,
      }));
    const incoming = merged.documents.filter((d) =>
      batch.courses.some(
        (c) =>
          c.id === d.courseSourceId && c.documents.some((v) => v.id === d.id),
      ),
    );
    const receipt = {
      ...(localAiApplied ? { localAiApplied } : {}),
      events: events.filter((e) => e.desktop),
      documents: incoming.length,
      acceptedCourseIds: batch.courses.map((c) => c.id),
      added: incoming.filter(
        (d) =>
          !stored.some(
            (old) => old.courseSourceId === d.courseSourceId && old.id === d.id,
          ),
      ).length,
      updated: incoming.filter((d) =>
        stored.some(
          (old) => old.courseSourceId === d.courseSourceId && old.id === d.id,
        ),
      ).length,
    };
    const saved = await db.rpc('commit_material_sync_request', {
      owner_id: userId,
      expected_revision: remote.revision,
      payload: merged.workspace,
      documents: merged.documents,
      events,
      baselines,
      request_id: requestId ?? null,
      receipt,
      folder_inventory: batch.courses
        .filter((c) => c.folders !== undefined)
        .map((c) => ({ sourceId: c.id, folders: c.folders })),
      source_choices: sources ? [sources] : discoveryChoices,
    });
    if (saved.error?.message.includes('revision_conflict') && attempt < 2)
      continue;
    const committed = result(saved) as typeof receipt & { revision: number };
    if (batch.sourceKey === 'reclassify' || batch.sourceKey === 'local-ai')
      return committed;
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
    return committed;
  }
  throw new Error('Concurrent synchronization; retry later');
}

export async function reclassifyDocuments(
  db: Admin,
  userId: string,
  sources?: { sourceId: string; materialSources: MaterialSources },
) {
  const catalog = catalogSchema.parse(
    result(
      await db
        .from('ilias_courses')
        .select(
          'source_id,selected,available,course_id,notify,title,url,material_sources',
        )
        .eq('user_id', userId),
    ),
  );
  const stored = z
    .array(z.object({ data: storedDocumentSchema }))
    .parse(
      result(
        await db.from('ilias_documents').select('data').eq('user_id', userId),
      ),
    )
    .map((v) => v.data);
  const courses = catalog
    .filter(
      (c) =>
        c.available &&
        (c.source_id === sources?.sourceId ||
          stored.some((d) => d.courseSourceId === c.source_id)),
    )
    .map((c) => ({
      id: c.source_id,
      title: c.title,
      url: c.url,
      complete: false,
      inventoryComplete: false,
      warnings: [],
      documents: stored
        .filter((d) => d.courseSourceId === c.source_id)
        .map((d) => documentInputSchema.strip().parse(d)),
    }));
  if (courses.length || sources)
    await applyBatch(
      db,
      userId,
      {
        version: 2,
        sourceKey: 'reclassify',
        checkedAt: new Date().toISOString(),
        courses,
      },
      undefined,
      undefined,
      sources,
    );
}
