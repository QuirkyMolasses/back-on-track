import {
  applyWorkspaceChanges,
  changeValue,
  changesRequestSchema,
  workspaceSnapshotSchema,
  type WorkspaceChange,
  completedWorkMeasurement,
} from '../../../packages/domain/src/index';
import { result, ApiError, type Admin } from './env';

export async function workspaceSnapshot(db: Admin, userId: string) {
  return workspaceSnapshotSchema.parse(
    result(await db.rpc('workspace_snapshot', { owner_id: userId })),
  );
}
export async function changeWorkspace(
  db: Admin,
  userId: string,
  body: unknown,
) {
  const request = changesRequestSchema.parse(body);
  const previous = await db
    .from('workspace_requests')
    .select('result')
    .eq('user_id', userId)
    .eq('id', request.requestId)
    .maybeSingle();
  if (previous.error) throw previous.error;
  if (previous.data)
    return {
      ...(await workspaceSnapshot(db, userId)),
      acknowledged: (previous.data.result as { acknowledged: string[] })
        .acknowledged,
    };
  for (let attempt = 0; attempt < 5; attempt++) {
    const snapshot = await workspaceSnapshot(db, userId);
    const changes = [...request.changes];
    const resolved: string[] = [];
    for (const resolution of request.resolutions) {
      const conflict = snapshot.conflicts.find((c) => c.id === resolution.id);
      if (!conflict) continue;
      if (resolution.choice === 'remote') {
        resolved.push(conflict.id);
        continue;
      }
      changes.push({
        id: conflict.id,
        path: conflict.path,
        before: conflict.remote,
        after: conflict.local,
        remove: conflict.remove,
      });
    }
    // Imported source identities and metadata are controlled by the importer.
    for (const change of changes) {
      if (
        change.path.length === 2 &&
        change.path[0] === 'courses' &&
        !change.remove &&
        changeValue(snapshot.workspace, change.path) === null
      ) {
        const value = change.after as { sourceId?: unknown } | null;
        if (value?.sourceId) {
          const catalog = await db
            .from('ilias_courses')
            .select('source_id')
            .eq('user_id', userId)
            .eq('source_id', value.sourceId)
            .maybeSingle();
          if (!catalog.data)
            throw new ApiError(
              400,
              'Importierte Kurse werden automatisch aus deinen Favoriten angelegt.',
            );
        }
      }
    }
    const applied = applyWorkspaceChanges(snapshot.workspace, changes);
    for (const resolution of request.resolutions)
      if (
        resolution.choice === 'local' &&
        applied.applied.includes(resolution.id)
      )
        resolved.push(resolution.id);
    const touched = new Set(changes.map((c) => JSON.stringify(c.path)));
    for (const conflict of snapshot.conflicts)
      if (
        touched.has(JSON.stringify(conflict.path)) &&
        !request.resolutions.some((r) => r.id === conflict.id)
      )
        resolved.push(conflict.id);
    const work = completedWorkMeasurement(
      snapshot.workspace,
      applied.workspace,
      snapshot.documents,
    );
    const saved = await db.rpc('commit_workspace_with_ects', {
      owner_id: userId,
      expected_revision: snapshot.revision,
      payload: applied.workspace,
      request_id: request.requestId,
      accepted: changes.map((c: WorkspaceChange) => c.id),
      conflicts: applied.conflicts,
      resolved,
      ects_delta: work.weight,
      work_incomplete: work.incomplete,
    });
    if (saved.error?.message.includes('revision_conflict')) continue;
    result(saved);
    return {
      ...(await workspaceSnapshot(db, userId)),
      acknowledged: changes.map((c) => c.id),
    };
  }
  throw new ApiError(
    409,
    'Mehrere Änderungen treffen gleichzeitig ein. Sie bleiben gespeichert und werden erneut versucht.',
  );
}
