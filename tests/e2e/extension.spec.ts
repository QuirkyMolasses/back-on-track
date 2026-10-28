import { chromium, test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
test('discovery uses the verified membership fallback, sibling icons and pagination without a dashboard navigation link', async ({
  page,
}) => {
  const memberships = await readFile(
    'tests/fixtures/ilias-memberships-outer-icons.html',
    'utf8',
  );
  const requested: string[] = [];
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    const url = new URL(route.request().url());
    const membership =
      url.searchParams.get('baseClass')?.toLowerCase() ===
      'ilmembershipoverviewgui';
    if (membership) requested.push(url.href);
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: membership
        ? url.searchParams.has('offset')
          ? '<h1>Meine Kurse und Gruppen</h1><a href="/goto.php/crs/102">Weiterer Kurs</a>'
          : memberships
        : '<h1>Dashboard</h1>',
    });
  });
  await page.goto(
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ildashboardgui',
  );
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const discovered = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(discovered.discovery.courses.map((c) => c.id)).toEqual([
    'kit:crs:100',
    'kit:crs:101',
    'kit:crs:102',
  ]);
  expect(discovered.discovery.coverage).toBe('memberships');
  expect(discovered.complete).toBe(true);
  expect(requested).toHaveLength(2);
  // A fresh explicit discovery must not replay the previous 30-minute inventory.
  await page.evaluate(
    (cache) => window.__backOnTrackSync!('discovery', [], cache),
    discovered.cache,
  );
  expect(requested).toHaveLength(4);
});
test('a guest membership response leaves discovery incomplete rather than hiding known courses', async ({
  page,
}) => {
  const guest = await readFile(
    'tests/fixtures/kit-memberships-guest-observed.html',
    'utf8',
  );
  await page.route('https://ilias.studium.kit.edu/**', async (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        new URL(route.request().url()).searchParams.get('baseClass') ===
        'ilmembershipoverviewgui'
          ? guest
          : '<h1>Dashboard</h1>',
    }),
  );
  await page.goto(
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ildashboardgui',
  );
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const result = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(result.complete).toBe(false);
  expect(result.discovery.coverage).toBe('visible-only');
  expect(result.discovery.courses).toHaveLength(0);
  expect(result.warnings.join(' ')).toContain('Anmeldung');
  expect(result.warnings.join(' ')).toContain('Keine Kurse erkannt');
});
test('version-2 bundled discovery reads memberships and normalizes session documents', async ({
  page,
}) => {
  const members = await readFile(
    'tests/fixtures/ilias-memberships.html',
    'utf8',
  );
  const session = await readFile('tests/fixtures/ilias-session.html', 'utf8');
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    expect(route.request().method()).toBe('GET');
    const url = new URL(route.request().url());
    let html =
      '<h1>Dashboard</h1><a href="/ilias.php?baseClass=ilMembershipOverviewGUI">Meine Kurse und Gruppen</a>';
    if (url.searchParams.get('baseClass') === 'ilMembershipOverviewGUI')
      html = url.searchParams.has('offset')
        ? '<h1>Meine Kurse und Gruppen</h1>'
        : members;
    else if (url.pathname === '/goto.php/crs/100')
      html = '<h1>Analysis I</h1><a href="/goto.php/sess/7">Woche 7</a>';
    else if (url.pathname === '/goto.php/sess/7') html = session;
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: html,
    });
  });
  await page.goto(
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
  );
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const discovered = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(discovered.discovery.coverage).toBe('memberships');
  expect(discovered.discovery.courses.map((c) => c.id)).toEqual([
    'kit:crs:100',
    'kit:crs:101',
  ]);
  const selected = discovered.discovery.courses.filter(
    (c) => c.id === 'kit:crs:100',
  );
  const scanned = await page.evaluate(
    async (courses) => window.__backOnTrackSync!('sync', courses, {}),
    selected,
  );
  expect(scanned.batch.version).toBe(2);
  expect(scanned.batch.courses[0]!.documents).toHaveLength(2);
  expect(scanned.batch.courses[0]!.documents[0]).toMatchObject({
    uploadedOn: '2026-10-21',
    modifiedOn: '2026-10-23',
    folderPath: ['Woche 7'],
  });
});
test('bundled content adapter traverses same-origin fixture folders and leaves failed pages diagnosable', async ({
  page,
}) => {
  const course = await readFile(
    'tests/fixtures/ilias-course-modern.html',
    'utf8',
  );
  const folder = await readFile(
    'tests/fixtures/ilias-folder-legacy.html',
    'utf8',
  );
  const requested: string[] = [];
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    requested.push(route.request().url());
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: route.request().url().includes('/fold/300') ? folder : course,
    });
  });
  await page.goto('https://ilias.studium.kit.edu/goto.php/crs/100');
  await page.addScriptTag({ path: resolve('apps/extension/dist/content.js') });
  const snapshots = await page.evaluate(() =>
    window.__backOnTrackExtract!(true),
  );
  expect(snapshots).toHaveLength(2);
  expect(snapshots[1]!.category).toBe('Übungen');
  expect(snapshots[1]!.course!.id).toBe('kit:crs:100');
  expect(JSON.stringify(snapshots)).not.toContain('secret');
  expect(
    requested.every(
      (u) => new URL(u).origin === 'https://ilias.studium.kit.edu',
    ),
  ).toBe(true);
  await page.route(
    'https://ilias.studium.kit.edu/goto.php/fold/300',
    async (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<input type="password">',
      }),
  );
  const failed = await page.evaluate(() => window.__backOnTrackExtract!(true));
  expect(failed).toHaveLength(1);
  expect(failed[0]!.warnings.join(' ')).toContain('Seite nicht gelesen');
});
test('built MV3 extension mediates a versioned import with explicit website approval', async () => {
  const extensionPath = resolve('apps/extension/dist');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const extensionId = new URL(worker.url()).hostname;
    const payload = {
      kind: 'back-on-track/ilias',
      version: 1,
      exportedAt: '2026-10-27T10:00:00.000Z',
      courses: [
        {
          id: 'kit:crs:1',
          title: 'MV3 Import',
          url: 'https://ilias.studium.kit.edu/goto.php/crs/1',
          items: [
            {
              id: 'kit:file:2',
              title: 'Material aus Erweiterung',
              url: 'https://ilias.studium.kit.edu/goto.php/file/2',
              uploadedOn: null,
              category: null,
            },
          ],
        },
      ],
      diagnostics: [],
    };
    await worker.evaluate(async (data) => {
      await chrome.storage.local.set({ pending: data });
    }, payload);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#extension-id')).toHaveText(extensionId);
    await expect(
      popup.getByRole('button', { name: 'JSON exportieren' }),
    ).toBeEnabled();
    const page = await context.newPage();
    await page.goto('http://localhost:5173');
    await page
      .getByRole('button', { name: 'Import & Backup', exact: true })
      .first()
      .click();
    await page.getByLabel('Erweiterungs-ID').fill(extensionId);
    await page
      .getByRole('button', { name: 'Sync von ILIAS', exact: true })
      .click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const before = await page.evaluate(() =>
      localStorage.getItem('back-on-track:v1:local'),
    );
    expect(before).toBeNull();
    await page
      .getByRole('button', { name: 'Import freigeben', exact: true })
      .click();
    const state = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('back-on-track:v1:local')!),
    );
    expect(state.courses[0].items[0].title).toBe('Material aus Erweiterung');
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.permissions).toEqual([
      'activeTab',
      'scripting',
      'storage',
      'alarms',
    ]);
    expect(manifest.optional_permissions).toEqual(['notifications']);
    expect(manifest.host_permissions).toBeUndefined();
  } finally {
    await context.close();
  }
});
