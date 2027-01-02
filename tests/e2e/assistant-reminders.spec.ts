import { expect, test } from '@playwright/test';
import {
  addDays,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant sets reminders on the overview without a project', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const told: unknown[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      told.push(route.request().postDataJSON().context.reminders);
      await route.fulfill({
        json: {
          answer: 'I will remind you.',
          ...(told.length === 1 && {
            reminders: [
              { text: 'Call the bank before 4 pm' },
              { text: 'Water the plants', on: today, everyDays: 7 },
              { text: 'Renew the ticket', on: addDays(today, 3) },
            ],
          }),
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
    ).toBeVisible({ timeout: 20000 });

    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByLabel('Your question').fill('Remind me of the bank');
    await page.getByRole('button', { name: 'Send question' }).click();
    // The chat shows all it has set, also for later days.
    const set = page.getByRole('region', { name: 'Reminders' });
    await expect(set.getByRole('listitem')).toHaveCount(3);
    await page.screenshot({ path: test.info().outputPath('chat.png') });

    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await expect(agenda.getByRole('listitem')).toHaveCount(2);
    await expect(agenda.getByText('Renew the ticket')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('overview.png') });
    await page.setViewportSize({ width: 360, height: 780 });
    await page.screenshot({ path: test.info().outputPath('phone.png') });
    await page.setViewportSize({ width: 1280, height: 720 });
    await agenda
      .getByRole('button', { name: 'Done: Call the bank before 4 pm' })
      .click();
    await agenda
      .getByRole('button', { name: 'Done: Water the plants' })
      .click();
    await expect(agenda).toHaveCount(0);

    // What is done stays done; the assistant knows what still waits.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(set.getByRole('listitem')).toHaveCount(2);
    await page.getByLabel('Your question').fill('What is left?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => told.length).toBe(2);
    expect(told[0]).toEqual([]);
    expect(told[1]).toMatchObject([
      { text: 'Renew the ticket', on: addDays(today, 3) },
      { text: 'Water the plants', on: addDays(today, 7), everyDays: 7 },
    ]);
    await set
      .getByRole('button', {
        name: 'Do not remind me of this again: Renew the ticket',
      })
      .click();
    await expect(set.getByRole('listitem')).toHaveCount(1);
  } finally {
    await backend.close();
  }
});
