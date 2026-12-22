import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('encrypted accounts drop the live channel and hidden tabs stop polling', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    const relay = await connectBrowser(context, backend);
    await page.clock.install();
    // Each vault check, with whether the tab was visible when it was sent.
    await page.addInitScript(() => {
      const sent: string[] = [];
      Object.assign(window, { vaultChecks: sent });
      const original = window.fetch;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes('/api/private-vault?known='))
          sent.push(document.visibilityState);
        return original(input, init);
      };
    });
    const checks = () =>
      page.evaluate(
        () => (window as unknown as { vaultChecks: string[] }).vaultChecks,
      );

    // Readable storage keeps its live channel.
    await page.goto('/#settings');
    await expect.poll(() => relay.joined(), { timeout: 15000 }).toBe(1);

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

    // Encrypted: the vault check covers changes, the channel closes.
    await page.reload();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await page.clock.fastForward(6000);
    await expect.poll(() => relay.joined(), { timeout: 15000 }).toBe(0);

    // A visible tab checks the vault every 30 seconds…
    await page.clock.fastForward(31_000);
    await expect.poll(async () => (await checks()).length).toBeGreaterThan(0);
    // …a hidden one does not.
    await page.evaluate(() =>
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      }),
    );
    // Work that started while visible may still finish; then it stays quiet.
    await page.waitForTimeout(3000);
    const before = (await checks()).length;
    await page.clock.fastForward(95_000);
    await page.waitForTimeout(1000);
    expect((await checks()).length).toBe(before);
    // Coming back checks right away.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
      window.dispatchEvent(new Event('focus'));
    });
    await expect
      .poll(async () => (await checks()).length)
      .toBeGreaterThan(before);
  } finally {
    await backend.close();
  }
});
