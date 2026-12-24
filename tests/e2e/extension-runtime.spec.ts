import { openPage } from './navigation';
import { chromium, test, expect } from '@playwright/test';
import { cp, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startIliasBrowserFixture } from './ilias-browser-fixture';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { digest } from '../../packages/push/src/index';
import { fixtureSession } from './workspace-browser';
import { connectBrowser } from './workspace-browser';

test('file monitor follows external repository folders and exposes their document links in Details', async () => {
  test.setTimeout(90000);
  const directory = await mkdtemp(join(tmpdir(), 'bot-external-inventory-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  );
  manifest.host_permissions = [
    'https://ilias.studium.kit.edu/*',
    'https://github.com/*',
    'http://localhost/*',
  ];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const ilias = await startIliasBrowserFixture(directory, {
    '100':
      '<h1>Analysis</h1><a href="https://github.com/uni/course">Repository</a><a href="/goto.php/fold/102">Übungen</a>',
  });
  const backend = await startWorkspaceBackend();
  const context = await chromium.launchPersistentContext(
    join(directory, 'profile'),
    {
      channel: 'chromium',
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        '--no-proxy-server',
        `--host-resolver-rules=MAP ilias.studium.kit.edu:443 127.0.0.1:${ilias.port}`,
        `--disable-extensions-except=${directory}`,
        `--load-extension=${directory}`,
      ],
    },
  );
  try {
    await connectBrowser(context, backend);
    const externalReads: string[] = [];
    await context.route('https://github.com/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().resourceType() !== 'document')
        return route.fulfill({ status: 204 });
      externalReads.push(path);
      const pages: Record<string, string> = {
        '/uni/course':
          '<main><h1>Repository</h1><a href="/uni/course/tree/main/slides">Slides</a><nav><a href="/uni/course/issues">Issues</a></nav></main>',
        '/uni/course/tree/main/slides':
          '<main><h1>Slides</h1><a href="/uni/course/blob/main/01.pdf">Vorlesung 1.pdf</a><a href="/uni/course/tree/main/week1">Week 1</a></main>',
        '/uni/course/tree/main/week1':
          '<main><h1>Week 1</h1><a href="/uni/course/blob/main/02.ipynb">Übung 2.ipynb</a></main>',
      };
      await route.fulfill({
        status: pages[path] ? 200 : 404,
        contentType: 'text/html; charset=utf-8',
        body: pages[path] ?? '<h1>Not found</h1>',
      });
    });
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
        'External inventory fixture',
        extensionId,
        await digest('bot_sync_' + 'a'.repeat(43)),
        '2099-01-01T00:00:00Z',
      ],
    );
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
    await worker.evaluate(
      async (accountId) =>
        chrome.storage.local.set({
          connectionToken: 'bot_sync_' + 'a'.repeat(43),
          connectionAccount: accountId,
          dailySyncEnabled: false,
          lastAttempt: 0,
        }),
      fixtureAccount,
    );
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await popup.locator('#check-files').click();
    await expect(popup.locator('#file-status')).toContainText(
      'Dateiinventar gespeichert',
      { timeout: 35000 },
    );
    expect(externalReads).toEqual([
      '/uni/course',
      '/uni/course/tree/main/slides',
      '/uni/course/tree/main/week1',
    ]);
    expect(
      (
        await backend.db.query<{ file_count: number }>(
          'select file_count from ilias_file_inventories',
        )
      ).rows[0]!.file_count,
    ).toBe(3);
    await context.addInitScript(
      (id) => localStorage.setItem('bot:extension-id', id),
      extensionId,
    );
    const app = await context.newPage();
    await app.goto('http://localhost:5173/');
    await openPage(app, 'Benachrichtigungen');
    await app.locator('.file-check-details > summary').click();
    const rows = app.locator('.scan-inspector tbody');
    await rows.getByRole('button', { name: 'Repository', exact: true }).click();
    await rows.getByRole('button', { name: 'Slides', exact: true }).click();
    await expect(
      rows.getByRole('link', { name: 'Vorlesung 1.pdf', exact: true }),
    ).toHaveAttribute('href', 'https://github.com/uni/course/blob/main/01.pdf');
    await rows.getByRole('button', { name: 'Week 1', exact: true }).click();
    await expect(
      rows.getByRole('link', { name: 'Übung 2.ipynb', exact: true }),
    ).toHaveAttribute(
      'href',
      'https://github.com/uni/course/blob/main/02.ipynb',
    );
    await app.screenshot({
      path: test.info().outputPath('external-document-details.png'),
      fullPage: true,
    });
  } finally {
    await context.close();
    await ilias.close();
    await backend.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('real alarms monitor files without a popup, survive worker restart, and archive and restore confirmed favourites', async () => {
  test.setTimeout(240000);
  const directory = await mkdtemp(join(tmpdir(), 'bot-alarm-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  );
  manifest.host_permissions = [
    'https://ilias.studium.kit.edu/*',
    'http://localhost/*',
  ];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  const ilias = await startIliasBrowserFixture(directory),
    backend = await startWorkspaceBackend();
  const launch = () =>
    chromium.launchPersistentContext(join(directory, 'profile'), {
      channel: 'chromium',
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        '--no-proxy-server',
        `--host-resolver-rules=MAP ilias.studium.kit.edu:443 127.0.0.1:${ilias.port}`,
        `--disable-extensions-except=${directory}`,
        `--load-extension=${directory}`,
      ],
    });
  let context = await launch();
  try {
    let worker =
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
        'Alarm fixture',
        extensionId,
        await digest('bot_sync_' + 'a'.repeat(43)),
        '2099-01-01T00:00:00Z',
      ],
    );
    let syncs = 0,
      probes = 0;
    const attachBackend = async () =>
      context.route('http://localhost:5173/api/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/sync')) syncs++;
        if (path === '/api/integration') probes++;
        const response = await route.fetch({
          url: backend.origin + path + new URL(route.request().url()).search,
        });
        await route.fulfill({ response });
      });
    await attachBackend();
    await context.addCookies([
      {
        name: 'fixture_login',
        value: 'signed-in',
        domain: 'ilias.studium.kit.edu',
        path: '/',
        secure: true,
        httpOnly: true,
        expires: Math.floor(Date.now() / 1000) + 86400,
      },
    ]);
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        connectionToken: 'bot_sync_' + 'a'.repeat(43),
        dailySyncEnabled: false,
        lastAttempt: 0,
      });
    });
    const firstPopup = await context.newPage();
    await firstPopup.goto(`chrome-extension://${extensionId}/popup.html`);
    await firstPopup.locator('#read-dashboard').click();
    await expect.poll(() => syncs, { timeout: 25000 }).toBe(1);
    await expect(firstPopup.locator('#status')).toContainText(
      '1 Kurs geprüft',
      { timeout: 25000 },
    );
    await firstPopup.close();
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        lastAttempt: 0,
        dailySyncEnabled: true,
      });
      await chrome.alarms.create('ilias-files', { when: Date.now() + 200 });
    });
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.local.get('lastFileCheckSuccess'),
            )
          ).lastFileCheckSuccess,
        { timeout: 25000 },
      )
      .toBeTruthy();
    const imported = (
      await backend.db.query<{ id: string }>('select id from courses')
    ).rows[0]!;
    const task = (
      await backend.db.query<{ id: string }>(
        'select id from learning_items order by id',
      )
    ).rows[0]!;
    await backend.db.query(
      'update learning_items set completion=.8 where id=$1',
      [task.id],
    );
    // Restart the actual browser/profile: worker globals disappear; durable state stays.
    await context.close();
    context = await launch();
    await attachBackend();
    worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    expect(new URL(worker.url()).hostname).toBe(extensionId);
    const beforeProbe = probes;
    // An alarm during the check at the browser's start is ignored, rightly;
    // so it rings again until one is heard.
    await expect(async () => {
      await worker.evaluate(() =>
        chrome.alarms.create('ilias-sync', { when: Date.now() + 200 }),
      );
      await expect
        .poll(() => probes, { timeout: 3000 })
        .toBeGreaterThan(beforeProbe);
    }).toPass({ timeout: 30000 });
    expect(syncs).toBe(1);
    expect(ilias.courseRequests()).toBe(2);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    ilias.setPage(
      '100',
      '<h1>Analysis</h1><a href="/goto.php/fold/101">Vorlesungen</a><a href="/goto.php/fold/102">Übungen</a><a href="/goto.php/fold/104">Neue Dateien</a>',
    );
    await context.route('https://*.supabase.co/auth/v1/user', (route) =>
      route.fulfill({ json: fixtureSession(fixtureAccount).user }),
    );
    const app = await context.newPage();
    await app.addInitScript(
      ({ session, extensionId }) => {
        localStorage.setItem('sb-fixture-auth-token', JSON.stringify(session));
        localStorage.setItem('bot:extension-id', extensionId);
      },
      { session: fixtureSession(fixtureAccount), extensionId },
    );
    await app.goto('http://localhost:5173/');
    await openPage(app, 'Benachrichtigungen');
    await expect(
      app.getByRole('button', {
        name: 'Tägliche Dateiprüfung deaktivieren',
        exact: true,
      }),
    ).toBeEnabled();
    await app.locator('.file-check-details > summary').click();
    await expect(
      app.getByRole('button', { name: 'Gelesene Seiten (4)', exact: true }),
    ).toBeVisible();
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await app
      .getByRole('button', {
        name: 'Jetzt auf neue Dateien prüfen',
        exact: true,
      })
      .click();
    await expect(app.locator('.scan-inspector')).toContainText(
      'Stand auf diesem Gerät',
      { timeout: 15000 },
    );
    await expect(
      app.locator('section[aria-labelledby="file-check-heading"]'),
    ).toContainText('4 Dateien', {
      timeout: 30000,
    });
    await expect(
      app.getByRole('button', { name: 'Gelesene Seiten (5)', exact: true }),
    ).toBeVisible();
    await app
      .getByRole('button', { name: 'Gefundene Dateien (4)', exact: true })
      .click();
    await expect(app.locator('.scan-inspector tbody')).toContainText(
      'Lösung 2.pdf',
    );
    await app.screenshot({
      path: test.info().outputPath('file-monitoring-connected.png'),
      fullPage: true,
    });
    expect(
      (
        await backend.db.query(
          'select document_source_id from notification_events order by document_source_id',
        )
      ).rows,
    ).toEqual([
      { document_source_id: 'kit:file:3' },
      { document_source_id: 'kit:file:4' },
    ]);
    expect(syncs).toBe(1);
    expect(
      (
        await backend.db.query<{ completion: string }>(
          'select completion from learning_items where id=$1',
          [task.id],
        )
      ).rows[0]!.completion,
    ).toBe('0.8');
    // A repeated inventory updates metadata without additional alerts.
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await popup.locator('#check-files').click();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ revision: number }>(
              'select revision from ilias_file_inventories',
            )
          ).rows[0]!.revision,
        { timeout: 30000 },
      )
      .toBe(3);
    expect(
      (await backend.db.query('select id from notification_events')).rows,
    ).toHaveLength(2);
    ilias.state.favourites = 'unknown';
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await popup.locator('#read-dashboard').click();
    await expect(popup.locator('#status')).toContainText(
      'Keine Favoriten-Kurse erkannt',
      { timeout: 10000 },
    );
    expect(
      (
        await backend.db.query(
          'select id from courses where archived_at is null',
        )
      ).rows,
    ).toHaveLength(1);
    ilias.state.favourites = 'empty';
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await popup.locator('#read-dashboard').click();
    await expect(popup.locator('#status')).toContainText('0 Kurse geprüft', {
      timeout: 10000,
    });
    expect(
      (
        await backend.db.query(
          'select id from courses where archived_at is null',
        )
      ).rows,
    ).toHaveLength(0);
    ilias.state.favourites = 'course';
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    await popup.locator('#read-dashboard').click();
    await expect(popup.locator('#status')).toContainText('1 Kurs geprüft', {
      timeout: 25000,
    });
    expect(
      (
        await backend.db.query<{ id: string }>(
          'select id from courses where archived_at is null',
        )
      ).rows[0]!.id,
    ).toBe(imported.id);
    expect(
      (
        await backend.db.query<{ completion: string }>(
          'select completion from learning_items where id=$1',
          [task.id],
        )
      ).rows[0]!.completion,
    ).toBe('0.8');
    expect(
      (
        await worker.evaluate(() =>
          chrome.storage.session.get('syncHelperTabId'),
        )
      ).syncHelperTabId,
    ).toBeUndefined();
  } finally {
    await context.close();
    await ilias.close();
    await backend.close();
    await rm(directory, { recursive: true, force: true });
  }
});
