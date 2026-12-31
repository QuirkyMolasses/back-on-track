import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('an encrypted account keeps answered chats in its history', async ({
  context,
  page,
}) => {
  // Long by nature; the default limit is too tight on a busy computer.
  test.setTimeout(90_000);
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
            document: {
              title: 'Eigen notes',
              markdown:
                '# Eigen notes\n\n- **Eigenvalue**: a scalar\n- Eigenvector\n\n| A | λ |\n| --- | --- |\n| I | 1 |',
            },
          },
        });
        return;
      }
      if (body.task.startsWith('Tell me a lot')) {
        const answer = Array.from({ length: 80 }, (_, n) => `Line ${n + 1}.`);
        await route.fulfill({ json: { answer: answer.join('\n\n') } });
        return;
      }
      await route.fulfill({
        json: { answer: 'Eigenvalues are scalars.' },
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
    const assistantPassword = page.getByLabel('Encryption password', {
      exact: true,
    });
    // The page loads when first opened: wait for the chat or its unlock step.
    await expect(question.or(assistantPassword)).toBeVisible();
    if (!(await question.isVisible())) {
      // The assistant may ask for its own password in this account.
      await page
        .getByLabel('Encryption password', { exact: true })
        .fill(password);
      await page
        .getByRole('button', { name: /^(Unlock assistant|Set up|Unlock)/ })
        .first()
        .click();
    }
    // There is no web switch: without an extension the agent is not offered
    // a search, and the question is simply answered.
    await expect(page.getByRole('button', { name: 'Web search' })).toHaveCount(
      0,
    );
    await question.fill('What are eigenvalues?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Eigenvalues are scalars.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText(/^Answered without web search/)).toHaveCount(0);

    // Recorded chats are listed in the panel beside the conversation.
    const chats = page.getByRole('navigation', { name: 'Earlier chats' });
    await expect(chats.getByText('What are eigenvalues?')).toBeVisible();
    await expect(chats.getByText(/^Personal ·/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('chats-open.png') });

    // The panel closes and opens again, and remembers it after a reload.
    await chats.getByRole('button', { name: 'Hide chats' }).click();
    await expect(chats).toHaveCount(0);
    // A slow server does not hold the list back: this device's copy shows
    // first, the synced list follows.
    let slow = true;
    await page.route(
      /\/api\/(private-vault\?known=|private-inbox)/,
      async (route) => {
        if (slow) await new Promise((resolve) => setTimeout(resolve, 6000));
        await route.fallback();
      },
    );
    await page.reload();
    await expect(page.getByLabel('Your question')).toBeVisible({
      timeout: 15000,
    });
    await expect(chats).toHaveCount(0);
    await page.getByRole('button', { name: 'Show chats' }).click();
    await expect(chats.getByText('What are eigenvalues?')).toBeVisible({
      timeout: 3000,
    });
    slow = false;
    await page.unroute(/\/api\/(private-vault\?known=|private-inbox)/);
    // The synced list follows once the server answers.
    await expect(chats.getByText('What are eigenvalues?')).toBeVisible();
    await page.waitForTimeout(6500);

    // A new chat empties the conversation; the saved one opens again.
    await chats.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByText('Eigenvalues are scalars.')).toHaveCount(0);
    await chats.getByText('What are eigenvalues?').click();
    await expect(page.getByText('Eigenvalues are scalars.')).toBeVisible();

    // An attached file is read for the question; a written document comes
    // back as a card to download, and stays with the saved chat.
    await chats.getByRole('button', { name: 'New chat' }).click();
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
    // Its title opens it in a window of its own.
    await card.getByRole('button', { name: /^Eigen notes/ }).click();
    const reader = page.getByRole('dialog', { name: 'Eigen notes' });
    await expect(reader.getByRole('columnheader', { name: 'λ' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('reader.png') });
    const wide = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: test.info().outputPath('reader-phone.png') });
    await reader.getByRole('button', { name: 'Close' }).click();
    await expect(reader).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('card-phone.png') });
    await page.setViewportSize(wide);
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

    // A chat marked as to read is on top, also after a reload, until unmarked.
    const rows = chats.getByRole('listitem');
    await expect(rows.first()).toContainText('Write notes on eigenvalues');
    await chats
      .getByRole('button', { name: 'Mark as to read: What are eigenvalues?' })
      .click();
    await expect(rows.first()).toContainText('What are eigenvalues?');
    await expect(rows.first()).toContainText('To read');
    await page.screenshot({ path: test.info().outputPath('to-read.png') });
    await page.reload();
    await expect(rows.first()).toContainText('What are eigenvalues?');
    await chats
      .getByRole('button', {
        name: 'Remove from to read: What are eigenvalues?',
      })
      .click();
    await expect(rows.first()).toContainText('Write notes on eigenvalues');
    await chats.getByText('Write notes on eigenvalues').click();

    // However long the chat, only its messages scroll, not the page around.
    for (const text of ['Tell me a lot', 'Tell me a lot more']) {
      await question.fill(text);
      await page.getByRole('button', { name: 'Send question' }).click();
      await expect(page.getByText('Line 80.')).toHaveCount(
        text.endsWith('more') ? 2 : 1,
      );
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight,
      ),
    ).toBeLessThanOrEqual(0);

    // From any chat it can still be found, downloaded and kept.
    await chats.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByRole('region', { name: 'Eigen notes' })).toHaveCount(
      0,
    );
    await page
      .getByRole('button', { name: 'Assistant settings', exact: true })
      .click();
    await page.getByRole('button', { name: /^Eigen notes/ }).click();
    const again = page.getByRole('region', { name: 'Eigen notes' });
    const pdf = page.waitForEvent('download');
    await again.getByRole('button', { name: 'Download as PDF' }).click();
    const file = await pdf;
    expect(file.suggestedFilename()).toBe('Eigen notes.pdf');
    expect((await readFile(await file.path())).toString('latin1')).toMatch(
      /^%PDF-/,
    );
    await page.screenshot({ path: test.info().outputPath('written.png') });
    await again
      .getByRole('button', { name: 'Add to this workspace’s documents' })
      .click();
    await expect(
      page.getByRole('checkbox', {
        name: 'Eigen notes.md',
        includeHidden: true,
      }),
    ).toBeChecked();
  } finally {
    await backend.close();
  }
});
