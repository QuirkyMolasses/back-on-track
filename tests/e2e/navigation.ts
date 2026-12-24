import type { Page } from '@playwright/test';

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
