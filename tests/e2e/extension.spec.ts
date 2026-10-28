import { chromium, test, expect } from '@playwright/test';
import { resolve, join } from 'node:path';
import { readFile, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
test('configured popup imports with one button and continues after it closes', async ({
  browserName,
}, testInfo) => {
  expect(browserName).toBe('chromium');
  const directory = await mkdtemp(join(tmpdir(), 'bot-popup-'));
  await cp(resolve('apps/extension/dist'), directory, { recursive: true });
  // Test-only grants simulate permissions already approved during configuration.
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  ) as Record<string, unknown>;
  manifest.host_permissions = [
    'https://ilias.studium.kit.edu/*',
    'http://localhost/*',
  ];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${directory}`,
      `--load-extension=${directory}`,
    ],
  });
  let unblock: (() => void) | undefined;
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const extensionId = new URL(worker.url()).hostname;
    const course = {
      source_id: 'kit:crs:100',
      title: 'Analysis',
      url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
      course_id: null,
      selected: true,
      notify: false,
      available: true,
      last_seen_at: new Date().toISOString(),
    };
    let discoveryRequests = 0,
      syncRequests = 0,
      hold = false;
    await context.route(
      'http://localhost:5173/api/integration**',
      async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/discovery')) {
          discoveryRequests++;
          expect(route.request().postDataJSON()).toMatchObject({
            scope: 'favorites',
            courses: [{ id: 'kit:crs:100' }],
          });
          await route.fulfill({ json: { ok: true } });
        } else if (path.endsWith('/sync')) {
          syncRequests++;
          expect(
            route.request().postDataJSON().courses[0].documents[0].title,
          ).toBe('Vorlesung 1.pdf');
          if (hold)
            await new Promise<void>((resolve) => {
              unblock = resolve;
            });
          await route.fulfill({
            json: { revision: syncRequests, events: [], documents: 1 },
          });
        } else
          await route.fulfill({
            json: {
              settings: {
                rules: [],
                notifications: {
                  enabled: false,
                  desktop: false,
                  push: false,
                  previews: false,
                  categories: [],
                },
                automatic: false,
                interval_minutes: 360,
              },
              courses: [course],
            },
          });
      },
    );
    await context.route('https://ilias.studium.kit.edu/**', async (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get('baseClass')?.toLowerCase()).not.toBe(
        'ilmembershipoverviewgui',
      );
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body:
          url.pathname === '/goto.php/crs/100'
            ? '<h1>Analysis</h1><a href="/goto.php/file/1">Vorlesung 1.pdf</a>'
            : '<h1>Dashboard</h1><section id="block_dash_fav_0"><a href="/goto.php/crs/100">Analysis</a></section>',
      });
    });
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        connectionToken: 'bot_sync_' + 'a'.repeat(43),
      });
    });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#settings')).not.toHaveAttribute('open', '');
    await expect(popup.locator('#read-dashboard')).toBeEnabled();
    await expect(popup.getByRole('button')).toHaveCount(1);
    await popup.locator('body').screenshot({
      path: testInfo.outputPath('popup-configured.png'),
    });
    const ilias = await context.newPage();
    await ilias.goto(
      'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
    );
    await popup.locator('#read-dashboard').click();
    await expect(popup.locator('#status')).toContainText(
      '1 Kurs geprüft · 1 Material gelesen.',
    );
    expect(discoveryRequests).toBe(1);
    expect(syncRequests).toBe(1);
    await expect(popup.locator('#read-dashboard')).toBeEnabled();
    await popup
      .locator('body')
      .screenshot({ path: testInfo.outputPath('popup-complete.png') });
    await popup.emulateMedia({ colorScheme: 'dark' });
    await popup
      .locator('body')
      .screenshot({ path: testInfo.outputPath('popup-dark.png') });
    await popup.emulateMedia({ colorScheme: 'light' });
    await worker.evaluate(async () => {
      await chrome.storage.local.set({ lastAttempt: 0, pageCache: {} });
    });
    hold = true;
    await popup.locator('#read-dashboard').click();
    await expect.poll(() => syncRequests).toBe(2);
    await expect(popup.locator('#read-dashboard')).toBeDisabled();
    await popup.close();
    unblock!();
    await expect
      .poll(
        async () =>
          (await worker.evaluate(() => chrome.storage.local.get('syncStatus')))
            .syncStatus,
      )
      .toContain('1 Kurs geprüft · 1 Material gelesen.');
    await worker.evaluate(() => chrome.storage.local.remove('connectionToken'));
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(setup.locator('#settings')).toHaveAttribute('open', '');
    await expect(setup.locator('#pair-token')).toBeVisible();
    await expect(setup.locator('#read-dashboard')).toBeDisabled();
  } finally {
    unblock?.();
    await context.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('discovers only dashboard favorites, follows their pagination and never requests memberships', async ({
  page,
}) => {
  const favorites = await readFile(
    'tests/fixtures/ilias-dashboard-favorites.html',
    'utf8',
  );
  const requested: string[] = [];
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().resourceType() === 'fetch') requested.push(url.href);
    expect(url.searchParams.get('baseClass')?.toLowerCase()).not.toBe(
      'ilmembershipoverviewgui',
    );
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: url.searchParams.has('fav_page')
        ? '<h1>Dashboard</h1><section id="block_dash_fav_0"><a href="/goto.php/crs/102">Weiterer Favorit</a></section>'
        : favorites,
    });
  });
  await page.goto(
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
  );
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const result = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(result.discovery.courses.map((c) => c.id)).toEqual([
    'kit:crs:100',
    'kit:crs:101',
    'kit:crs:102',
  ]);
  expect(result.discovery.scope).toBe('favorites');
  expect(result.discovery.coverage).toBe('visible-only');
  expect(result.complete).toBe(true);
  expect(requested).toHaveLength(1);
  await page.evaluate(
    (cache) => window.__backOnTrackSync!('discovery', [], cache),
    result.cache,
  );
  expect(requested).toHaveLength(2);
});

test('opens the dashboard when discovery starts on another page and leaves expired sessions incomplete', async ({
  page,
}) => {
  const guest = await readFile(
    'tests/fixtures/kit-memberships-guest-observed.html',
    'utf8',
  );
  const requested: string[] = [];
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    const url = new URL(route.request().url());
    requested.push(url.href);
    expect(url.searchParams.get('baseClass')?.toLowerCase()).not.toBe(
      'ilmembershipoverviewgui',
    );
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        url.searchParams.get('baseClass')?.toLowerCase() === 'ildashboardgui'
          ? guest
          : '<h1>Kurs</h1><a href="/ilias.php?baseClass=ilmembershipoverviewgui">Meine Kurse und Gruppen</a>',
    });
  });
  await page.goto('https://ilias.studium.kit.edu/goto.php/crs/100');
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const result = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(requested).toHaveLength(2);
  expect(result.complete).toBe(false);
  expect(result.discovery.courses).toHaveLength(0);
  expect(result.warnings.join(' ')).toContain('Anmeldung');
});

test('does not use membership items when the favorites block is missing', async ({
  page,
}) => {
  await page.route('https://ilias.studium.kit.edu/**', async (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<h1>Dashboard</h1><section><h2>Meine Kurse und Gruppen</h2><a href="/goto.php/crs/999">Nur Mitgliedschaft</a></section>',
    }),
  );
  await page.goto(
    'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
  );
  await page.addScriptTag({
    path: resolve('apps/extension/dist/content-sync.js'),
  });
  const result = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  expect(result.discovery.courses).toHaveLength(0);
  expect(result.complete).toBe(false);
  expect(result.warnings.join(' ')).toContain(
    'Dashboard-Favoriten nicht gefunden',
  );
});

test('normalizes nested session materials after choosing a favorite course', async ({
  page,
}) => {
  const session = await readFile('tests/fixtures/ilias-session.html', 'utf8');
  await page.route('https://ilias.studium.kit.edu/**', async (route) => {
    const url = new URL(route.request().url());
    const html =
      url.pathname === '/goto.php/sess/7'
        ? session
        : url.pathname === '/goto.php/crs/100'
          ? '<h1>Analysis I</h1><a href="/goto.php/sess/7">Woche 7</a>'
          : '<h1>Dashboard</h1><section id="block_dash_fav_0"><a href="/goto.php/crs/100">Analysis I</a><a href="/goto.php/crs/101">Lineare Algebra</a></section>';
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
  const result = await page.evaluate(() =>
    window.__backOnTrackSync!('discovery', [], {}),
  );
  const selected = result.discovery.courses.filter(
    (c) => c.id === 'kit:crs:100',
  );
  const scanned = await page.evaluate(
    (courses) => window.__backOnTrackSync!('sync', courses, {}),
    selected,
  );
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
    await popup.locator('#tools > summary').click();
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
