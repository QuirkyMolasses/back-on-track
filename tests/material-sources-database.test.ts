import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { startWorkspaceBackend, fixtureAccount } from './e2e/workspace-backend';
import {
  workspaceSnapshotSchema,
  workspaceChanges,
  type WorkspaceSnapshot,
} from '../packages/domain/src/index';
let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
const origin = 'https://ilias.studium.kit.edu';
const address = (type: string, id: number) =>
  `${origin}/goto.php/${type}/${id}`;
const favourite = {
  id: 'kit:crs:100',
  title: '2400158 – Grundlagen der künstlichen Intelligenz',
  url: address('crs', 100),
};
const folder = (id: number, title: string) => ({
  id: `kit:fold:${id}`,
  title,
  url: address('fold', id),
});
const choices = {
  lectures: { status: 'confirmed', url: address('fold', 101) },
  exercises: { status: 'confirmed', url: address('fold', 102) },
};
async function request(path: string, body?: unknown, method = 'POST') {
  const response = await fetch(backend.origin + path, {
    method: body === undefined ? 'GET' : method,
    headers: {
      Authorization: 'Bearer fixture-user',
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
async function snapshot(): Promise<WorkspaceSnapshot> {
  const result = await request('/api/workspace');
  expect(result.status).toBe(200);
  return workspaceSnapshotSchema.parse(result.data);
}
beforeAll(async () => {
  backend = await startWorkspaceBackend();
}, 30000);
afterAll(async () => backend.close());
describe('material folder configuration through the real Worker and database', () => {
  it('repairs a navigation title without replacing the course or saved progress', async () => {
    const discover = (title: string) =>
      request('/api/integration/discovery', {
        coverage: 'visible-only',
        scope: 'favorites',
        sourceFound: true,
        complete: true,
        courses: [{ ...favourite, title }],
      });
    expect((await discover('Hilfe')).status).toBe(200);
    const before = await snapshot();
    expect((await discover(favourite.title)).status).toBe(200);
    const after = await snapshot();
    expect(after.workspace.courses[0]!.id).toBe(
      before.workspace.courses[0]!.id,
    );
    expect(after.workspace.courses[0]!.name).toBe(favourite.title);
  });
  it('persists discovered folders, confirms once, excludes other folders, and keeps solutions in one task', async () => {
    const checkedAt = '2026-10-29T12:00:00Z';
    const doc = (id: number, title: string, folderId: number) => ({
      id: `kit:file:${id}`,
      title,
      url: address('file', id),
      objectType: 'file',
      objectId: null,
      documentId: null,
      folderPath: [folderId === 102 ? 'Übungen' : 'Unterlagen'],
      folderIds: ['kit:crs:100', `kit:fold:${folderId}`],
      format: 'pdf',
      description: '',
      uploadedOn: null,
      modifiedOn: null,
      detectedAt: checkedAt,
    });
    const batch = {
      version: 2,
      sourceKey: 'browser',
      checkedAt,
      accountId: fixtureAccount,
      requestId: crypto.randomUUID(),
      courses: [
        {
          ...favourite,
          complete: true,
          warnings: [],
          folders: [
            folder(101, 'Vorlesungsfolien'),
            folder(102, 'Übungen'),
            folder(103, 'Altklausuren'),
          ],
          documents: [
            doc(1, 'Kapitel 1.pdf', 101),
            doc(2, 'Übung 1.ipynb', 102),
            doc(3, 'Lösung 1.pdf', 102),
            doc(4, 'Klausur.pdf', 103),
          ],
        },
      ],
    };
    const receipt = await request('/api/integration/sync', batch);
    expect(receipt.status, JSON.stringify(receipt.data)).toBe(200);
    const initial = await snapshot();
    expect(initial.integration!.courses[0]!.folders).toHaveLength(3);
    const edited = structuredClone(initial.workspace);
    const task = edited.courses[0]!.items.find(
      (item) => item.title === 'Übung 1.ipynb',
    )!;
    task.completion = 0.7;
    task.weightOverride = 4;
    expect(
      (
        await request('/api/workspace/changes', {
          requestId: crypto.randomUUID(),
          baseRevision: initial.revision,
          changes: workspaceChanges(initial.workspace, edited),
        })
      ).status,
    ).toBe(200);
    const confirmation = await request(
      '/api/integration/material-sources',
      { sourceId: favourite.id, materialSources: choices },
      'PUT',
    );
    expect(confirmation.status, JSON.stringify(confirmation.data)).toBe(200);
    const result = await snapshot();
    expect(result.integration!.courses[0]!.material_sources).toEqual(choices);
    const active = result.workspace.courses[0]!.items.filter(
      (item) => item.relevant,
    );
    expect(active).toHaveLength(2);
    expect(active.find((item) => item.id === task.id)).toMatchObject({
      completion: 0.7,
      weightOverride: 4,
    });
    expect(
      result.documents.find((doc) => doc.id === 'kit:file:4')!.relevant,
    ).toBe(false);
    expect(
      result.documents.find((doc) => doc.id === 'kit:file:3')!.taskId,
    ).toBeNull();
    expect(
      result.documents.find((doc) => doc.id === 'kit:file:3')!.relevant,
    ).toBe(false);
    expect(await request('/api/integration/sync', batch)).toEqual(receipt);
    const retried = await snapshot();
    expect(retried.revision).toBe(result.revision);
    expect(retried.integration!.courses[0]!.material_sources).toEqual(choices);
  });
  it('repairs previously included solutions once on loading an existing account', async () => {
    const before = await snapshot();
    const sheet = before.documents.find((doc) => doc.id === 'kit:file:2')!;
    await backend.db.query(
      "update ilias_documents set data=jsonb_set(jsonb_set(jsonb_set(data,'{relevant}','true'),'{taskId}',$1::jsonb),'{overrides}','{\"relevant\":true}') where source_id='kit:file:3'",
      [JSON.stringify(sheet.taskId)],
    );
    await backend.db.query(
      'update ilias_integrations set workspace_sync_version=1',
    );
    const fixed = await snapshot();
    expect(
      fixed.documents.find((doc) => doc.id === 'kit:file:3'),
    ).toMatchObject({ relevant: false, taskId: null });
    expect(
      fixed.workspace.courses[0]!.items.find(
        (item) => item.id === sheet.taskId,
      ),
    ).toMatchObject({ completion: 0.7, weightOverride: 4, relevant: true });
    expect((await snapshot()).revision).toBe(fixed.revision);
  });
  it('saves an unlisted manual URL and rejects invalid or cross-course choices without altering it', async () => {
    const manual = {
      ...choices,
      lectures: { status: 'confirmed', url: address('fold', 999) },
    };
    expect(
      (
        await request(
          '/api/integration/material-sources',
          { sourceId: favourite.id, materialSources: manual },
          'PUT',
        )
      ).status,
    ).toBe(200);
    for (const url of [
      'https://example.com/goto.php/fold/1',
      address('crs', 200),
      `${origin}/ilias.php?baseClass=ilrepositorygui&cmd=leave&ref_id=100`,
      choices.exercises.url,
    ]) {
      const response = await request(
        '/api/integration/material-sources',
        {
          sourceId: favourite.id,
          materialSources: {
            ...manual,
            lectures: { status: 'confirmed', url },
          },
        },
        'PUT',
      );
      expect(response.status).toBe(400);
    }
    expect(
      (
        await request(
          '/api/integration/material-sources',
          { sourceId: 'kit:crs:999', materialSources: choices },
          'PUT',
        )
      ).status,
    ).toBe(404);
    expect(
      (await snapshot()).integration!.courses[0]!.material_sources,
    ).toEqual(manual);
  });
  it('rolls back configuration and folder metadata on a revision conflict', async () => {
    const before = await snapshot();
    await expect(
      backend.db.query(
        'select commit_material_sync_request($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8::jsonb,$9::jsonb,$10::jsonb)',
        [
          fixtureAccount,
          before.revision - 1,
          JSON.stringify(before.workspace),
          '[]',
          '[]',
          '[]',
          crypto.randomUUID(),
          '{}',
          JSON.stringify([
            { sourceId: favourite.id, folders: [folder(777, 'Wrong')] },
          ]),
          JSON.stringify([
            { sourceId: favourite.id, materialSources: choices },
          ]),
        ],
      ),
    ).rejects.toThrow('revision_conflict');
    const after = await snapshot();
    expect(after.revision).toBe(before.revision);
    expect(after.integration!.courses[0]).toEqual(
      before.integration!.courses[0],
    );
  });
});
