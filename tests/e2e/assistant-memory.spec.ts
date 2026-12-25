import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import type { AgentContext } from '../../packages/domain/src/agent';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant remembers globally and moves memories where they belong', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    const project = {
      ...{ id: crypto.randomUUID(), name: 'Robot arm', deliverables: [] },
      dates: { startDate: '2026-01-01', deadline: null },
    };
    workspace.projects = [project];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const contexts: AgentContext[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const sent = route.request().postDataJSON().context as AgentContext;
      contexts.push(sent);
      const motor = sent.global.memory.find(({ text }) => /motor/.test(text));
      return route.fulfill({
        json: {
          answer: `Reply ${contexts.length}`,
          proposals:
            contexts.length === 1
              ? [
                  { action: 'create', kind: 'fact', text: 'Studies physics' },
                  { action: 'create', kind: 'fact', text: 'The motor is 12 V' },
                ]
              : contexts.length === 2
                ? [
                    {
                      ...{ action: 'move', id: motor!.id },
                      ...{ revision: 1, to: `project:${project.id}` },
                    },
                  ]
                : [],
        },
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
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const ask = async (question: string) => {
      const reply = `Reply ${contexts.length + 1}`;
      await page.getByLabel('Your question').fill(question);
      await page.getByRole('button', { name: 'Send question' }).click();
      await expect(page.getByText(reply, { exact: true })).toBeVisible();
    };

    // The general assistant saves to global memory without being told.
    await ask('Remember this');
    const save = page.getByRole('button', { name: 'Save to: Global memory' });
    await expect(save).toHaveCount(2);
    await save.first().click();
    await expect(save).toHaveCount(1);
    await save.click();
    await expect(save).toHaveCount(0);

    await ask('Tidy up');
    expect(contexts[1]!.global.memory.map(({ text }) => text).sort()).toEqual([
      'Studies physics',
      'The motor is 12 V',
    ]);
    expect(contexts[1]!.otherMemory).toBeUndefined();
    const moved = page.getByRole('region', {
      name: 'Memories put in their place',
    });
    await expect(moved).toContainText('Global memory → Robot arm');
    await page.screenshot({ path: test.info().outputPath('moved.png') });
    await moved.getByRole('button', { name: 'Undo' }).click();
    await expect(moved).toHaveCount(0);

    // Undone, moved again, and the project's chat then knows both.
    contexts.pop();
    await page.getByLabel('Your question').fill('Tidy up again');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(moved).toBeVisible();
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    await settings
      .getByRole('combobox', { name: /^Active project/ })
      .selectOption(`project:${project.id}`);
    await settings.getByRole('button', { name: 'Close' }).click();
    await ask('What do you know?');
    expect(contexts[2]!.otherMemory).toBeUndefined();
    expect(contexts[2]!.global.memory).toMatchObject([
      { text: 'Studies physics' },
    ]);
    expect(contexts[2]!.project.memory).toMatchObject([
      { text: 'The motor is 12 V' },
    ]);
    expect(contexts[2]!.memoryPlaces!.default).toBe(`project:${project.id}`);

    // The general assistant still knows what the project remembers.
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await settings
      .getByRole('combobox', { name: /^Active project/ })
      .selectOption('personal');
    await settings
      .getByText('Memory of projects and courses', { exact: true })
      .click();
    await expect(settings.getByText('The motor is 12 V')).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).click();
    await ask('Which motor do I use?');
    expect(contexts[3]!.otherMemory).toMatchObject([
      { place: `project:${project.id}`, text: 'The motor is 12 V' },
    ]);
  } finally {
    await backend.close();
  }
});
