import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the external agent works in steps with its own memory, shows the credit and knows nothing of the app', async ({
  context,
  page,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.courses = [fixtureCourse({ name: 'Secret course name' })];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant', (route) =>
      route.fulfill({ json: { available: true } }),
    );
    const steps: { system: string; prompt: string; model?: string }[] = [];
    const replies = [
      'I start with the outline.\n<remember>Studies chemistry</remember><document title="Battery thesis"/><section title="1 Introduction">Solid electrolytes</section><model id="alias.complex-claude"/>',
      null, // the paid model is refused: no credit
      '<append title="1 Introduction">matter.</append>',
      'The thesis **is ready**.<done/>',
      'Second answer.<done/>',
    ];
    await page.route('**/api/assistant/external', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: {
            local: 'alias.complex-local',
            models: [{ id: 'alias.complex-claude', input: 4.4, output: 22 }],
            credit: {
              limit: 5,
              spent: 1.25,
              remaining: 3.75,
              resetAt: '2027-01-01T00:00:00Z',
            },
          },
        });
      const body = route.request().postDataJSON();
      const reply = replies[steps.push(body) - 1];
      if (reply === null)
        return route.fulfill({ status: 402, json: { error: 'No credit' } });
      return route.fulfill({
        contentType: 'text/event-stream',
        body: [
          { choices: [{ delta: { reasoning_content: 'hidden' } }] },
          { choices: [{ delta: { content: reply } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(''),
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
    await page.getByRole('button', { name: 'External agent' }).click();
    const status = page.locator('.external-status');
    await expect(status).toContainText('$3.75 of $5.00 left');
    await expect(status).toContainText('local (free)');

    await page.getByLabel('Your question').fill('Write a battery thesis');
    await page.getByRole('button', { name: 'Send question' }).click();
    const log = page.getByRole('log');
    await expect(log).toContainText('The thesis is ready.');
    const document = page.getByRole('region', { name: 'Battery thesis' });
    await expect(document).toContainText('Solid electrolytes matter.');
    expect(steps).toHaveLength(4);
    expect(steps.map(({ model }) => model)).toEqual([
      undefined,
      'alias.complex-claude',
      undefined,
      undefined,
    ]);
    expect(steps[0]!.system).toContain('independent senior researcher');
    // The refused model is not offered again; what was learned is.
    expect(steps[2]!.prompt).toContain('No external model can be used now');
    expect(steps[2]!.prompt).toContain('Studies chemistry');
    expect(JSON.stringify(steps)).not.toContain('Secret course name');
    await page.screenshot({
      path: testInfo.outputPath('external-agent.png'),
      fullPage: true,
    });

    // The instructions are visible and can be changed.
    await page.getByRole('button', { name: 'External agent settings' }).click();
    const settings = page.getByRole('dialog');
    const preprompt = settings.getByLabel('Preprompt', { exact: true });
    await expect(preprompt).toHaveValue(/Take the lead/);
    await expect(settings).toContainText('Studies chemistry');
    await preprompt.fill('Only write haiku.');
    await settings.getByRole('button', { name: /^Save/ }).click();
    await expect(
      settings.getByRole('button', { name: 'Restore the original' }),
    ).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).click();

    // A new chat still has the memory, not the other chat.
    await page
      .getByRole('button', { name: 'New chat', exact: true })
      .first()
      .click();
    await page.getByLabel('Your question').fill('Another topic');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(log).toContainText('Second answer.');
    expect(steps[4]!.system).toContain('Only write haiku.');
    expect(steps[4]!.system).not.toContain('independent senior researcher');
    expect(steps[4]!.prompt).toContain('Studies chemistry');
    expect(steps[4]!.prompt).not.toContain('Solid electrolytes');

    // Back to the assistant: its chats do not contain the agent's.
    await page.getByRole('button', { name: 'To the assistant' }).click();
    await expect(page.getByText('Write a battery thesis')).toHaveCount(0);
    await page.getByRole('button', { name: 'External agent' }).click();
    // Phones start with the list of chats closed.
    const list = page.getByRole('button', { name: 'Show chats' });
    if (await list.isVisible()) await list.click();
    await page.getByRole('button', { name: /^Write a battery thesis/ }).click();
    await expect(document).toContainText('Solid electrolytes matter.');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
