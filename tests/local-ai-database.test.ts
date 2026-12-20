import { beforeAll, afterAll, expect, it } from 'vitest';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './e2e/workspace-backend';
import {
  localClassificationKey,
  localClassificationIdentity,
  materialSummary,
  workspaceChanges,
  workspaceSnapshotSchema,
  type DocumentInput,
  type LocalClassificationPatch,
} from '../packages/domain/src/index';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => backend.close());
async function api(path: string, body?: unknown, token = 'fixture-user') {
  const response = await fetch(backend.origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, data: await response.json() };
}
const address = (type: string, id: number) =>
  'https://ilias.studium.kit.edu/goto.php/' + type + '/' + id;
const course = {
  id: 'kit:crs:100',
  title: 'Testkurs',
  url: address('crs', 100),
};
const folder = {
  id: 'kit:fold:101',
  title: 'Lesestoff',
  url: address('fold', 101),
};
const document = (id: number, title: string): DocumentInput => ({
  id: 'kit:file:' + id,
  title,
  url: address('file', id),
  objectType: 'file',
  objectId: null,
  documentId: null,
  folderPath: ['Unterlagen'],
  folderIds: ['kit:crs:100', 'kit:fold:101'],
  format: 'pdf',
  description: '',
  uploadedOn: '2026-10-01',
  modifiedOn: null,
  detectedAt: '2026-10-30T10:00:00Z',
});
const docs = [document(1, 'Serie A.pdf'), document(2, 'Rechenwege.pdf')];
const patch = (
  sourceId: string,
  kind: LocalClassificationPatch['classification']['kind'],
  input: { title: string; folderPath?: string[] },
  target: 'document' | 'folder' = 'document',
): LocalClassificationPatch => ({
  courseSourceId: course.id,
  sourceId,
  target,
  classification: {
    version: 1,
    modelId: 'test-model',
    inputKey: localClassificationKey(input),
    kind,
  },
});
async function snapshot() {
  return workspaceSnapshotSchema.parse((await api('/api/workspace')).data);
}

it('applies local labels and folder suggestions through the real API, preserves edits, retries idempotently and rejects stale or foreign records', async () => {
  expect(
    (
      await api('/api/integration/discovery', {
        scope: 'favorites',
        coverage: 'visible-only',
        sourceFound: true,
        complete: true,
        courses: [course],
      })
    ).status,
  ).toBe(200);
  const sync = () =>
    api('/api/integration/sync', {
      version: 2,
      sourceKey: 'browser',
      checkedAt: new Date().toISOString(),
      requestId: crypto.randomUUID(),
      accountId: fixtureAccount,
      courses: [
        {
          ...course,
          complete: true,
          inventoryComplete: true,
          documents: docs,
          folders: [folder],
          warnings: [],
        },
      ],
    });
  expect((await sync()).status).toBe(200);
  let before = await snapshot();
  const edited = structuredClone(before.workspace);
  const task = edited.courses[0]!.items.find(
    (item) => item.title === 'Serie A.pdf',
  )!;
  task.completion = 0.65;
  task.weightOverride = 4;
  expect(
    (
      await api('/api/workspace/changes', {
        requestId: crypto.randomUUID(),
        baseRevision: before.revision,
        changes: workspaceChanges(before.workspace, edited),
      })
    ).status,
  ).toBe(200);
  before = await snapshot();
  const body = {
    accountId: fixtureAccount,
    requestId: crypto.randomUUID(),
    items: [
      patch(docs[0]!.id, 'worksheets', docs[0]!),
      patch(docs[1]!.id, 'solutions', docs[1]!),
      patch(folder.id, 'lectures', folder, 'folder'),
    ],
  };
  const result = await api('/api/integration/local-classification', body);
  expect(result.status, JSON.stringify(result.data)).toBe(200);
  expect(result.data.applied).toEqual(
    expect.arrayContaining(body.items.map(localClassificationIdentity)),
  );
  expect(
    (await api('/api/integration/local-classification', body)).data,
  ).toEqual(result.data);
  const after = await snapshot();
  expect(
    after.workspace.courses[0]!.items.find((item) => item.id === task.id),
  ).toMatchObject({ completion: 0.65, weightOverride: 4 });
  expect(
    materialSummary(after.workspace.courses[0]!, after.documents),
  ).toMatchObject({ counts: { worksheets: 1 }, total: 1 });
  expect(after.documents.find((item) => item.id === docs[1]!.id)).toMatchObject(
    { relevant: false, taskId: null },
  );
  expect(after.documents[0]!.lastSeenAt).toBe(before.documents[0]!.lastSeenAt);
  expect(after.workspace.courses[0]!.lastSyncAt).toBe(
    before.workspace.courses[0]!.lastSyncAt,
  );
  expect(
    after.integration!.courses[0]!.folders[0]!.localClassification?.kind,
  ).toBe('lectures');
  expect(after.integration!.courses[0]!.material_sources.lectures.status).toBe(
    'pending',
  );
  // A later normal scan retains hints for the same metadata, including folders.
  expect((await sync()).status).toBe(200);
  expect(
    (await snapshot()).integration!.courses[0]!.folders[0]!.localClassification
      ?.kind,
  ).toBe('lectures');
  const foreign = await api(
    '/api/integration/local-classification',
    {
      ...body,
      accountId: secondFixtureAccount,
      requestId: crypto.randomUUID(),
    },
    'fixture-user-b',
  );
  expect(foreign.status).toBe(200);
  expect(foreign.data.applied).toEqual([]);
  expect(
    (await api('/api/integration/local-classification', body, 'fixture-user-b'))
      .status,
  ).toBe(403);
  docs[0]!.title = 'Neue Serie.pdf';
  folder.title = 'Neuer Ordner';
  expect((await sync()).status).toBe(200);
  const stale = await api('/api/integration/local-classification', {
    ...body,
    requestId: crypto.randomUUID(),
    items: [body.items[0], body.items[2]],
  });
  expect(stale.status).toBe(200);
  expect(stale.data.applied).toEqual([]);
  const renamed = await snapshot();
  expect(
    renamed.documents.find((item) => item.id === docs[0]!.id)!
      .localClassification,
  ).toBeUndefined();
  expect(
    renamed.integration!.courses[0]!.folders[0]!.localClassification,
  ).toBeUndefined();
  expect(
    renamed.workspace.courses[0]!.items.find((item) => item.id === task.id),
  ).toMatchObject({ completion: 0.65, weightOverride: 4 });
  expect(
    (
      await api('/api/integration/local-classification', {
        ...body,
        requestId: crypto.randomUUID(),
        items: [{ ...body.items[0], url: 'https://example.com' }],
      })
    ).status,
  ).toBe(400);
}, 30000);
