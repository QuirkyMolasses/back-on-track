import { test, expect } from '@playwright/test';
import { startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, openCourse } from './workspace-browser';
import { DISCOVERY_KINDS } from '../../packages/domain/src/index';

test('synchronized counts exclude answers while source, folder and individual material cards stay removed', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  const address = (type: string, id: number) =>
    `https://ilias.studium.kit.edu/goto.php/${type}/${id}`;
  async function api(path: string, body: unknown) {
    const response = await fetch(backend.origin + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(response.ok, await response.text()).toBe(true);
  }
  try {
    const course = {
      id: 'kit:crs:100',
      title: 'Manueller Kurs',
      url: address('crs', 100),
    };
    await api('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      sourceFound: true,
      complete: true,
      courses: [course],
    });
    await connectBrowser(context, backend);
    await openCourse(page, course.title, false);
    await expect(
      page.locator('.material-sources, .task-panel, .task-row'),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Ordner speichern', exact: true }),
    ).toHaveCount(0);
    const checkedAt = new Date().toISOString();
    await api('/api/integration/sync', {
      version: 2,
      sourceKey: 'browser',
      checkedAt,
      requestId: crypto.randomUUID(),
      courses: [
        {
          ...course,
          complete: true,
          warnings: [],
          sourceDiscovery: {
            version: 1,
            modelId: 'fixture-model',
            checkedAt,
            sources: Object.fromEntries(
              DISCOVERY_KINDS.map((kind) => [
                kind,
                {
                  status: kind === 'lectures' ? 'found' : 'not_present',
                  counted: true,
                  links:
                    kind === 'lectures'
                      ? [
                          {
                            id: 'kit:file:1',
                            title: 'Vorlesung 1.pdf',
                            url: address('file', 1),
                            type: 'document',
                            description: '',
                          },
                        ]
                      : [],
                },
              ]),
            ),
          },
          documents: ['Vorlesung 1.pdf', 'Musterlösung 1.pdf'].map(
            (title, index) => ({
              id: `kit:file:${index + 1}`,
              title,
              url: address('file', index + 1),
              objectType: 'file',
              objectId: null,
              documentId: null,
              folderPath: ['Vorlesungen'],
              folderIds: ['kit:crs:100', 'kit:fold:101'],
              format: 'pdf',
              description: '',
              uploadedOn: null,
              modifiedOn: null,
              detectedAt: checkedAt,
            }),
          ),
        },
      ],
    });
    await page.reload();
    for (const name of ['Materialquellen', 'Materialordner', 'Lernmaterial'])
      await expect(
        page.getByRole('heading', { name, exact: true }),
      ).toHaveCount(0);
    await expect(
      page.locator('.material-sources, .task-panel, .task-row'),
    ).toHaveCount(0);
    await expect(page.getByRole('link', { name: /\.pdf$/ })).toHaveCount(0);
    await expect(
      page
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' })
        .getByRole('spinbutton', {
          name: 'Insgesamt vorhanden: Vorlesungen',
          exact: true,
        }),
    ).toHaveValue('1');
    await expect(
      page.getByRole('link', { name: 'Musterlösung 1.pdf', exact: true }),
    ).toHaveCount(0);
    expect(
      (await backend.db.query('select source_id from ilias_documents')).rows,
    ).toHaveLength(2);
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await expect(page.locator('.course-row')).toContainText(
      '1 Lernmaterialien',
    );
  } finally {
    await backend.close();
  }
});
