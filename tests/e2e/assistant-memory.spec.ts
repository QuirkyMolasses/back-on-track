import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import type { AgentContext } from '../../packages/domain/src/agent';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant keeps its memory by itself and the user can take back, change and tidy it', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  // Many steps: on a busy computer they took more than 30 seconds.
  test.setTimeout(60_000);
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
      const id = (words: RegExp) =>
        sent.contents!.find(({ title }) => words.test(title))?.id;
      const notes = [
        [
          { title: 'Studies physics', text: 'In Karlsruhe.' },
          { title: 'The motor is 12 V', text: 'Measured in May.' },
          { title: 'Likes jokes', text: 'A guess.' },
        ],
        [
          {
            ...{ id: id(/motor/), place: `project:${project.id}` },
            links: [
              { to: 'Studies physics', relation: 'related', why: 'a course' },
              { to: sent.memory!.here, relation: 'source', why: 'told here' },
            ],
          },
          { id: 'note:core-global', text: 'Studies **physics**.' },
        ],
      ][contexts.length - 1];
      return route.fulfill({
        json: { answer: `Reply ${contexts.length}`, ...(notes && { notes }) },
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

    // Saved without asking; what is wrong is taken back.
    await ask('Remember this');
    await page.getByText('Memory: 3 changed').click();
    await page.getByRole('button', { name: 'Undo: Likes jokes' }).click();
    await expect(page.getByText('Memory: 2 changed')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('saved.png') });

    await ask('Where does the motor belong?');
    // What it does not get at once is listed to be opened.
    const listed = JSON.stringify(contexts[1]!.contents);
    expect(listed).toContain('The motor is 12 V');
    expect(listed).toContain('Studies physics');
    expect(JSON.stringify(contexts[1])).not.toContain('Likes jokes');
    await expect(page.getByText('Memory: 2 changed')).toBeVisible();

    // The project's chat knows its own note and the global ones.
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    const open = async (scope: string) => {
      await page.getByRole('button', { name: 'Assistant settings' }).click();
      await settings
        .getByRole('combobox', { name: /^Active project/ })
        .selectOption(scope);
      await settings.getByRole('button', { name: 'Close' }).click();
    };
    await open(`project:${project.id}`);
    await ask('Which motor do I use?');
    expect(contexts[2]!.memory).toMatchObject({
      notes: [{ title: 'The motor is 12 V' }],
      pinned: [{ text: expect.stringContaining('Studies **physics**.') }],
    });
    expect(JSON.stringify(contexts[2]!.contents)).toContain('Studies physics');
    expect(contexts[2]!.memory!.notes[0]!.text).toContain(
      '→ related Studies physics',
    );

    // The user changes a note and can go back to what it said.
    await open('personal');
    await page.getByRole('button', { name: 'Memory', exact: true }).click();
    const memory = page.getByRole('dialog', { name: 'Memory' });
    await memory.getByRole('button', { name: /^The motor is 12 V/ }).click();
    await expect(memory.getByText('Robot arm')).toBeVisible();
    await memory.getByRole('button', { name: 'Edit' }).click();
    await memory.getByLabel('Text (Markdown)').fill('Replaced by 24 V.');
    await memory.getByRole('button', { name: 'Save' }).click();
    await expect(memory.getByText('Replaced by 24 V.')).toBeVisible();
    await memory.getByText('Earlier versions').click();
    await expect(memory.getByText('Measured in May.')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('note.png') });
    // The chat it comes from is linked like a note, and opens with a click.
    await memory.getByRole('button', { name: /source: told here/ }).click();
    await expect(memory).toHaveCount(0);
    await expect(page.getByText('Reply 1', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Memory', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('memory.png') });
    await memory
      .getByRole('button', { name: 'Let the assistant tidy up' })
      .click();
    await expect(page.getByText('Reply 4', { exact: true })).toBeVisible();
    expect(JSON.stringify(contexts[3]!.memory)).toContain('24 V');
  } finally {
    await backend.close();
  }
});
