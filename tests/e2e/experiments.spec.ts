import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { openVault } from './vault';

test('shows what an answer took, and its cost once there is a price', async ({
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
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      const usage = { input: 1_000_000, cached: 400_000, output: 2_000 };
      await route.fulfill({
        json: { answer: 'Nothing is due.' },
        headers: {
          'X-Request-Measure': JSON.stringify({
            ...{ tries: 1, usage: { ...usage, thinking: null, cost: null } },
          }),
        },
      });
    });
    await openVault(page);
    const services = page.getByRole('region', { name: 'AI services' });
    const own = services.getByRole('form', { name: 'Your own API' });
    await own.getByLabel('Address').fill('https://api.acme.example/v1');
    await own.getByLabel('API key').fill('own-key-fixture');
    await own.getByRole('button', { name: 'Save' }).click();
    await own.getByLabel('Models (').fill('big-1');
    await own.getByRole('button', { name: 'Save' }).click();

    await openPage(page, 'Assistant');
    await page.getByLabel('Model:').selectOption('own:big-1');
    await page.getByLabel('Your question').fill('What is due?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Nothing is due.')).toBeVisible();

    await openPage(page, 'Experiments');
    const answers = page.getByRole('region', { name: 'Measured answers' });
    await answers.getByText('What is due?').click();
    const agent = answers.getByRole('row', { name: /^Main agent/ });
    await expect(agent).toContainText('big-1');
    await expect(agent).toContainText('1,000,000');
    await expect(agent).toContainText('400,000');
    await expect(agent).toContainText('not reported');
    await expect(answers.getByText(/^No price for big-1/)).toBeVisible();

    const prices = page.getByRole('region', { name: 'What models cost' });
    await prices.getByRole('button', { name: 'Save price' }).click();
    await expect(prices.getByRole('alert')).toBeVisible();
    await prices.getByLabel('Model', { exact: true }).selectOption('own:big-1');
    await prices.getByLabel('Input', { exact: true }).fill('1,5');
    await prices.getByLabel('From cache (').fill('0.5');
    await prices.getByLabel('Output', { exact: true }).fill('10');
    await prices.getByRole('button', { name: 'Save price' }).click();
    // 600,000 × 1.5 + 400,000 × 0.5 + 2,000 × 10, for a million each.
    await expect(agent).toContainText('€ 1.12');
    await page.screenshot({
      ...{ path: testInfo.outputPath('measured.png'), fullPage: true },
    });
    await prices.getByRole('button', { name: 'Delete: big-1' }).click();
    await expect(answers.getByText(/^No price for big-1/)).toBeVisible();
  } finally {
    await backend.close();
  }
});
