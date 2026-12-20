import { expect, it } from 'vitest';
import { startWorkspaceBackend, fixtureAccount } from './e2e/workspace-backend';
import {
  DISCOVERY_KINDS,
  materialDiscoverySchema,
  workspaceSnapshotSchema,
  workspaceChanges,
  materialSummary,
} from '../packages/domain/src/index';

it('atomically saves discovered sources and counts, preserves progress through failed checks, and retains later manual choices on replay', async () => {
  const backend = await startWorkspaceBackend();
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  const request = async (path: string, body?: unknown, method = 'POST') => {
    const response = await fetch(backend.origin + path, {
      method: body ? method : 'GET',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data: unknown = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  };
  try {
    const favourite = {
      id: 'kit:crs:100',
      title: 'Kurs',
      url: root + 'crs/100',
    };
    await request('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [favourite],
    });
    const target = {
      id: 'kit:fold:101',
      title: 'Bereich A',
      url: root + 'fold/101',
      type: 'container',
      description: '',
    };
    const discovery = materialDiscoverySchema.parse({
      version: 1,
      modelId: 'fixture-model',
      checkedAt: '2026-10-30T10:00:00Z',
      sources: Object.fromEntries(
        DISCOVERY_KINDS.map((kind) => [
          kind,
          {
            status: kind === 'worksheets' ? 'found' : 'not_present',
            counted: true,
            links: kind === 'worksheets' ? [target] : [],
          },
        ]),
      ),
    });
    const document = (id: number, title: string) => ({
      id: `kit:file:${id}`,
      title,
      url: root + `file/${id}`,
      objectType: 'file',
      objectId: null,
      documentId: null,
      folderPath: ['Bereich A'],
      folderIds: [favourite.id, target.id],
      format: 'pdf',
      description: '',
      uploadedOn: null,
      modifiedOn: null,
      detectedAt: discovery.checkedAt,
    });
    const batch = {
      version: 2,
      sourceKey: 'browser',
      accountId: fixtureAccount,
      requestId: crypto.randomUUID(),
      checkedAt: discovery.checkedAt,
      courses: [
        {
          ...favourite,
          complete: true,
          inventoryComplete: false,
          sourceDiscovery: discovery,
          warnings: [],
          folders: [{ id: target.id, title: target.title, url: target.url }],
          documents: [
            document(1, 'Serie 1.pdf'),
            document(2, 'Serie 1.ipynb'),
            document(3, 'Musterlösung 1.pdf'),
          ],
        },
      ],
    };
    await request('/api/integration/sync', batch);
    let snapshot = workspaceSnapshotSchema.parse(
      await request('/api/workspace'),
    );
    expect(
      snapshot.integration!.courses[0]!.material_sources.discovery,
    ).toEqual(discovery);
    expect(
      materialSummary(snapshot.workspace.courses[0]!, snapshot.documents).counts
        .worksheets,
    ).toBe(1);
    const task = snapshot.workspace.courses[0]!.items.find(
      (item) => item.relevant,
    )!;
    const edited = structuredClone(snapshot.workspace);
    edited.courses[0]!.items.find((item) => item.id === task.id)!.completion =
      0.7;
    edited.courses[0]!.items.find(
      (item) => item.id === task.id,
    )!.weightOverride = 4;
    await request('/api/workspace/changes', {
      requestId: crypto.randomUUID(),
      baseRevision: snapshot.revision,
      changes: workspaceChanges(snapshot.workspace, edited),
    });
    const failed = materialDiscoverySchema.parse({
      ...discovery,
      checkedAt: '2026-10-30T11:00:00Z',
      sources: Object.fromEntries(
        DISCOVERY_KINDS.map((kind) => [
          kind,
          { status: 'unknown', counted: false, links: [] },
        ]),
      ),
    });
    await request('/api/integration/sync', {
      ...batch,
      requestId: crypto.randomUUID(),
      checkedAt: failed.checkedAt,
      courses: [
        {
          ...batch.courses[0],
          complete: false,
          sourceDiscovery: failed,
          documents: [],
        },
      ],
    });
    snapshot = workspaceSnapshotSchema.parse(await request('/api/workspace'));
    expect(
      snapshot.workspace.courses[0]!.items.find((item) => item.id === task.id),
    ).toMatchObject({ completion: 0.7, weightOverride: 4, relevant: true });
    expect(
      snapshot.integration!.courses[0]!.material_sources.discovery!.sources
        .worksheets,
    ).toMatchObject({ status: 'found', counted: false });
    await request(
      '/api/integration/material-sources',
      {
        sourceId: favourite.id,
        materialSources: {
          lectures: { status: 'pending', url: null },
          exercises: { status: 'pending', url: null },
          worksheets: { status: 'confirmed', url: target.url },
        },
      },
      'PUT',
    );
    await request('/api/integration/sync', batch);
    // An older client saving only the two original fields cannot clear a newer
    // client's explicit worksheet choice or the stored discovery result.
    await request(
      '/api/integration/material-sources',
      {
        sourceId: favourite.id,
        materialSources: {
          lectures: { status: 'pending', url: null },
          exercises: { status: 'pending', url: null },
        },
      },
      'PUT',
    );
    const final = workspaceSnapshotSchema.parse(
      await request('/api/workspace'),
    );
    expect(final.integration!.courses[0]!.material_sources.worksheets).toEqual({
      status: 'confirmed',
      url: target.url,
    });
    expect(
      final.workspace.courses[0]!.items.find((item) => item.id === task.id),
    ).toMatchObject({ completion: 0.7, weightOverride: 4 });
    expect(final.documents.find((d) => d.id === 'kit:file:3')).toMatchObject({
      relevant: false,
      taskId: null,
    });
  } finally {
    await backend.close();
  }
}, 30000);
