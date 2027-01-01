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

test('compares two ways of working without naming them', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    let asked = 0;
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      const body = route.request().postDataJSON() as { task: string };
      asked++;
      await route.fulfill({
        json: body.task.startsWith('Judge two answers')
          ? {
              answer:
                'PICK: TIE\nFIRST: correctness 4, completeness 4, sources -\nSECOND: correctness 4, completeness 4, sources -\nWHY: Alike.',
            }
          : { answer: `Lenses bend light. Version ${asked}.` },
      });
    });
    await openVault(page);
    const own = page
      .getByRole('region', { name: 'AI services' })
      .getByRole('form', { name: 'Your own API' });
    await own.getByLabel('Address').fill('https://api.acme.example/v1');
    await own.getByLabel('API key').fill('own-key-fixture');
    await own.getByRole('button', { name: 'Save' }).click();
    await own.getByLabel('Models (').fill('big-1');
    await own.getByRole('button', { name: 'Save' }).click();

    await openPage(page, 'Experiments');
    const tasks = page.getByRole('region', { name: 'Test tasks' });
    await tasks.getByRole('button', { name: 'New test task' }).click();
    await tasks
      .getByLabel('Question', { exact: true })
      .fill('How do lenses work?');
    await tasks.getByLabel('Points it must').fill('bend light\nmirror');
    await tasks.getByRole('button', { name: 'Save task' }).click();

    const setup = page.getByRole('region', { name: 'New experiment' });
    await setup.getByLabel('How do lenses work?').check();
    await setup.getByLabel('big-1').check();
    await setup.getByLabel('Repetitions').fill('1');
    await setup.getByLabel('Spending limit').fill('2');
    await setup.getByRole('button', { name: 'Estimate' }).click();
    await expect(setup.getByRole('alert')).toContainText('needs a price');
    await setup.getByLabel('Spending limit').fill('');
    await setup.getByRole('button', { name: 'Estimate' }).click();
    const estimate = setup.getByRole('status');
    await expect(estimate).toContainText('2 runs');
    await expect(estimate).toContainText('No price for big-1');
    expect(asked).toBe(0);
    await page.screenshot({
      ...{ path: testInfo.outputPath('setup.png'), fullPage: true },
    });
    await estimate.getByRole('button', { name: 'Start' }).click();

    const results = page.getByRole('region', { name: 'Results' });
    await expect(results.getByText('2 of 2 runs are done.')).toBeVisible();
    expect(asked).toBe(2);
    const first = results.getByRole('article', { name: 'Answer A' });
    await expect(first).toContainText('Lenses bend light.');
    await expect(first).toContainText('✓ bend light');
    await expect(first).toContainText('✗ mirror');
    await expect(results.locator('.compare')).not.toContainText(
      /current|lean|big-1/i,
    );
    await page.screenshot({
      ...{ path: testInfo.outputPath('compare.png'), fullPage: true },
    });
    await results.getByText('Let a model judge too').click();
    await results.getByRole('button', { name: 'Let it judge' }).click();
    const question = page.getByRole('dialog');
    await expect(question).toContainText('api.acme.example');
    await question.getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(() => asked).toBe(4);
    await results.getByLabel('Answer A: Correctness').selectOption('4');
    await results.getByRole('button', { name: 'A is better' }).click();
    await expect(results.getByText('You have rated')).toBeVisible();

    await results.getByText('Summary and decision').click();
    await expect(
      results.getByText('Too few runs for a conclusion'),
    ).toBeVisible();
    const lean = results.getByRole('group', { name: 'Lean' });
    await lean.getByRole('button', { name: 'Only for subagents' }).click();
    await question.getByRole('button', { name: 'Confirm' }).click();
    const used = page.getByRole('region', { name: 'In use now' });
    await expect(used).toContainText('Lean Only for subagents');
    await page.screenshot({
      ...{ path: testInfo.outputPath('decision.png'), fullPage: true },
    });
    await used.getByRole('button', { name: 'Back to Current' }).click();
    await expect(used).toContainText('Current, everywhere.');

    // Nothing of it is in the chats.
    await openPage(page, 'Assistant');
    await expect(page.getByLabel('Your question')).toBeVisible();
    await expect(page.getByText('How do lenses work?')).toHaveCount(0);
    // It is still there after a reload.
    await page.reload();
    await openPage(page, 'Experiments');
    await expect(page.getByText('You have rated')).toBeVisible();
  } finally {
    await backend.close();
  }
});
