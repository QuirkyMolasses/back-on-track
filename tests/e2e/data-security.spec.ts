import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';

test('explains data security in the settings and deletes the account everywhere', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.goto('/');
    await openPage(page, 'Settings');
    const panel = page.getByRole('region', { name: 'Data security' });
    await panel.getByText('Assistant and external agent').click();
    await expect(
      panel.getByText(/go straight from your device to the AI service/),
    ).toBeVisible();
    const companies = page.getByRole('region', {
      name: 'Companies and what they can see',
    });
    await expect(
      companies.getByRole('row').filter({ hasText: 'Cloudflare' }).first(),
    ).toContainText('Questions to the AI and its answers');
    // Readable on a phone without scrolling sideways.
    expect(
      await companies.evaluate((e) => e.scrollWidth - e.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: test.info().outputPath('data-security.png'),
      fullPage: true,
    });
    const onDevice = () =>
      page.evaluate(
        (account) =>
          Object.keys(localStorage).filter((key) => key.includes(account)),
        fixtureAccount,
      );
    expect(await onDevice()).not.toEqual([]);

    await panel.getByText('Delete account and all data').click();
    const button = panel.getByRole('button', {
      name: 'Delete account permanently',
    });
    const confirm = panel.getByLabel(/^Type .+ to confirm$/);
    await confirm.fill('someone@example.com');
    await expect(button).toBeDisabled();
    const email = (await panel.getByText(/^Type .+ to confirm$/).innerText())
      .split(' ')
      .at(1)!;
    await confirm.fill(email);
    await button.click();
    await expect
      .poll(async () => {
        const { rows } = await backend.db.query(
          'select 1 from workspaces where user_id=$1',
          [fixtureAccount],
        );
        return rows.length;
      })
      .toBe(0);
    await expect.poll(() => onDevice().catch(() => null)).toEqual([]);
  } finally {
    await backend.close();
  }
});
