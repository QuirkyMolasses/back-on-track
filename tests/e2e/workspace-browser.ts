import {
  expect,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from '@playwright/test';
import {
  fixtureIdentity,
  type startWorkspaceBackend,
  fixtureAccount,
} from './workspace-backend';
import type { Workspace } from '../../packages/domain/src/index';
export type Backend = Awaited<ReturnType<typeof startWorkspaceBackend>>;
export function fixtureSession(account: string) {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: account, exp: expires, role: 'authenticated' })).toString('base64url')}.fixture`,
    refresh_token: 'fixture-refresh',
    token_type: 'bearer',
    expires_at: expires,
    expires_in: 3600,
    user: {
      id: account,
      email: 'fixture@example.com',
      app_metadata: { provider: 'email' },
      user_metadata: {},
    },
  };
}
export async function seedWorkspace(
  backend: Backend,
  account: string,
  workspace: Workspace,
) {
  await backend.db.query(
    "select set_config('request.jwt.claim.sub',$1,false)",
    [account],
  );
  await backend.db.query('select save_workspace($1::jsonb,0)', [
    JSON.stringify(workspace),
  ]);
}
export async function connectBrowser(
  context: BrowserContext,
  backend: Backend,
  account = fixtureAccount,
  realtime = true,
) {
  const rooms = new Map<
    WebSocketRoute,
    {
      topic: string;
      joinRef: string;
      filters: { id: number; table: string; filter: string }[];
    }
  >();
  await context.routeWebSocket(
    'wss://fixture.supabase.co/realtime/**',
    (socket) => {
      if (!realtime) {
        socket.close();
        return;
      }
      socket.onMessage((raw) => {
        const [joinRef, ref, topic, event, payload] = JSON.parse(String(raw));
        const filters = (payload?.config?.postgres_changes ?? []).map(
          (filter: Record<string, unknown>, id: number) => ({
            ...filter,
            id: id + 1,
          }),
        );
        if (event === 'phx_join')
          rooms.set(socket, { topic, joinRef, filters });
        if (event === 'phx_leave') rooms.delete(socket);
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            'phx_reply',
            {
              status: 'ok',
              response:
                event === 'phx_join' ? { postgres_changes: filters } : {},
            },
          ]),
        );
      });
      socket.onClose(() => rooms.delete(socket));
    },
  );
  await context.route(
    'https://fixture.supabase.co/auth/v1/**',
    async (route) => {
      const id = fixtureIdentity(route.request().headers().authorization);
      await route.fulfill({
        status: id ? 200 : 401,
        json: id
          ? fixtureSession(id).user
          : { message: 'Unknown fixture identity' },
      });
    },
  );
  await context.route('http://localhost:5173/api/**', async (route) => {
    const url = new URL(route.request().url());
    const response = await route.fetch({
      url: backend.origin + url.pathname + url.search,
    });
    // Going offline mid-request lets the browser drop the request before the
    // fixture replies; that reply is then moot, not a test failure.
    await route.fulfill({ response }).catch((error: unknown) => {
      if (!String(error).includes('Route is already handled')) throw error;
    });
  });
  await context.addInitScript((session) => {
    if (!localStorage.getItem('sb-fixture-auth-token'))
      localStorage.setItem('sb-fixture-auth-token', JSON.stringify(session));
  }, fixtureSession(account));
  return {
    joined: () => rooms.size,
    notify(user = account, table = 'workspaces') {
      for (const [socket, room] of rooms) {
        const ids = room.filters
          .filter((f) => f.table === table && f.filter === `user_id=eq.${user}`)
          .map((f) => f.id);
        if (ids.length)
          socket.send(
            JSON.stringify([
              room.joinRef,
              null,
              room.topic,
              'postgres_changes',
              {
                ids,
                data: {
                  schema: 'public',
                  table,
                  type: 'UPDATE',
                  commit_timestamp: new Date().toISOString(),
                  columns: [],
                  record: { user_id: user },
                  old_record: {},
                },
              },
            ]),
          );
      }
    },
  };
}
export async function openProgressEditor(page: Page) {
  const editor = page.locator('.material-progress-editor');
  if (
    !(await editor.evaluate((element) => (element as HTMLDetailsElement).open))
  )
    await editor.locator('summary').click();
}
export async function openCourse(
  page: Page,
  name = 'Testkurs',
  editProgress = true,
) {
  await page.goto('/');
  await expect(
    page.getByText('In der Cloud gespeichert', { exact: true }).first(),
  ).toBeVisible();
  await goToCourse(page, name);
  await showCourseInfo(page);
  if (editProgress) await openProgressEditor(page);
}
/**
 * Opens a course the way a user would: from the sidebar when it lists
 * courses, otherwise (phones) from the Courses menu on the overview.
 */
export async function goToCourse(page: Page, name: string) {
  const link = page.locator('.sidebar-courses .course-link', { hasText: name });
  if (await link.isVisible()) return link.click();
  await page
    .getByRole('button', { name: /^(Übersicht|Overview)$/ })
    .first()
    .click();
  const tile = page.locator('.overview-total');
  const menu = tile.locator('.overview-tile-menu');
  if ((await menu.getAttribute('aria-expanded')) !== 'true') await menu.click();
  await tile.getByRole('link', { name, exact: true }).click();
}
/** Signed-in courses open full-screen in Learn; switch to the Info view. */
export async function showCourseInfo(page: Page) {
  const info = page.locator('.course-learn-action', { hasText: 'Info' });
  await expect(info.or(page.locator('.course-heading')).first()).toBeVisible();
  if (await info.isVisible()) await info.click();
  await expect(page.locator('.course-heading')).toBeVisible();
}
export async function switchAccount(page: Page, account: string) {
  await page.evaluate(async (session) => {
    const path = '/src/persistence.ts';
    const { cloud } = await import(path);
    const { error } = await cloud.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    if (error) throw error;
  }, fixtureSession(account));
}

/** Statistics are a closed section at the bottom of the Exams page. */
export async function openStatistics(page: Page) {
  await page
    .getByRole('button', { name: /^(Prüfungen|Exams)$/ })
    .first()
    .click();
  const toggle = page.getByRole('button', { name: /^(Statistik|Statistics)$/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
}

/**
 * Dark theme: the sidebar button on wide screens; on phones (no sidebar
 * footer) through Settings, returning to the page that was open.
 */
export async function switchToDark(page: Page) {
  const button = page.getByRole('button', { name: 'Darstellung', exact: true });
  if (await button.isVisible()) await button.click();
  else {
    const back = await page.evaluate(() => location.hash);
    await page.evaluate(() => (location.hash = '#settings'));
    await page
      .getByRole('combobox', { name: 'Darstellung', exact: true })
      .selectOption('dark');
    await page.evaluate((hash) => (location.hash = hash), back);
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
}
