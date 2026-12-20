import { z } from 'zod';
import {
  classifyDocument,
  fileCheckReceiptSchema,
  fileCheckStatusSchema,
  notificationAllowed,
  materialSourcesSchema,
  emptyMaterialSources,
  savedFileDetailsSchema,
  type FileCheckRequest,
} from '../../../packages/domain/src/index';
import { settingsFor } from './sync';
import { ApiError, ensure, result, type Admin } from './env';

export async function fileCheckStatuses(db: Admin, userId: string) {
  return z
    .array(fileCheckStatusSchema)
    .parse(
      result(
        await db
          .from('ilias_file_inventories')
          .select(
            'course_source_id,revision,baseline_at,last_checked_at,last_success_at,last_error,file_count',
          )
          .eq('user_id', userId),
      ),
    );
}
export async function fileCheckDetails(
  db: Admin,
  userId: string,
  courseId: string,
) {
  const course = await db
    .from('ilias_courses')
    .select('source_id')
    .eq('user_id', userId)
    .eq('source_id', courseId)
    .maybeSingle();
  ensure(course);
  if (!course.data) throw new ApiError(404, 'Kurs nicht gefunden.');
  return savedFileDetailsSchema.parse(
    result(
      await db.rpc('read_file_inventory_details', {
        owner_id: userId,
        course_source: courseId,
      }),
    ),
  );
}

export async function applyFileCheck(
  db: Admin,
  userId: string,
  request: FileCheckRequest,
) {
  if (request.accountId !== userId)
    throw new ApiError(403, 'Verbindung gehört zu einem anderen Konto.');
  const prior = await db
    .from('ilias_file_check_requests')
    .select('result')
    .eq('user_id', userId)
    .eq('id', request.requestId)
    .maybeSingle();
  ensure(prior);
  if (prior.data) return fileCheckReceiptSchema.parse(prior.data.result);
  const courseRow = await db
    .from('ilias_courses')
    .select('course_id,notify,available,material_sources')
    .eq('user_id', userId)
    .eq('source_id', request.courseSourceId)
    .maybeSingle();
  ensure(courseRow);
  const course = z
    .object({
      course_id: z.string().uuid().nullable(),
      notify: z.boolean(),
      available: z.boolean(),
      material_sources: materialSourcesSchema.default(emptyMaterialSources),
    })
    .nullable()
    .parse(courseRow.data);
  if (!course?.available)
    throw new ApiError(404, 'Kurs nicht in den aktuellen Favoriten.');
  const { settings } = await settingsFor(db, userId);
  const now = new Date().toISOString();
  const events = (request.complete ? request.entries : [])
    .filter((e) => e.type === 'file')
    .map((entry) => {
      const category = classifyDocument(
        {
          id: entry.id,
          title: entry.title,
          url: entry.url,
          objectType: 'file',
          objectId: null,
          documentId: null,
          folderPath: entry.folderPath,
          folderIds: entry.parentIds,
          format: null,
          description: '',
          uploadedOn: entry.uploadedOn,
          modifiedOn: entry.modifiedOn,
          detectedAt: now,
        },
        settings.rules,
        course.material_sources,
      ).category;
      const allowed = notificationAllowed(
        settings.notifications,
        category,
        course.notify,
      );
      return {
        id: crypto.randomUUID(),
        key: `${request.courseSourceId}/${entry.id}`,
        courseId: course.course_id,
        courseSourceId: request.courseSourceId,
        documentSourceId: entry.id,
        title: entry.title,
        category,
        url: entry.url,
        createdAt: now,
        deliverPush: allowed && settings.notifications.push,
        desktop: allowed && settings.notifications.desktop,
        previews: settings.notifications.previews,
      };
    });
  const saved = await db.rpc('commit_file_inventory_details', {
    owner_id: userId,
    course_source: request.courseSourceId,
    expected_revision: request.baseRevision,
    request_id: request.requestId,
    inventory: request.complete ? request.entries : [],
    candidates: events,
    is_complete: request.complete,
    warning: request.warnings.join(' ').slice(0, 2000) || null,
    scan_details: request.scan
      ? {
          ...request.scan,
          courseSourceId: request.courseSourceId,
          complete: request.complete,
          entries: request.entries,
          warnings: request.warnings,
        }
      : null,
  });
  if (saved.error?.message.includes('inventory_revision_conflict'))
    throw new ApiError(
      409,
      'Ein neueres Inventar ist bereits gespeichert. Dateiprüfung erneut starten.',
    );
  if (saved.error?.message.includes('unknown_file_course'))
    throw new ApiError(404, 'Kurs nicht mehr verfügbar.');
  return fileCheckReceiptSchema.parse(result(saved));
}
