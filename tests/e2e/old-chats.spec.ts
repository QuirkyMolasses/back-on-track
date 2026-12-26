import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('a new chat finds and reads what was said in an old one', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const asked: {
      context: {
        contents: { id: string; title: string }[];
        opened?: { id: string; text: string }[];
      };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = asked.push(route.request().postDataJSON());
      const old = asked[count - 1]!.context.contents.find(({ id }) =>
        id.startsWith('chat:'),
      );
      return route.fulfill({
        json: {
          ...{ answer: `Answer ${count}.`, proposals: [] },
          ...(count === 2 && { open: ['find:landlord'] }),
          ...(count === 3 && { open: [old!.id] }),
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
    const setup = page.getByRole('dialog');
    await setup
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await setup
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await setup
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const input = page.getByLabel('Your question');
    const send = page.getByRole('button', { name: 'Send question' });
    await input.fill('Hello. My landlord is called Brandauer.');
    await send.click();
    await expect(page.getByText('Answer 1.')).toBeVisible();
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await input.fill('Who did I say rents me the flat?');
    await send.click();
    await expect(page.getByText('Answer 4.')).toBeVisible();
    // At first only the title of the old chat is handed over.
    expect(asked[1]!.context.opened).toBeUndefined();
    expect(asked[2]!.context.opened![0]!.text).toContain('Brandauer');
    const read = asked[3]!.context.opened!.at(-1)!;
    expect(read.id).toMatch(/^chat:[0-9a-f]{8}#1$/);
    expect(read.text).toContain(
      'User: Hello. My landlord is called Brandauer.',
    );
    expect(read.text).toContain('Assistant: Answer 1.');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
