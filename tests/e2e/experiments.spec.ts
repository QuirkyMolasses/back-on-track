import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { openVault } from './vault';

test('the experimental agent answers beside the chat', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    let asked = 0;
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      await route.fulfill({ json: { answer: `Answer number ${++asked}.` } });
    });
    await openVault(page);
    await openPage(page, 'Assistant');
    const main = page.locator('.assistant-chat');
    const side = page.getByRole('complementary', {
      name: 'Experimental agent',
    });
    const open = page.getByRole('button', { name: 'Experiment', exact: true });
    await main.getByLabel('Your question').fill('What is due?');
    await main.getByRole('button', { name: 'Send question' }).click();
    await expect(main).toContainText('Answer number 1.');
    expect(asked).toBe(1);

    await open.click();
    await expect(side).toContainText('Answer number 2.');
    await expect(side).toContainText('What is due?');
    await expect(side.locator('dt')).toHaveText(['Experiment', 'Current']);
    await page.screenshot({ path: testInfo.outputPath('experiment.png') });

    // A phone shows one of them at a time.
    if ((page.viewportSize()?.width ?? 0) > 1_000) {
      await main.getByLabel('Your question').fill('And tomorrow?');
      await main.getByRole('button', { name: 'Send question' }).click();
      await expect(main.locator('.assistant-turn')).toHaveCount(2);
      await expect(side.getByText('And tomorrow?')).toBeVisible();
      await expect(side.locator('dt')).toHaveCount(4);
      expect(asked).toBe(4);
    }
    await side.getByRole('button', { name: 'Close experiment' }).click();
    await expect(side).toHaveCount(0);

    // Nothing of it is in the chats.
    await page.reload();
    await openPage(page, 'Assistant');
    await expect(page.getByText('Answer number 2.')).toHaveCount(0);
  } finally {
    await backend.close();
  }
});
