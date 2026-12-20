import { test, expect, type BrowserContext } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './workspace-backend';
import {
  connectBrowser,
  fixtureSession,
  openCourse,
  seedWorkspace,
  switchAccount,
  showCourseInfo,
} from './workspace-browser';

test.describe('independent browser sessions and interrupted networks', () => {
  let backend: Awaited<ReturnType<typeof startWorkspaceBackend>>;
  const contexts: BrowserContext[] = [];
  let course: ReturnType<typeof fixtureCourse>;
  test.beforeEach(async () => {
    backend = await startWorkspaceBackend();
    course = fixtureCourse({
      materialPlan: { other: { total: 100, completed: 60 } },
    });
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
  });
  test.afterEach(async () => {
    await Promise.all(contexts.splice(0).map((c) => c.close()));
    await backend.close();
  });

  test('keeps both tabs signed in when they recover an expired session together', async ({
    browser,
  }) => {
    const storageKey = 'sb-fixture-auth-token';
    const session = fixtureSession(fixtureAccount);
    const context = await browser.newContext({
      storageState: {
        cookies: [],
        origins: [
          {
            origin: 'http://localhost:5173',
            localStorage: [
              {
                name: storageKey,
                value: JSON.stringify({ ...session, expires_at: 1 }),
              },
            ],
          },
        ],
      },
    });
    contexts.push(context);
    await connectBrowser(context, backend);
    const first = await context.newPage();
    const second = await context.newPage();
    const pages = [first, second];
    const signOut = (page: typeof first) =>
      page.getByRole('button', { name: 'Abmelden', exact: true });
    let releaseRefresh!: () => void;
    const refreshCanFinish = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let refreshes = 0;
    await context.route(
      '**/auth/v1/token?grant_type=refresh_token',
      async (route) => {
        if (++refreshes === 1) {
          await refreshCanFinish;
          await route.fulfill({
            json: { ...session, refresh_token: 'fixture-rotated-refresh' },
          });
        } else {
          await route.fulfill({
            status: 400,
            json: {
              code: 'refresh_token_already_used',
              message: 'Invalid Refresh Token: Already Used',
            },
          });
        }
      },
    );

    try {
      await first.goto('/#settings');
      await expect.poll(() => refreshes).toBe(1);
      await second.goto('/#settings');
      // Wait until the second tab has queued for the lock or its refresh
      // failure has cleared the session while the first response is held.
      await expect
        .poll(() =>
          second.evaluate(async (key) => {
            const { pending = [] } = await navigator.locks.query();
            return (
              pending.some((lock) => lock.name === `lock:${key}`) ||
              localStorage.getItem(key) === null
            );
          }, storageKey),
        )
        .toBe(true);
    } finally {
      releaseRefresh();
    }

    await Promise.all(pages.map((page) => expect(signOut(page)).toBeVisible()));
    expect(refreshes).toBe(1);

    await context.route('**/auth/v1/logout?scope=global', (route) =>
      route.fulfill({ status: 204 }),
    );
    await signOut(first).click();
    await Promise.all(
      pages.map((page) =>
        expect(
          page.getByRole('button', { name: 'Anmeldelink senden' }),
        ).toBeVisible(),
      ),
    );
  });

  test('merges simultaneous edits from separate devices and receives realtime updates without focus or polling', async ({
    browser,
  }) => {
    const a = await browser.newContext(),
      b = await browser.newContext();
    contexts.push(a, b);
    const relayA = await connectBrowser(a, backend),
      relayB = await connectBrowser(b, backend);
    const first = await a.newPage(),
      second = await b.newPage();
    await second.clock.install();
    await Promise.all([openCourse(first), openCourse(second)]);
    await expect.poll(() => relayA.joined() + relayB.joined()).toBe(2);
    await second.clock.pauseAt(
      new Date(await second.evaluate(() => Date.now() + 5000)),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = 0;
    for (const context of [a, b])
      await context.route('**/api/workspace/changes', async (route) => {
        waiting++;
        await gate;
        const response = await route.fetch({
          url: backend.origin + '/api/workspace/changes',
        });
        await route.fulfill({ response });
      });
    await first
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('75');
    await second
      .getByRole('button', { name: 'Dranbleiben', exact: true })
      .click();
    await second.clock.runFor(1100);
    await expect.poll(() => waiting).toBe(2);
    release();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
              [course.id],
            )
          ).rows[0]?.completion,
      )
      .toBe('75');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ mode: string }>(
              'select mode from courses where id=$1',
              [course.id],
            )
          ).rows[0]?.mode,
      )
      .toBe('track');
    await expect(
      first.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    relayA.notify();
    relayB.notify();
    await expect(
      second.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('75');
    await expect(
      first.getByRole('button', { name: 'Dranbleiben', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      (await backend.db.query('select * from workspace_conflicts')).rows,
    ).toHaveLength(0);
  });

  test('retries a committed save whose response was lost without a second database commit', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend);
    const page = await context.newPage();
    await openCourse(page);
    const requests: string[] = [];
    let lose = true;
    await page.route('**/api/workspace/changes', async (route) => {
      requests.push(route.request().postDataJSON().requestId);
      const response = await route.fetch({
        url: backend.origin + '/api/workspace/changes',
      });
      if (lose) {
        lose = false;
        await route.abort('failed');
      } else await route.fulfill({ response });
    });
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('80');
    await expect(
      page.getByText(
        'Auf diesem Gerät gespeichert · Cloud wird erneut versucht',
        { exact: true },
      ),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('80');
    expect(requests).toHaveLength(2);
    expect(new Set(requests).size).toBe(1);
    expect(
      (await backend.db.query('select * from workspace_requests')).rows,
    ).toHaveLength(1);
    expect(
      (
        await backend.db.query<{ revision: number }>(
          'select revision from workspaces where user_id=$1',
          [fixtureAccount],
        )
      ).rows[0]!.revision,
    ).toBe(2);
  });

  test('retains a conflict choice through a backend outage and reload while independent edits still save', async ({
    browser,
  }) => {
    const a = await browser.newContext(),
      b = await browser.newContext();
    contexts.push(a, b);
    await connectBrowser(a, backend);
    await connectBrowser(b, backend);
    const first = await a.newPage(),
      second = await b.newPage();
    await Promise.all([openCourse(first), openCourse(second)]);
    await first
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('75');
    await expect(
      first.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await second
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('90');
    await second
      .getByRole('button', { name: 'Dranbleiben', exact: true })
      .click();
    await expect(
      second.getByRole('heading', {
        name: 'Welche Änderung möchtest du behalten?',
      }),
    ).toBeVisible();
    expect(
      (
        await backend.db.query<{ mode: string }>(
          'select mode from courses where id=$1',
          [course.id],
        )
      ).rows[0]!.mode,
    ).toBe('track');
    await second.route('**/api/workspace/changes', (route) =>
      route.abort('failed'),
    );
    await second
      .getByRole('button', { name: 'Meine Änderung: 90', exact: true })
      .click();
    await expect(
      second.getByText(
        'Auf diesem Gerät gespeichert · Cloud wird erneut versucht',
        { exact: true },
      ),
    ).toBeVisible();
    await second.reload();
    await expect(
      second.getByRole('heading', {
        name: 'Welche Änderung möchtest du behalten?',
      }),
    ).toBeVisible();
    await second.unroute('**/api/workspace/changes');
    await second.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(
      second.getByRole('heading', {
        name: 'Welche Änderung möchtest du behalten?',
      }),
    ).toHaveCount(0);
    await expect(
      second.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('90');
    expect(
      (await backend.db.query('select * from workspace_conflicts')).rows,
    ).toHaveLength(0);
  });

  test('keeps an in-flight edit in its original account when the user switches accounts', async ({
    browser,
  }) => {
    const other = fixtureCourse({
      name: 'Other account course',
      materialPlan: { other: { total: 100, completed: 60 } },
    });
    await seedWorkspace(backend, secondFixtureAccount, {
      ...emptyWorkspace(),
      courses: [other],
    });
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend);
    const page = await context.newPage();
    await openCourse(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = false,
      finished = false;
    await page.route('**/api/workspace/changes', async (route) => {
      waiting = true;
      await gate;
      const response = await route.fetch({
        url: backend.origin + '/api/workspace/changes',
      });
      await route.fulfill({ response });
      finished = true;
    });
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('85');
    await expect.poll(() => waiting).toBe(true);
    await switchAccount(page, secondFixtureAccount);
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    await expect(
      page.getByRole('heading', { level: 3, name: other.name }),
    ).toBeVisible();
    release();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
              [course.id],
            )
          ).rows[0]?.completion,
      )
      .toBe('85');
    expect(
      (
        await backend.db.query<{ completion: string }>(
          "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
          [other.id],
        )
      ).rows[0]!.completion,
    ).toBe('60');
    await expect.poll(() => finished).toBe(true);
    await page.unroute('**/api/workspace/changes');
    await switchAccount(page, fixtureAccount);
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    await page
      .locator('.course-row')
      .filter({ hasText: course.name })
      .getByRole('link')
      .click();
    await showCourseInfo(page);
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('85');
  });

  test('uses the 30-second fallback when realtime is unavailable, without a focus event', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend, fixtureAccount, false);
    const page = await context.newPage();
    await page.clock.install();
    await openCourse(page);
    await page.clock.pauseAt(
      new Date(await page.evaluate(() => Date.now() + 5000)),
    );
    await backend.db.query(
      "update courses set material_plan=jsonb_set(material_plan,'{other,completed}','95') where id=$1",
      [course.id],
    );
    await backend.db.query(
      'update workspaces set revision=revision+1 where user_id=$1',
      [fixtureAccount],
    );
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('60');
    await page.clock.runFor(31000);
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('95');
  });

  test('recovers an offline edit after its tab is closed, without reclaiming a live tab', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend);
    const page = await context.newPage();
    await openCourse(page);
    await page.route('**/api/workspace/changes', (route) =>
      route.abort('failed'),
    );
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('88');
    await expect(
      page.getByText(
        'Auf diesem Gerät gespeichert · Cloud wird erneut versucht',
        { exact: true },
      ),
    ).toBeVisible();
    const copiedTab = context.waitForEvent('page');
    await page.evaluate(() => {
      window.open('/', '_blank');
    });
    const livePeer = await copiedTab;
    await openCourse(livePeer);
    expect(
      await livePeer.evaluate(() =>
        sessionStorage.getItem('bot:workspace-client'),
      ),
    ).not.toBe(
      await page.evaluate(() => sessionStorage.getItem('bot:workspace-client')),
    );
    await expect(
      livePeer.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('60');
    await page.close();
    await livePeer.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(
      livePeer.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('88');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
              [course.id],
            )
          ).rows[0]?.completion,
      )
      .toBe('88');
  });

  test('migrates an old browser snapshot once without reapplying stale progress in new tabs', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend);
    const legacy = { ...emptyWorkspace(), courses: [structuredClone(course)] };
    legacy.courses[0]!.items[0]!.completion = 0.2;
    legacy.courses[0]!.materialPlan!.other!.completed = 20;
    await context.addInitScript(
      ({ account, legacy }) => {
        const key = `back-on-track:v1:${account}`;
        if (!localStorage.getItem(key))
          localStorage.setItem(key, JSON.stringify(legacy));
      },
      { account: fixtureAccount, legacy },
    );
    const page = await context.newPage();
    await openCourse(page);
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('20');
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('80');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    const second = await context.newPage();
    await openCourse(second);
    await expect(
      second.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('80');
    expect(
      (
        await backend.db.query<{ completion: string }>(
          "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
          [course.id],
        )
      ).rows[0]!.completion,
    ).toBe('80');
  });

  test('does not pretend an edit was saved when browser storage is full', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    contexts.push(context);
    await connectBrowser(context, backend);
    const page = await context.newPage();
    await openCourse(page);
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('bot:pending:'))
          throw new DOMException('Browser storage full', 'QuotaExceededError');
        original.call(this, key, value);
      };
    });
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .fill('99');
    await page
      .getByRole('spinbutton', { name: 'Davon erledigt: Weitere Materialien' })
      .blur();
    await expect(page.getByRole('alert')).toContainText('Browser storage full');
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Weitere Materialien',
      }),
    ).toHaveValue('60');
    expect(
      (
        await backend.db.query<{ completion: string }>(
          "select material_plan #>> '{other,completed}' as completion from courses where id=$1",
          [course.id],
        )
      ).rows[0]!.completion,
    ).toBe('60');
  });
});
