import { openPage } from './navigation';
import { test, expect } from '@playwright/test';
import {
  connectBrowser,
  seedWorkspace,
  showCourseInfo,
  goToCourse,
} from './workspace-browser';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
const password = 'E2E encryption passphrase 2026';
async function unlock(page: import('@playwright/test').Page, pw = password) {
  await page.getByLabel('Encryption password', { exact: true }).fill(pw);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}
test('encrypts existing history and all new edits, stays unlocked on reload, locks on request and unlocks on a second device', async ({
  page,
  context,
  browser,
}, info) => {
  // Long by nature; the default limit is too tight on a busy computer.
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend(),
    otherContext = await browser.newContext();
  try {
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [fixtureCourse({ name: 'Encryption-Sentinel-Browser-Course' })],
    });
    await connectBrowser(context, backend);
    await connectBrowser(otherContext, backend);
    await context.addInitScript(
      ({ account }) => {
        const key = `back-on-track:v1:${account}:recovery`;
        if (localStorage.getItem(key) === null)
          localStorage.setItem(key, 'Legacy-Private-Recovery-Record');
      },
      { account: fixtureAccount },
    );
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ active: boolean }>(
              'select active from private_vaults where user_id=$1',
              [fixtureAccount],
            )
          ).rows[0]?.active,
      )
      .toBe(true);
    expect(
      (
        await backend.db.query('select * from courses where user_id=$1', [
          fixtureAccount,
        ])
      ).rows,
    ).toHaveLength(0);
    const traffic: { path: string; body: string }[] = [];
    page.on('request', (r) => {
      if (
        ['POST', 'PUT', 'PATCH'].includes(r.method()) &&
        r.url().includes('/api/')
      )
        traffic.push({
          path: new URL(r.url()).pathname,
          body: r.postData() ?? '',
        });
    });
    await goToCourse(page, 'Encryption-Sentinel-Browser-Course');
    await showCourseInfo(page);
    const completed = page.getByRole('spinbutton', {
      name: 'Davon erledigt: Vorlesungen',
      exact: true,
    });
    await page
      .getByRole('spinbutton', {
        name: 'Insgesamt vorhanden: Vorlesungen',
        exact: true,
      })
      .fill('10');
    await completed.fill('0.5');
    await completed.blur();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await openPage(page, 'Fitness');
    const minutes = page.getByRole('spinbutton', {
      name: 'Ausdauerminuten heute',
      exact: true,
    });
    await minutes.fill('37.5');
    await minutes.press('Tab');
    await expect(page.locator('.fitness-save-state')).toHaveText(
      'Im Konto gespeichert',
    );
    await expect(page.locator('.fitness-credit-bar')).toHaveAttribute(
      'data-minutes',
      '37.5',
    );
    const vault = (
      await backend.db.query(
        'select header,payload from private_vaults where user_id=$1',
        [fixtureAccount],
      )
    ).rows[0];
    expect(JSON.stringify(vault)).not.toContain(password);
    expect(JSON.stringify(vault)).not.toContain('Encryption-Sentinel');
    const local = await page.evaluate(async (account) => {
      async function records(name: string) {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const opened = indexedDB.open(name);
          opened.onsuccess = () => resolve(opened.result);
          opened.onerror = () => reject(opened.error);
        });
        return new Promise<unknown[]>((resolve, reject) => {
          const request = database
            .transaction('accounts')
            .objectStore('accounts')
            .getAll();
          request.onsuccess = () => {
            database.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        });
      }
      return {
        recovery: localStorage.getItem(`back-on-track:v1:${account}:recovery`),
        timer: localStorage.getItem(`bot:pomodoro:v1:${account}`),
        habits: localStorage.getItem(`bot:habits:v1:${account}`),
        workspace: await records('back-on-track-workspaces'),
        fitness: await records('back-on-track-fitness'),
      };
    }, fixtureAccount);
    for (const value of [local.recovery, local.timer, local.habits])
      expect(value).toMatch(/^back-on-track\/private-cache:/);
    for (const records of [local.workspace, local.fitness]) {
      expect(records.length).toBeGreaterThan(0);
      for (const record of records)
        expect(record).toMatchObject({
          format: 'back-on-track/private-cache',
          payload: { data: expect.any(String) },
        });
    }
    expect(JSON.stringify(local)).not.toContain(
      'Legacy-Private-Recovery-Record',
    );
    expect(JSON.stringify(local)).not.toContain('Encryption-Sentinel');
    expect(
      (
        await backend.db.query(
          'select * from fitness_accounts where user_id=$1',
          [fixtureAccount],
        )
      ).rows,
    ).toHaveLength(0);
    expect(traffic.length).toBeGreaterThan(0);
    for (const request of traffic) {
      expect(request.path).toBe('/api/private-vault');
      expect(request.body).not.toContain(password);
      expect(request.body).not.toContain('Encryption-Sentinel');
      expect(JSON.parse(request.body)).toHaveProperty('payload.data');
    }
    // The unlocked key is kept on this device, so a reload needs no password.
    await page.reload();
    await expect(minutes).toHaveValue('37.5');
    // Locking forgets the kept key; the password is required again.
    await page.goto('/#settings');
    // Locking loads the page again by itself; going on before that would abort.
    const locked = page.waitForEvent('load');
    await page.getByRole('button', { name: 'Lock encrypted content' }).click();
    await locked;
    await expect(
      page.getByRole('heading', {
        name: 'Unlock encrypted content',
        exact: true,
      }),
    ).toBeVisible();
    await page.goto('/#fitness');
    await page.reload();
    await expect(
      page.getByRole('heading', {
        name: 'Unlock encrypted content',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Fitness', exact: true }),
    ).toHaveCount(0);
    await unlock(page, 'an incorrect password');
    await expect(page.getByRole('alert')).toContainText('incorrect');
    await expect(
      page.getByRole('region', { name: 'Fitness', exact: true }),
    ).toHaveCount(0);
    await unlock(page);
    await expect(minutes).toHaveValue('37.5');
    const other = await otherContext.newPage();
    await other.goto('/#fitness');
    await unlock(other);
    await expect(
      other.getByRole('spinbutton', {
        name: 'Ausdauerminuten heute',
        exact: true,
      }),
    ).toHaveValue('37.5');
    await page.screenshot({
      path: info.outputPath('encrypted-fitness.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await otherContext.close();
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
