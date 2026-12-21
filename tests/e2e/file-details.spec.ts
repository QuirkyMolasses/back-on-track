import { test, expect } from '@playwright/test';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './workspace-backend';
import { connectBrowser, switchAccount } from './workspace-browser';

test('scan details show read pages, partial files, blocked links, search and pagination without changing the baseline', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const root = 'https://ilias.studium.kit.edu/goto.php/';
  const folder = (id: number, title: string, parents: string[]) => ({
    id: `kit:fold:${id}`,
    type: 'fold',
    title,
    url: root + `fold/${id}`,
    parentIds: parents,
    folderPath: [],
    uploadedOn: null,
    modifiedOn: null,
  });
  const folders = [
    folder(101, 'Vorlesungen', ['kit:crs:100']),
    folder(201, 'Kapitel', ['kit:crs:100', 'kit:fold:101']),
    folder(301, 'Vertiefung', ['kit:crs:100', 'kit:fold:101', 'kit:fold:201']),
    folder(102, 'Übungen', ['kit:crs:100']),
  ];
  const address = (item: {
    id: string;
    title: string;
    type: string;
    url: string;
  }) => ({ id: item.id, title: item.title, type: item.type, url: item.url });
  const files = Array.from({ length: 105 }, (_, index) => ({
    id: `kit:file:${index + 1}`,
    type: 'file',
    title: `Vorlesung ${index + 1}.pdf`,
    url: root + `file/${index + 1}`,
    parentIds: ['kit:crs:100', 'kit:fold:101', 'kit:fold:201', 'kit:fold:301'],
    folderPath: ['Vorlesungen', 'Kapitel', 'Vertiefung'],
    uploadedOn: null,
    modifiedOn: null,
  }));
  async function send(path: string, body: unknown) {
    const response = await fetch(backend.origin + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture-user',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    expect(response.status, await response.text()).toBe(200);
  }
  try {
    await send('/api/integration/discovery', {
      coverage: 'visible-only',
      scope: 'favorites',
      complete: true,
      sourceFound: true,
      courses: [
        { id: 'kit:crs:100', title: 'Analysis', url: root + 'crs/100' },
      ],
    });
    const base = {
      version: 1,
      accountId: fixtureAccount,
      courseSourceId: 'kit:crs:100',
      warnings: [],
    };
    await send('/api/integration/file-checks', {
      ...base,
      requestId: crypto.randomUUID(),
      baseRevision: 0,
      complete: true,
      entries: files.slice(0, 1),
    });
    await send('/api/integration/file-checks', {
      ...base,
      requestId: crypto.randomUUID(),
      baseRevision: 1,
      complete: false,
      entries: [...folders, ...files],
      warnings: ['Ein Ordner konnte nicht gelesen werden.'],
      scan: {
        startedAt: '2026-10-31T10:00:00Z',
        updatedAt: '2026-10-31T10:01:00Z',
        pages: [
          {
            url: root + 'crs/100',
            title: 'Analysis',
            readAt: '2026-10-31T10:00:00Z',
            links: [folders[0], folders[3]].map((item) => address(item!)),
          },
          {
            url: root + 'fold/101',
            title: 'Vorlesungen',
            readAt: '2026-10-31T10:00:30Z',
            links: [address(folders[1]!)],
          },
          {
            url: root + 'fold/201',
            title: 'Kapitel',
            readAt: '2026-10-31T10:00:40Z',
            links: [address(folders[2]!)],
          },
          {
            url: root + 'fold/301',
            title: 'Vertiefung',
            readAt: '2026-10-31T10:00:50Z',
            links: files.map(address),
          },
        ],
        pending: [{ url: root + 'fold/102', title: 'Übungen' }],
        failure: {
          url: root + 'fold/102',
          message: 'Kein Zugriff auf Übungen',
        },
      },
    });
    await connectBrowser(context, backend);
    let detailRequests = 0;
    await context.route(
      '**/api/integration/file-checks/details?*',
      async (route) => {
        detailRequests++;
        await route.fallback();
      },
    );
    await page.goto('/');
    await page
      .getByRole('button', { name: 'Benachrichtigungen', exact: true })
      .click();
    expect(detailRequests).toBe(0);
    await page.locator('.file-check-details > summary').click();
    const inspector = page.locator('.scan-inspector');
    await expect(inspector).toContainText('Unvollständig');
    await expect(inspector.getByRole('table')).toHaveAttribute(
      'aria-label',
      'Ordnerinhalt',
    );
    await expect(inspector.locator('tbody tr')).toHaveCount(2);
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vorlesungen', exact: true })
      .click();
    await expect(inspector.locator('tbody')).not.toContainText(
      'Vorlesung 1.pdf',
    );
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Kapitel', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vertiefung', exact: true })
      .click();
    await expect(inspector.locator('tbody tr')).toHaveCount(100);
    await expect(
      inspector.getByRole('navigation', { name: 'Ordnerpfad' }),
    ).toContainText('Analysis / Vorlesungen / Kapitel / Vertiefung');
    await inspector
      .getByRole('button', { name: 'Zum übergeordneten Ordner', exact: true })
      .click();
    await expect(
      inspector
        .locator('tbody')
        .getByRole('button', { name: 'Vertiefung', exact: true }),
    ).toBeVisible();
    await inspector
      .getByRole('navigation', { name: 'Ordnerpfad' })
      .getByRole('button', { name: 'Vorlesungen', exact: true })
      .click();
    await expect(
      inspector
        .locator('tbody')
        .getByRole('button', { name: 'Kapitel', exact: true }),
    ).toBeVisible();
    await inspector
      .getByRole('button', { name: 'Gelesene Seiten (4)', exact: true })
      .click();
    await expect(inspector.locator('tbody tr')).toHaveCount(4);
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vorlesungen', exact: true })
      .click();
    await expect(inspector.getByRole('table')).toHaveAttribute(
      'aria-label',
      'Ordnerinhalt',
    );
    await inspector
      .getByRole('button', { name: 'Gefundene Dateien (105)', exact: true })
      .click();
    await expect(inspector.locator('tbody tr')).toHaveCount(100);
    await inspector
      .getByRole('button', { name: 'Weitere Einträge', exact: true })
      .click();
    await expect(inspector.locator('tbody tr')).toHaveCount(5);
    await inspector.getByLabel('Seiten und Dateien durchsuchen').fill('103');
    await expect(inspector.locator('tbody tr')).toHaveCount(1);
    await expect(
      inspector.getByRole('link', { name: 'Vorlesung 103.pdf', exact: true }),
    ).toHaveAttribute('href', root + 'file/103');
    await inspector.getByLabel('Seiten und Dateien durchsuchen').fill('');
    await inspector
      .getByRole('button', { name: 'Noch offen (1)', exact: true })
      .click();
    await expect(inspector).toContainText('Kein Zugriff auf Übungen');
    await expect(inspector.locator('tbody')).toContainText('Nicht gelesen');
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Übungen', exact: true })
      .click();
    await expect(inspector).toContainText(
      'Diese Seite wurde noch nicht gelesen',
    );
    await expect(inspector).not.toContainText(
      'Diese gelesene Seite enthält keine',
    );
    await inspector
      .getByRole('navigation', { name: 'Ordnerpfad' })
      .getByRole('button', { name: 'Analysis', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vorlesungen', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Kapitel', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vertiefung', exact: true })
      .click();
    await inspector.getByLabel('Seiten und Dateien durchsuchen').fill('103');
    await page.screenshot({
      path: testInfo.outputPath('scan-details.png'),
      fullPage: true,
    });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
    });
    await page.screenshot({
      path: testInfo.outputPath('scan-details-dark.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(
      (
        await backend.db.query<{ file_count: number }>(
          'select file_count from ilias_file_inventories',
        )
      ).rows[0]!.file_count,
    ).toBe(1);
    // Existing scans without direct page links remain browsable from their stored ancestry.
    const oldReport = (
      await backend.db.query<{
        last_scan: { pages: { links?: unknown; nextPages?: unknown }[] };
      }>('select last_scan from ilias_file_inventories')
    ).rows[0]!.last_scan;
    oldReport.pages.forEach((item) => {
      delete item.links;
      delete item.nextPages;
    });
    await backend.db.query(
      'update ilias_file_inventories set last_scan=$1::jsonb',
      [JSON.stringify(oldReport)],
    );
    await inspector.getByRole('button', { name: /^Ordnerinhalt \(/ }).click();
    await inspector
      .getByRole('button', { name: 'Details aktualisieren', exact: true })
      .click();
    await expect(inspector).toContainText(
      'Aus den gespeicherten Ordnerpfaden rekonstruiert',
    );
    await inspector
      .getByRole('navigation', { name: 'Ordnerpfad' })
      .getByRole('button', { name: 'Analysis', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vorlesungen', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Kapitel', exact: true })
      .click();
    await inspector
      .locator('tbody')
      .getByRole('button', { name: 'Vertiefung', exact: true })
      .click();
    await inspector
      .getByRole('button', { name: 'Gefundene Dateien (105)', exact: true })
      .click();
    await inspector.getByLabel('Seiten und Dateien durchsuchen').fill('103');
    await expect(
      inspector.getByRole('link', { name: 'Vorlesung 103.pdf', exact: true }),
    ).toBeVisible();
    await switchAccount(page, secondFixtureAccount);
    await expect(
      page.getByRole('link', { name: 'Vorlesung 103.pdf', exact: true }),
    ).toHaveCount(0);
    // Wait for the new account's initial load before dismantling API routes.
    // The old inspector unmounts before the new workspace request completes.
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'In der Cloud gespeichert' })
        .first(),
    ).toBeVisible();
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
