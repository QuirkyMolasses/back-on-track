import {
  localClassificationIdentity,
  localClassificationKey,
  documentInputSchema,
  type LocalClassificationPatch,
  type MaterialFolder,
  type StoredDocument,
  type SyncBatch,
} from '../../../packages/domain/src/index';

/** Resolve hints against current owned inventory, never model-generated URLs. */
export function localClassificationBatch(
  catalog: {
    source_id: string;
    title: string;
    url: string;
    available: boolean;
    folders: MaterialFolder[];
  }[],
  stored: StoredDocument[],
  suggestions: LocalClassificationPatch[],
  checkedAt: string,
) {
  const accepted: string[] = [];
  const courses: SyncBatch['courses'] = [];
  for (const course of catalog.filter((c) => c.available)) {
    const patches = suggestions.filter(
      (p) => p.courseSourceId === course.source_id,
    );
    const documents: SyncBatch['courses'][number]['documents'] = [];
    let changedFolders = false;
    const folders = course.folders.map((folder) => {
      const patch = patches.find(
        (p) => p.target === 'folder' && p.sourceId === folder.id,
      );
      if (
        !patch ||
        patch.classification.inputKey !== localClassificationKey(folder)
      )
        return folder;
      accepted.push(localClassificationIdentity(patch));
      changedFolders = true;
      return { ...folder, localClassification: patch.classification };
    });
    for (const patch of patches.filter((p) => p.target === 'document')) {
      const current = stored.find(
        (d) =>
          d.courseSourceId === course.source_id &&
          d.id === patch.sourceId &&
          !d.missing,
      );
      if (
        !current ||
        patch.classification.inputKey !== localClassificationKey(current)
      )
        continue;
      documents.push({
        ...documentInputSchema.strip().parse(current),
        localClassification: patch.classification,
      });
      accepted.push(localClassificationIdentity(patch));
    }
    if (documents.length || changedFolders)
      courses.push({
        id: course.source_id,
        title: course.title,
        url: course.url,
        documents,
        ...(changedFolders ? { folders } : {}),
        complete: false,
        inventoryComplete: false,
        warnings: [],
      });
  }
  return {
    batch: {
      version: 2,
      sourceKey: 'local-ai',
      checkedAt,
      courses,
    } as SyncBatch,
    accepted,
  };
}
