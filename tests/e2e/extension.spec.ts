import { chromium, test, expect } from '@playwright/test';
import { resolve, join } from 'node:path';
import { readFile, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { digest } from '../../packages/push/src/index';
import { startIliasBrowserFixture } from './ilias-browser-fixture';
import {
  goToCourse,
  openProgressEditor,
  showCourseInfo,
} from './workspace-browser';
test('popup follows favourite course folders and sessions, recovers sync and activates daily checks', async ({
  browserName,
}, testInfo) => {
  test.setTimeout(120000);
  expect(browserName).toBe('chromium');
  const directory = await mkdtemp(join(tmpdir(), 'bot-popup-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  // Test-only grants simulate permissions already approved during configuration.
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  ) as Record<string, unknown>;
  manifest.host_permissions = [
    'https://ilias.studium.kit.edu/*',
    'http://localhost/*',
  ];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const iliasFixture = await startIliasBrowserFixture(directory);
  const backend = await startWorkspaceBackend();
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    ignoreHTTPSErrors: true,
    args: [
      '--no-proxy-server',
      `--host-resolver-rules=MAP ilias.studium.kit.edu:443 127.0.0.1:${iliasFixture.port}`,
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
    // ILIAS features are off by default; these tests exercise them.
    await worker.evaluate(() =>
      chrome.storage.local.set({ iliasFeatures: true }),
    );
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Fixture browser',
        extensionId,
        await digest('bot_sync_' + 'a'.repeat(43)),
        '2099-01-01T00:00:00Z',
      ],
    );
    let discoveryRequests = 0,
      syncRequests = 0,
      hold = false;
    await context.route('http://localhost:5173/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/discovery')) discoveryRequests++;
      if (path.endsWith('/sync')) {
        syncRequests++;
        if (hold)
          await new Promise<void>((resolve) => {
            unblock = resolve;
          });
      }
      const response = await route.fetch({ url: `${backend.origin}${path}` });
      // The fixture has no assistant; the page asks and is told so.
      if (!response.ok() && path !== '/api/assistant')
        throw new Error(`Connected backend ${path}: ${await response.text()}`);
      await route.fulfill({ response });
    });
    await context.route('https://*.supabase.co/auth/v1/user', async (route) =>
      route.fulfill({
        json: {
          id: fixtureAccount,
          email: 'fixture@example.com',
          app_metadata: { provider: 'email' },
          user_metadata: {},
        },
      }),
    );
    const app = await context.newPage();
    await app.addInitScript((account) => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem(
        'sb-fixture-auth-token',
        JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ sub: account, exp, role: 'authenticated' })).replace(/=/g, '')}.fixture`,
          refresh_token: 'fixture-refresh',
          token_type: 'bearer',
          expires_at: exp,
          expires_in: 3600,
          user: {
            id: account,
            email: 'fixture@example.com',
            app_metadata: { provider: 'email' },
            user_metadata: {},
          },
        }),
      );
    }, fixtureAccount);
    await app.goto('http://localhost:5173/');
    await expect(
      app.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await context.addCookies([
      {
        name: 'fixture_login',
        value: 'signed-in',
        domain: 'ilias.studium.kit.edu',
        path: '/',
        secure: true,
        httpOnly: true,
      },
    ]);
    const readPages = iliasFixture.requests;
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        connectionToken: 'bot_sync_' + 'a'.repeat(43),
        backoffUntil: Date.now() + 44 * 60000,
        failures: 10,
        syncLease: { id: 'interrupted-worker', until: Date.now() + 5 * 60000 },
      });
    });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popup.locator('#settings')).not.toHaveAttribute('open', '');
    await expect(popup.locator('#read-dashboard')).toBeEnabled();
    // Setup (disconnect, web search) plus the ILIAS actions.
    await expect(popup.getByRole('button')).toHaveCount(5);
    await expect(
      popup.getByRole('button', {
        name: 'Jetzt auf neue Dateien prüfen',
        exact: true,
      }),
    ).toBeEnabled();
    await expect(
      popup.getByRole('button', {
        name: 'Downloads aktualisieren',
        exact: true,
      }),
    ).toBeVisible();
    await expect(popup.locator('#status')).toContainText(
      'Die letzte Synchronisation wurde unterbrochen',
    );
    await popup.locator('body').screenshot({
      path: testInfo.outputPath('popup-configured.png'),
    });
    const ilias = await context.newPage();
    await ilias.goto(
      'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
    );
    // The sync button also works while another tab is active.
    const other = await context.newPage();
    await other.goto('about:blank');
    await popup.locator('#read-dashboard').click();
    await expect(popup.locator('#status')).toContainText(
      '1 Kurs geprüft · 2 Materialien gelesen.',
      { timeout: 25000 },
    );
    // Focus is a normal incoming-update trigger; no cloud-load action exists.
    await app.bringToFront();
    await app.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(app.locator('.overview-total')).toBeVisible();
    const rows = await backend.db.query('select * from ilias_documents');
    expect(rows.rows).toHaveLength(2);
    await goToCourse(app, 'Analysis');
    await showCourseInfo(app);
    await expect(
      app
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' })
        .getByRole('spinbutton', {
          name: 'Insgesamt vorhanden: Vorlesungen',
          exact: true,
        }),
    ).toHaveValue('1');
    await expect(app.locator('.document-row, .task-row')).toHaveCount(0);
    await openProgressEditor(app);
    await app
      .getByRole('spinbutton', { name: 'Gewicht je Element: Vorlesungen' })
      .fill('0.75');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: number }>(
              "select material_plan #>> '{lectures,weight}' as completion from courses where source_id='kit:crs:100'",
            )
          ).rows[0]?.completion,
      )
      .toBe('0.75');
    await app.reload();
    await showCourseInfo(app);
    await openProgressEditor(app);
    await expect(
      app.getByRole('spinbutton', { name: 'Gewicht je Element: Vorlesungen' }),
    ).toHaveValue('0.75');
    await expect(app.locator('.material-sources, .task-panel')).toHaveCount(0);
    // Existing folder choices remain supported by the sync protocol, even
    // though the course page no longer contains folder-editing cards.
    const sourceChange = await fetch(
      backend.origin + '/api/integration/material-sources',
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer fixture-user',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sourceId: 'kit:crs:100',
          materialSources: {
            lectures: {
              status: 'confirmed',
              url: 'https://ilias.studium.kit.edu/goto.php/fold/101',
            },
            exercises: {
              status: 'confirmed',
              url: 'https://ilias.studium.kit.edu/goto.php/fold/104',
            },
          },
        }),
      },
    );
    expect(sourceChange.ok, await sourceChange.text()).toBe(true);
    expect(discoveryRequests).toBe(1);
    expect(syncRequests).toBe(1);
    expect(iliasFixture.courseRequests()).toBe(1);
    expect(readPages).toEqual(
      expect.arrayContaining([
        '/goto.php/crs/100',
        '/goto.php/fold/101',
        '/goto.php/fold/102',
        '/goto.php/sess/103',
      ]),
    );
    expect(new URL(ilias.url()).searchParams.get('baseClass')).toBe(
      'ilDashboardGUI',
    );
    expect(
      await worker.evaluate(() =>
        chrome.storage.local.get([
          'backoffUntil',
          'backoffKind',
          'backoffCause',
          'failures',
          'connectionToken',
        ]),
      ),
    ).toEqual({
      backoffUntil: 0,
      backoffKind: null,
      backoffCause: null,
      failures: 0,
      connectionToken: 'bot_sync_' + 'a'.repeat(43),
    });
    await expect(popup.locator('#read-dashboard')).toBeEnabled();
    await popup
      .locator('body')
      .screenshot({ path: testInfo.outputPath('popup-complete.png') });
    // Dark like the website, however the computer is set.
    await popup.emulateMedia({ colorScheme: 'light' });
    await expect(popup.locator('html')).toHaveCSS(
      'background-color',
      'rgb(27, 24, 21)',
    );
    await worker.evaluate(async () => {
      await chrome.storage.local.set({ lastAttempt: 0 });
    });
    hold = true;
    await popup.locator('#read-dashboard').click();
    await expect.poll(() => syncRequests, { timeout: 25000 }).toBe(2);
    await expect(popup.locator('#read-dashboard')).toBeDisabled();
    await popup.close();
    const livePopup = await context.newPage();
    await livePopup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(livePopup.locator('#read-dashboard')).toBeDisabled();
    await expect(livePopup.locator('#read-label')).toHaveText(
      'Synchronisation läuft …',
    );
    expect(iliasFixture.courseRequests()).toBe(2);
    // Unit weights entered while an import is waiting must survive the import.
    await app
      .getByRole('spinbutton', { name: 'Gewicht je Element: Vorlesungen' })
      .fill('0.85');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: number }>(
              "select material_plan #>> '{lectures,weight}' as completion from courses where source_id='kit:crs:100'",
            )
          ).rows[0]?.completion,
      )
      .toBe('0.85');
    unblock!();
    hold = false;
    await expect
      .poll(
        async () =>
          (await worker.evaluate(() => chrome.storage.local.get('syncStatus')))
            .syncStatus,
      )
      .toContain('1 Kurs geprüft · 3 Materialien gelesen.');
    expect(iliasFixture.requests).toContain('/goto.php/fold/104');
    await app.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(app.locator('.material-sources')).toHaveCount(0);
    await expect(livePopup.locator('#read-dashboard')).toBeEnabled();
    expect(
      (
        await backend.db.query<{ completion: number }>(
          "select material_plan #>> '{lectures,weight}' as completion from courses where source_id='kit:crs:100'",
        )
      ).rows[0]!.completion,
    ).toBe('0.85');
    const secondView = await context.newPage();
    await secondView.goto('http://localhost:5173/');
    await goToCourse(secondView, 'Analysis');
    await showCourseInfo(secondView);
    await openProgressEditor(secondView);
    await expect(
      secondView.getByRole('spinbutton', {
        name: 'Gewicht je Element: Vorlesungen',
      }),
    ).toHaveValue('0.85');
    await app.route('**/api/workspace/changes', (route) =>
      route.fulfill({ status: 503, json: { error: 'Connection interrupted' } }),
    );
    await app
      .getByRole('spinbutton', { name: 'Gewicht je Element: Vorlesungen' })
      .fill('0.95');
    await expect(
      app.getByText(
        'Auf diesem Gerät gespeichert · Cloud wird erneut versucht',
        { exact: true },
      ),
    ).toBeVisible();
    await app.reload();
    await showCourseInfo(app);
    await openProgressEditor(app);
    await expect(
      app.getByRole('spinbutton', { name: 'Gewicht je Element: Vorlesungen' }),
    ).toHaveValue('0.95');
    await app.unroute('**/api/workspace/changes');
    await app.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              "select material_plan #>> '{lectures,weight}' as completion from courses where source_id='kit:crs:100'",
            )
          ).rows[0]?.completion,
      )
      .toBe('0.95');
    await secondView.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      secondView.getByRole('spinbutton', {
        name: 'Gewicht je Element: Vorlesungen',
      }),
    ).toHaveValue('0.95');
    await livePopup.locator('#settings > summary').click();
    await livePopup.locator('#allow-auto').click();
    await expect(livePopup.locator('#status')).toContainText(
      'Tägliche Dateiprüfung aktiviert',
    );
    expect(
      (
        await worker.evaluate(() =>
          chrome.storage.local.get('dailySyncEnabled'),
        )
      ).dailySyncEnabled,
    ).toBe(true);
    await expect(livePopup.locator('#allow-auto')).toHaveText(
      'Tägliche Dateiprüfung deaktivieren',
    );
    await livePopup.locator('#allow-auto').click();
    await expect(livePopup.locator('#status')).toContainText(
      'Tägliche Dateiprüfung deaktiviert',
    );
    expect(
      (
        await worker.evaluate(() =>
          chrome.storage.local.get('dailySyncEnabled'),
        )
      ).dailySyncEnabled,
    ).toBe(false);
    await ilias.close();
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await livePopup.locator('#read-dashboard').click();
    await expect(livePopup.locator('#status')).toContainText(
      '1 Kurs geprüft · 3 Materialien gelesen.',
      { timeout: 25000 },
    );
    expect(iliasFixture.courseRequests()).toBe(3);
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.session.get('syncHelperTabId'),
            )
          ).syncHelperTabId,
      )
      .toBeUndefined();
    expect(
      await worker.evaluate(() =>
        chrome.tabs.query({ url: 'https://ilias.studium.kit.edu/*' }),
      ),
    ).toHaveLength(0);
    await context.clearCookies();
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await livePopup.locator('#read-dashboard').click();
    await expect(livePopup.locator('#status')).toContainText(
      'ILIAS-Anmeldung erforderlich',
      { timeout: 10000 },
    );
    expect(syncRequests).toBe(3);
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.session.get('syncHelperTabId'),
            )
          ).syncHelperTabId,
      )
      .toBeUndefined();
    await context.addCookies([
      {
        name: 'fixture_login',
        value: 'signed-in',
        domain: 'ilias.studium.kit.edu',
        path: '/',
        secure: true,
        httpOnly: true,
      },
    ]);
    iliasFixture.state.rateLimit = true;
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await livePopup.locator('#read-dashboard').click();
    await expect(livePopup.locator('#status')).toContainText('HTTP 429/503', {
      timeout: 10000,
    });
    expect(syncRequests).toBe(3);
    const paused = await worker.evaluate(() =>
      chrome.storage.local.get(['backoffKind', 'backoffUntil']),
    );
    expect(paused.backoffKind).toBe('server-response');
    expect(paused.backoffUntil).toBeGreaterThan(Date.now() + 29 * 60000);
    await expect(livePopup.locator('#read-dashboard')).toBeEnabled();
    await worker.evaluate(() => chrome.storage.local.remove('connectionToken'));
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(setup.locator('#connection-state')).toHaveText('Einrichtung');
    await expect(setup.locator('#connect')).toBeVisible();
    await setup.locator('#manual-pair > summary').click();
    await expect(setup.locator('#pair-token')).toBeVisible();
    await expect(setup.locator('#read-dashboard')).toBeEnabled();
    await expect(setup.locator('#read-label')).toHaveText(
      'Erweiterung verbinden',
    );
    await setup.locator('#read-dashboard').click();
    await expect(setup.locator('#status')).toContainText(
      'Zuerst oben mit deinem Konto verbinden',
    );
  } finally {
    unblock?.();
    await context.close();
    await iliasFixture.close();
    await backend.close();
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
    path: resolve('.test-artifacts/extension/content-sync.js'),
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
    path: resolve('.test-artifacts/extension/content-sync.js'),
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
    path: resolve('.test-artifacts/extension/content-sync.js'),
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
    path: resolve('.test-artifacts/extension/content-sync.js'),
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
  await page.addScriptTag({
    path: resolve('.test-artifacts/extension/content.js'),
  });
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
