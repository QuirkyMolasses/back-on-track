import { expect, type Page } from '@playwright/test';

const password = 'E2E encryption passphrase 2026';

/** Sets up the encrypted vault in the settings. */
export async function openVault(page: Page) {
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
  ).toBeVisible();
}
