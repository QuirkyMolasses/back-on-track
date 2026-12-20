import { it, expect } from 'vitest';
import { startWorkspaceBackend, fixtureAccount } from './e2e/workspace-backend';
import {
  DEFAULT_SYNC_RULES,
  fileCheckReceiptSchema,
  savedFileDetailsSchema,
  integrationStatusSchema,
} from '../packages/domain/src/index';

it('stores external document links and sends one alert per new URL while partial scans preserve the baseline', async () => {
  const backend = await startWorkspaceBackend();
  const courseId = 'kit:crs:100';
  const url = 'https://github.com/uni/course/blob/main/01.pdf';
  const file = {
    id: `web:${url}`,
    type: 'file',
    title: 'Vorlesung 1.pdf',
    url,
    parentIds: [courseId, 'web:https://github.com/uni/course'],
    folderPath: ['Repository'],
    uploadedOn: null,
    modifiedOn: null,
  };
  async function call(path: string, body: unknown, method = 'POST') {
    const response = await fetch(backend.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data: unknown = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  const check = async (revision: number, entries: unknown[], complete = true) =>
    fileCheckReceiptSchema.parse(
      await call('/api/integration/file-checks', {
        version: 1,
        accountId: fixtureAccount,
        requestId: crypto.randomUUID(),
        courseSourceId: courseId,
        baseRevision: revision,
        complete,
        entries,
        warnings: [],
        scan: {
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          pages: [
            {
              url: 'https://github.com/uni/course',
              title: 'Repository',
              readAt: new Date().toISOString(),
              links: entries.map((entry) => {
                const { id, type, title, url } = entry as typeof file;
                return { id, type, title, url };
              }),
            },
          ],
          pending: [],
          failure: null,
        },
      }),
    );
  try {
    await call('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [
        {
          id: courseId,
          title: 'Kurs',
          url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
        },
      ],
    });
    await call(
      '/api/integration/settings',
      {
        automatic: false,
        interval_minutes: 1440,
        rules: DEFAULT_SYNC_RULES,
        notifications: {
          enabled: true,
          desktop: true,
          push: false,
          previews: false,
          categories: [],
        },
      },
      'PUT',
    );
    expect((await check(0, [file])).events).toHaveLength(0);
    const nextUrl = 'https://github.com/uni/course/blob/main/02.ipynb';
    const second = {
      ...file,
      id: `web:${nextUrl}`,
      url: nextUrl,
      title: 'Übung 2.ipynb',
    };
    expect((await check(1, [file, second], false)).revision).toBe(1);
    expect(
      (await backend.db.query('select data from ilias_file_entries')).rows,
    ).toHaveLength(1);
    const added = await check(1, [file, second]);
    expect(added.events).toHaveLength(1);
    expect(added.events[0]!.url).toBe(nextUrl);
    expect(
      integrationStatusSchema.parse(
        await call('/api/integration', undefined, 'GET'),
      ).events[0]!.url,
    ).toBe(nextUrl);
    expect(
      (await check(2, [file, { ...second, title: 'Umbenannt.ipynb' }])).events,
    ).toHaveLength(0);
    const saved = savedFileDetailsSchema.parse(
      await call(
        '/api/integration/file-checks/details?courseSourceId=kit%3Acrs%3A100',
        undefined,
        'GET',
      ),
    );
    expect(saved.entries).toHaveLength(2);
    expect(saved.latest!.pages[0]!.links).toHaveLength(2);
  } finally {
    await backend.close();
  }
}, 30000);

it('shares event identities with manual sync while preserving existing completion and weights', async () => {
  const backend = await startWorkspaceBackend();
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  const favourite = { id: 'kit:crs:100', title: 'Kurs', url: root + 'crs/100' };
  async function call(path: string, body: unknown, method = 'POST') {
    const response = await fetch(backend.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(200);
    return data;
  }
  const file = (id: number) => ({
    id: `kit:file:${id}`,
    type: 'file',
    title: `Vorlesung ${id}.pdf`,
    url: root + `file/${id}`,
    parentIds: [favourite.id],
    folderPath: [],
    uploadedOn: null,
    modifiedOn: null,
  });
  async function sync(ids: number[]) {
    return (await call('/api/integration/sync', {
      version: 2,
      sourceKey: 'browser',
      requestId: crypto.randomUUID(),
      accountId: fixtureAccount,
      checkedAt: new Date().toISOString(),
      courses: [
        {
          ...favourite,
          complete: true,
          warnings: [],
          documents: ids.map((id) => {
            const f = file(id);
            return {
              id: f.id,
              title: f.title,
              url: f.url,
              objectType: 'file',
              objectId: null,
              documentId: null,
              folderIds: f.parentIds,
              folderPath: [],
              format: 'pdf',
              description: '',
              uploadedOn: null,
              modifiedOn: null,
              detectedAt: new Date().toISOString(),
            };
          }),
        },
      ],
    })) as { events: { id: string }[] };
  }
  async function inventory(revision: number, ids: number[]) {
    return fileCheckReceiptSchema.parse(
      await call('/api/integration/file-checks', {
        version: 1,
        accountId: fixtureAccount,
        requestId: crypto.randomUUID(),
        courseSourceId: favourite.id,
        baseRevision: revision,
        complete: true,
        entries: ids.map(file),
        warnings: [],
      }),
    );
  }
  try {
    await call('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [favourite],
    });
    await call(
      '/api/integration/settings',
      {
        automatic: false,
        interval_minutes: 1440,
        rules: DEFAULT_SYNC_RULES,
        notifications: {
          enabled: true,
          desktop: true,
          push: false,
          previews: false,
          categories: [],
        },
      },
      'PUT',
    );
    await sync([1]);
    await backend.db.exec(
      'update learning_items set completion=.8,weight_override=4',
    );
    const progress = (
      await backend.db.query<{
        id: string;
        completion: string;
        weight_override: string | null;
      }>('select id,completion,weight_override from learning_items')
    ).rows;
    await inventory(0, [1, 2]);
    expect(
      (
        await backend.db.query(
          'select id,completion,weight_override from learning_items',
        )
      ).rows,
    ).toEqual(progress);
    // File 2 was historical in the full baseline although AI had not imported it.
    expect((await sync([1, 2])).events).toEqual([]);
    const manual = await sync([1, 2, 3]);
    expect(manual.events).toHaveLength(1);
    expect((await inventory(1, [1, 2, 3])).events).toEqual([]);
    const monitor = await inventory(2, [1, 2, 3, 4]);
    expect(monitor.events).toHaveLength(1);
    expect((await sync([1, 2, 3, 4])).events).toEqual([]);
    expect(
      (await backend.db.query('select id from notification_events')).rows,
    ).toHaveLength(2);
    expect(
      (
        await backend.db.query(
          'select id,completion,weight_override from learning_items where id=$1',
          [progress[0]!.id],
        )
      ).rows,
    ).toEqual(progress);
  } finally {
    await backend.close();
  }
}, 30000);

it('commits quiet baselines and every new file atomically, retaining identities, account isolation and replay receipts', async () => {
  const backend = await startWorkspaceBackend();
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  async function request(
    path: string,
    body?: unknown,
    method = 'POST',
    status = 200,
    token = 'fixture-user',
  ) {
    const response = await fetch(backend.origin + path, {
      method: body ? method : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data: unknown = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data;
  }
  const entry = (id: number, title = 'Vorlesung.pdf') => ({
    id: `kit:file:${id}`,
    type: 'file',
    title,
    url: root + `file/${id}`,
    parentIds: ['kit:crs:100'],
    folderPath: [],
    uploadedOn: null,
    modifiedOn: null,
  });
  const batch = (
    baseRevision: number,
    entries: ReturnType<typeof entry>[],
    complete = true,
  ) => ({
    version: 1,
    accountId: fixtureAccount,
    requestId: crypto.randomUUID(),
    courseSourceId: 'kit:crs:100',
    baseRevision,
    complete,
    warnings: complete ? [] : ['Teilweise gelesen'],
    entries,
  });
  try {
    await request('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [{ id: 'kit:crs:100', title: 'Kurs', url: root + 'crs/100' }],
    });
    await request(
      '/api/integration/settings',
      {
        automatic: false,
        interval_minutes: 1440,
        rules: DEFAULT_SYNC_RULES,
        notifications: {
          enabled: true,
          desktop: true,
          push: false,
          previews: false,
          categories: [],
        },
      },
      'PUT',
    );
    const before = (await backend.db.query('select * from learning_items'))
      .rows;
    const incomplete = fileCheckReceiptSchema.parse(
      await request(
        '/api/integration/file-checks',
        batch(0, [entry(99)], false),
      ),
    );
    expect(incomplete).toMatchObject({
      revision: 0,
      baseline: false,
      events: [],
      files: 0,
    });
    const initial = batch(0, [entry(1)]);
    expect(
      fileCheckReceiptSchema.parse(
        await request('/api/integration/file-checks', initial),
      ),
    ).toMatchObject({ baseline: true, added: 0, files: 1, events: [] });
    const legacyDetails = savedFileDetailsSchema.parse(
      await request(
        '/api/integration/file-checks/details?courseSourceId=kit%3Acrs%3A100',
      ),
    );
    expect(legacyDetails.latest).toBeNull();
    expect(legacyDetails.entries).toEqual([entry(1)]);
    const next = {
      ...batch(1, [
        entry(1),
        entry(2, 'Musterlösung.pdf'),
        entry(3, 'Anmeldung.pdf'),
      ]),
      scan: {
        startedAt: '2026-10-31T10:00:00Z',
        updatedAt: '2026-10-31T10:01:00Z',
        pages: [
          {
            url: root + 'crs/100',
            title: 'Kurs',
            readAt: '2026-10-31T10:00:01Z',
          },
        ],
        pending: [],
        failure: null,
      },
    };
    const added = fileCheckReceiptSchema.parse(
      await request('/api/integration/file-checks', next),
    );
    expect(added).toMatchObject({ revision: 2, added: 2, files: 3 });
    expect(added.events.map((e) => e.documentSourceId).sort()).toEqual([
      'kit:file:2',
      'kit:file:3',
    ]);
    expect(await request('/api/integration/file-checks', next)).toEqual(added);
    const detailsUrl =
      '/api/integration/file-checks/details?courseSourceId=kit%3Acrs%3A100';
    const saved = savedFileDetailsSchema.parse(await request(detailsUrl));
    expect(saved.latest).toMatchObject({
      complete: true,
      pages: next.scan.pages,
    });
    expect(saved.entries).toHaveLength(3);
    const partial = {
      ...batch(2, [entry(1), entry(7)], false),
      scan: {
        ...next.scan,
        updatedAt: '2026-10-31T10:02:00Z',
        pending: [{ url: root + 'fold/88', title: 'Noch offen' }],
        failure: { url: root + 'fold/88', message: 'Kein Zugriff' },
      },
    };
    await request('/api/integration/file-checks', partial);
    const unfinished = savedFileDetailsSchema.parse(await request(detailsUrl));
    expect(unfinished.latest).toMatchObject({
      complete: false,
      failure: partial.scan.failure,
      entries: [entry(1), entry(7)],
    });
    expect(unfinished.entries).toHaveLength(3);
    // Replaying an older receipt must not replace the latest partial report.
    await request('/api/integration/file-checks', next);
    expect(
      savedFileDetailsSchema.parse(await request(detailsUrl)).latest,
    ).toEqual(unfinished.latest);
    await request(detailsUrl, undefined, 'GET', 404, 'fixture-user-b');
    await request(
      '/api/integration/file-checks',
      batch(1, [entry(5)]),
      'POST',
      409,
    );
    expect(
      fileCheckReceiptSchema.parse(
        await request(
          '/api/integration/file-checks',
          batch(2, [entry(1, 'Renamed.pdf'), entry(2), entry(3)]),
        ),
      ).events,
    ).toEqual([]);
    await request('/api/integration/file-checks', batch(3, []));
    expect(
      fileCheckReceiptSchema.parse(
        await request(
          '/api/integration/file-checks',
          batch(4, [entry(1), entry(2)]),
        ),
      ),
    ).toMatchObject({ added: 0, events: [] });
    expect(
      (await backend.db.query('select * from learning_items')).rows,
    ).toEqual(before);
    expect(
      (await backend.db.query('select * from notification_events')).rows,
    ).toHaveLength(2);
    expect(
      (await backend.db.query('select * from ilias_file_entries where missing'))
        .rows,
    ).toHaveLength(1);
    await request(
      '/api/integration/file-checks',
      batch(5, [entry(9)]),
      'POST',
      403,
      'fixture-user-b',
    );
    const other = await request(
      '/api/integration/file-checks',
      undefined,
      'GET',
      200,
      'fixture-user-b',
    );
    expect(other).toEqual({ courses: [] });
    await backend.db.exec(
      `begin;set local role authenticated;select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);`,
    );
    expect(
      (await backend.db.query('select * from ilias_file_entries')).rows,
    ).toEqual([]);
    await backend.db.exec('rollback');
  } finally {
    await backend.close();
  }
}, 30000);
