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
    const agentBodies: {
      task: string;
      context: { project: { documents: string } };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as {
        task: string;
        context: { project: { documents: string } };
      };
      if (body.task.startsWith('Write notes')) {
        agentBodies.push(body);
        await route.fulfill({
          json: {
            answer: 'Here are your **notes**.',
            proposals: [],
            document: {
              title: 'Eigen notes',
              markdown:
                '# Eigen notes\n\n- **Eigenvalue**: a scalar\n- Eigenvector\n\n| A | λ |\n| --- | --- |\n| I | 1 |',
            },
          },
        });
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

    // Recorded chats are listed in the panel beside the conversation.
    const chats = page.getByRole('navigation', { name: 'Earlier chats' });
    await expect(chats.getByText('What are eigenvalues?')).toBeVisible();
    await expect(chats.getByText(/^Personal ·/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('chats-open.png') });

    // The panel closes and opens again, and remembers it after a reload.
    await chats.getByRole('button', { name: 'Hide chats' }).click();
    await expect(chats).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('Your question')).toBeVisible({
      timeout: 15000,
    });
    await expect(chats).toHaveCount(0);
    await page.getByRole('button', { name: 'Show chats' }).click();

    // A new chat empties the conversation; the saved one opens again.
    await chats.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByText('Eigenvalues are scalars.')).toHaveCount(0);
    await chats.getByText('What are eigenvalues?').click();
    await expect(page.getByText('Eigenvalues are scalars.')).toBeVisible();

    // An attached file is read for the question; a written document comes
    // back as a card to download, and stays with the saved chat.
    await chats.getByRole('button', { name: 'New chat' }).click();
    await page.getByRole('button', { name: 'Web search' }).click();
    await page
      .locator('input[type=file]')
      .last()
      .setInputFiles({
        name: 'lecture.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('Attached-Lecture-Sentinel about eigenvalues'),
      });
    await expect(
      page
        .getByRole('list', { name: 'Documents the assistant reads' })
        .getByText('lecture.md'),
    ).toBeVisible();
    await question.fill('Write notes on eigenvalues');
    await page.getByRole('button', { name: 'Send question' }).click();
    const card = page.getByRole('region', { name: 'Eigen notes' });
    await expect(card).toBeVisible();
    await expect(page.locator('.assistant-reply strong')).toHaveText('notes');
    await expect(
      card.getByRole('heading', { name: 'Eigen notes' }),
    ).toBeVisible();
    await expect(card.getByRole('cell', { name: 'λ' })).toHaveCount(0);
    await expect(card.getByRole('columnheader', { name: 'λ' })).toBeVisible();
    expect(agentBodies.at(-1)!.context.project.documents).toContain(
      'Attached-Lecture-Sentinel',
    );
    await page.screenshot({ path: test.info().outputPath('document.png') });
    const download = page.waitForEvent('download');
    await card
      .getByRole('button', { name: 'Download as a Markdown file (.md)' })
      .click();
    expect((await download).suggestedFilename()).toBe('Eigen notes.md');
    await page.reload();
    await chats.getByText('Write notes on eigenvalues').click();
    await expect(
      page.getByRole('region', { name: 'Eigen notes' }),
    ).toBeVisible();
  } finally {
    await backend.close();
  }
});
