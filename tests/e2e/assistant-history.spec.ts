import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('an encrypted account keeps answered chats in its history', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      await route.fulfill({
        json: { answer: 'Eigenvalues are scalars.', proposals: [] },
      });
    });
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

    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = page.getByLabel('Your question');
    if (!(await question.isVisible({ timeout: 5000 }).catch(() => false))) {
      // The assistant may ask for its own password in this account.
      await page
        .getByLabel('Encryption password', { exact: true })
        .fill(password);
      await page
        .getByRole('button', { name: /^(Unlock assistant|Set up|Unlock)/ })
        .first()
        .click();
    }
    // Web search is on, but this browser has no extension: the question is
    // still answered, and the reason shows next to the sources.
    await page.getByRole('button', { name: 'Web search' }).click();
    await question.fill('What are eigenvalues?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Eigenvalues are scalars.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(
      page.getByText(/^Answered without web search: it needs/),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Chat history' }).click();
    const history = page.getByRole('dialog');
    await expect(history.getByText('What are eigenvalues?')).toBeVisible();

    // After a reload the chat is still listed.
    await page.reload();
    await page.getByRole('button', { name: 'Chat history' }).click();
    await expect(
      page.getByRole('dialog').getByText('What are eigenvalues?'),
    ).toBeVisible({ timeout: 15000 });
  } finally {
    await backend.close();
  }
});
