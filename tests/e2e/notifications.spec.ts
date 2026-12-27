import { openNotifications, openPage } from './navigation';
import { test, expect } from '@playwright/test';
import {
  emptyWorkspace,
  DEFAULT_SYNC_RULES,
  DEFAULT_NOTIFICATION_PREFERENCES,
  type IntegrationStatus,
} from '../../packages/domain/src/index';
const userId = '00000000-0000-4000-8000-000000000001';
test('signed-in notification settings, device management and history work without claiming offline discovery', async ({
  page,
}, testInfo) => {
  const status: IntegrationStatus = {
    settings: {
      rules: DEFAULT_SYNC_RULES,
      notifications: { ...DEFAULT_NOTIFICATION_PREFERENCES },
      automatic: false,
      interval_minutes: 360,
    },
    last_checked_at: null,
    last_success_at: null,
    last_error: null,
    discovery_coverage: 'visible-only',
    courses: [],
    devices: [
      {
        id: crypto.randomUUID(),
        label: 'Fixture phone',
        active: true,
        created_at: '2026-10-27T12:00:00Z',
      },
    ],
    events: [
      {
        id: crypto.randomUUID(),
        title: 'Übung 7.pdf',
        category: 'Übungsblätter',
        url: 'https://ilias.studium.kit.edu/goto.php/file/701',
        course_id: null,
        created_at: '2026-10-27T12:00:00Z',
        read_at: null,
      },
    ],
    feeds: [],
    connections: [],
    pushConfigured: true,
    feedConfigured: true,
  };
  await page.route('https://*.supabase.co/**', async (route) => {
    const url = route.request().url();
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(
        url.includes('/auth/v1/user')
          ? {
              id: userId,
              email: 'fixture@example.com',
              app_metadata: { provider: 'email' },
              user_metadata: {},
            }
          : { revision: 0, workspace: null },
      ),
    });
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname,
      method = route.request().method();
    if (path === '/api/integration/settings' && method === 'PUT')
      status.settings = route.request().postDataJSON();
    if (path === '/api/devices' && method === 'DELETE') status.devices = [];
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(
        path === '/api/access'
          ? { status: 'approved', admin: false, approvalsEnabled: false }
          : path === '/api/private-vault'
            ? { vault: null }
            : path === '/api/private-mode'
              ? { accountId: userId, active: false, publicKey: null }
              : path === '/api/integration'
                ? status
                : path === '/api/workspace'
                  ? {
                      revision: 0,
                      workspace: emptyWorkspace(),
                      documents: [],
                      archive: [],
                      conflicts: [],
                      integration: status,
                    }
                  : { ok: true },
      ),
    });
  });
  await page.goto('/');
  await page.evaluate(async (id) => {
    const modulePath = '/src/persistence.ts';
    const { cloud } = await import(modulePath);
    if (!cloud) throw new Error('E2E public Supabase configuration missing');
    const project = new URL(cloud.supabaseUrl).hostname.split('.')[0];
    const expires = Math.floor(Date.now() / 1000) + 3600;
    const payload = btoa(
      JSON.stringify({ sub: id, exp: expires, role: 'authenticated' }),
    ).replace(/=/g, '');
    const access = `eyJhbGciOiJIUzI1NiJ9.${payload}.fixture`;
    localStorage.setItem(
      `sb-${project}-auth-token`,
      JSON.stringify({
        access_token: access,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_at: expires,
        expires_in: 3600,
        user: {
          id,
          email: 'fixture@example.com',
          app_metadata: { provider: 'email' },
          user_metadata: {},
        },
      }),
    );
  }, userId);
  await page.reload();
  await openNotifications(page);
  await expect(page.getByText('Übung 7.pdf', { exact: false })).toBeVisible();
  await expect(
    page.getByText(
      'Neue Materialien werden erkannt, solange dein Browser geöffnet',
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByRole('checkbox', {
      name: 'Benachrichtigungen aktivieren',
      exact: true,
    })
    .check();
  await expect(
    page.getByRole('checkbox', {
      name: 'Benachrichtigungen aktivieren',
      exact: true,
    }),
  ).toBeChecked();
  // The box is ticked at once; saving takes a moment longer.
  await expect.poll(() => status.settings.notifications.enabled).toBe(true);
  await expect(
    page.getByRole('button', {
      name: 'Jetzt auf neue Dateien prüfen',
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Jetzt auf neue Dateien prüfen', exact: true })
    .click();
  await expect(page.getByRole('alert')).toContainText(
    'Dateiprüfungen laufen auf deinem Computer',
  );
  await page.screenshot({
    path: testInfo.outputPath('file-monitoring.png'),
    fullPage: true,
  });
  await expect(
    page.getByRole('checkbox', {
      name: 'Private Kurs-/Dokumenttitel in Vorschauen anzeigen (standardmäßig aus)',
      exact: true,
    }),
  ).not.toBeChecked();
  await page
    .locator('.rule-row', { hasText: 'Fixture phone' })
    .getByRole('button', { name: 'Entfernen', exact: true })
    .click();
  await expect(page.getByText('Fixture phone', { exact: false })).toHaveCount(
    0,
  );
});
test('PWA manifest and icons are served without conflicting SPA redirects', async ({
  request,
}) => {
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBe(true);
  const data = await manifest.json();
  expect(data.display).toBe('standalone');
  expect(data.scope).toBe('/');
  const serviceWorker = await request.get('/sw.js');
  expect(serviceWorker.ok()).toBe(true);
  expect(serviceWorker.headers()['content-type']).toContain('javascript');
  for (const icon of data.icons) {
    const response = await request.get(icon.src);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toContain('image/png');
  }
});

test('it is dark before anything has loaded, stays light when chosen, and the phone has its own page', async ({
  page,
}, testInfo) => {
  const background = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
  await page.emulateMedia({ colorScheme: 'light' });
  // No script of the app arrives: what the very first moment looks like.
  await page.route('**/src/main.tsx*', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute(
    'content',
    'dark',
  );
  await page.unroute('**/src/main.tsx*');
  await page.reload();
  const menu = page.getByRole('navigation', { name: 'Hauptnavigation' });
  await menu.waitFor();
  expect(await background()).toBe('dark');
  await page.screenshot({ path: testInfo.outputPath('start.png') });

  await expect(
    menu.getByRole('button', { name: 'Benachrichtigungen' }),
  ).toHaveCount(0);
  await openPage(page, 'Handy');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Handy' }),
  ).toBeVisible();
  await expect(page.getByRole('region', { name: 'Android-App' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mobile.png') });

  await openPage(page, 'Einstellungen');
  await expect(page.getByRole('region', { name: 'Android-App' })).toHaveCount(
    0,
  );
  const choice = page.getByRole('combobox', {
    name: 'Darstellung',
    exact: true,
  });
  await expect(choice).toHaveValue('dark');
  await choice.selectOption('system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(choice).toHaveValue('system');
  await choice.selectOption('light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await background()).toBe('light');
  await page.screenshot({ path: testInfo.outputPath('light.png') });
});
