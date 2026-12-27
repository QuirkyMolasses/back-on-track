import type { Page } from '@playwright/test';

/** Notifications are a closed section of the settings. */
export async function openNotifications(page: Page) {
  await openPage(page, /^(Einstellungen|Settings)$/);
  await page
    .locator('summary')
    .filter({ hasText: /^(Benachrichtigungen|Notifications)$/ })
    .click();
}

/** Opens a page of the main menu; on phones some are behind "More". */
export async function openPage(page: Page, name: string | RegExp) {
  const menu = page.getByRole('navigation', { name: 'Hauptnavigation' });
  const target = menu.getByRole('button', { name, exact: true });
  const more = menu.getByRole('button', { name: /^(Mehr|More)$/ });
  await menu.waitFor();
  if ((await more.isVisible()) && !(await target.isVisible()))
    await more.click();
  await target.click();
}
