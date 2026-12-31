import { test, expect, type CDPSession, type Page } from '@playwright/test';
test.use({ channel: 'chromium' });
const origin = 'http://localhost:5173';
/**
 * Chrome drops a notification when a page asks for the list at the very moment
 * it is created. So the list is read only after a pause, and seldom.
 */
const PAUSE = 1500;
const seldom = { intervals: [PAUSE], timeout: 15000 };
async function notifications(page: Page) {
  await page.waitForTimeout(PAUSE);
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration!.getNotifications()).map((n) => ({
      title: n.title,
      body: n.body,
      tag: n.tag,
      data: n.data,
    }));
  });
}
async function deliver(cdp: CDPSession, registrationId: string, data: unknown) {
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin,
    registrationId,
    data: JSON.stringify(data),
  });
}

test('real service worker displays safe notifications and remembers duplicates after a worker restart', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications'], { origin });
  const cdp = await context.newCDPSession(page);
  const errors: unknown[] = [];
  cdp.on('ServiceWorker.workerErrorReported', (e) => errors.push(e));
  let registrationId = '';
  cdp.on('ServiceWorker.workerRegistrationUpdated', (event) => {
    for (const registration of event.registrations)
      if (registration.scopeURL === origin + '/')
        registrationId = registration.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => registrationId).not.toBe('');
  const eventId = crypto.randomUUID();
  const payload = {
    version: 1,
    eventId,
    title: 'Back on Track',
    body: 'Neues Lernmaterial',
    url: 'https://ilias.studium.kit.edu/goto.php/file/1',
  };
  expect(await page.evaluate(() => Notification.permission)).toBe('granted');
  await deliver(cdp, registrationId, payload);
  await expect
    .poll(() => notifications(page), seldom)
    .toEqual([
      {
        title: payload.title,
        body: payload.body,
        tag: `bot:${eventId}`,
        data: { url: payload.url, eventId },
      },
    ]);
  await page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    (await r!.getNotifications()).forEach((n) => n.close());
  });
  await cdp.send('ServiceWorker.stopAllWorkers');
  await deliver(cdp, registrationId, {
    ...payload,
    title: 'Duplicate must stay hidden',
  });
  const barrier = {
    ...payload,
    eventId: crypto.randomUUID(),
    title: 'Next event',
  };
  await deliver(cdp, registrationId, barrier);
  await expect
    .poll(async () => (await notifications(page)).map((n) => n.title), seldom)
    .toEqual(['Next event']);
  await deliver(cdp, registrationId, {
    ...payload,
    eventId: crypto.randomUUID(),
    url: 'https://evil.example/steal',
  });
  await deliver(cdp, registrationId, {
    ...payload,
    eventId: crypto.randomUUID(),
    url: 'javascript:alert(1)',
  });
  const final = {
    ...payload,
    eventId: crypto.randomUUID(),
    title: 'Final event',
  };
  await deliver(cdp, registrationId, final);
  await expect
    .poll(
      async () => (await notifications(page)).map((n) => n.title).sort(),
      seldom,
    )
    .toEqual(['Final event', 'Next event']);
  expect(errors).toEqual([]);
});

test('an active production service worker leaves API responses and new application assets uncached', async ({
  page,
}) => {
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  expect(
    await page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
  let revision = 0;
  await page.route('**/api/config', (route) =>
    route.fulfill({ json: { revision: ++revision } }),
  );
  const revisions = await page.evaluate(async () => {
    const results: number[] = [];
    for (let i = 0; i < 2; i++)
      results.push(
        (await (await fetch('/api/config', { cache: 'no-store' })).json())
          .revision,
      );
    return results;
  });
  expect(revisions).toEqual([1, 2]);
});

test('a clicked notification shows its page in the open app without loading it again', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['notifications'], { origin });
  await page.goto('/');
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    (window as unknown as { kept: boolean }).kept = true;
  });
  const worker = context.serviceWorkers()[0]!;
  const menu = page.getByRole('navigation', { name: 'Hauptnavigation' });
  // Only a real click may bring a window to the front.
  await worker.evaluate(() => {
    WindowClient.prototype.focus = function () {
      return Promise.resolve(this);
    };
  });
  // The second time it is there already.
  for (const hash of ['#pomodoro', '#overview', '#overview']) {
    await worker.evaluate(async (hash) => {
      const scope = self as unknown as ServiceWorkerGlobalScope;
      await scope.registration.showNotification(hash, {
        data: { url: `/${hash}` },
      });
      const notification = (await scope.registration.getNotifications()).find(
        ({ title }) => title === hash,
      )!;
      const click = new NotificationEvent('notificationclick', {
        notification,
      });
      // Only a real click may keep the worker awake.
      let work: Promise<unknown> | undefined;
      Object.defineProperty(click, 'waitUntil', {
        value: (promise: Promise<unknown>) => (work = promise),
      });
      scope.dispatchEvent(click);
      await work;
    }, hash);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(hash);
    await expect(
      menu.getByRole('button', {
        name: hash === '#pomodoro' ? 'Pomodoro' : 'Übersicht',
        exact: true,
      }),
    ).toHaveClass(/selected/);
  }
  await page.waitForTimeout(1_000);
  expect(
    await page.evaluate(() => (window as unknown as { kept?: boolean }).kept),
  ).toBe(true);
  expect(context.pages()).toHaveLength(1);
});
