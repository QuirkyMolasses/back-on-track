import { expect, test } from '@playwright/test';
import {
  addDays,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant offers a project, asks a question, reminds daily and shows all saved data', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const bodies: {
      task: string;
      context: {
        today?: string;
        projects?: { name: string }[];
        questions?: { question: string; answer: string | null }[];
      };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as (typeof bodies)[number];
      bodies.push(body);
      if (body.task.startsWith('Answer to'))
        await route.fulfill({
          json: { answer: 'Then start with the CV.', proposals: [] },
        });
      else
        await route.fulfill({
          json: {
            answer: 'Here is a plan for your application.',
            proposals: [],
            project: {
              name: 'Internship application',
              startDate: today,
              deadline: addDays(today, 20),
              deliverables: [
                { title: 'Update CV', due: addDays(today, 1) },
                { title: 'Cover letter', due: addDays(today, 5) },
                { title: 'Unwanted step' },
              ],
            },
            questions: ['Which company are you applying to?'],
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
    const question = page.getByLabel('Your question');
    await question.fill('Help me apply for an internship');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect.poll(() => bodies[0]?.context.today).toBe(today);

    // The offered project can be edited before it is created.
    const offer = page.getByRole('region', { name: 'Suggested project' });
    await expect(offer).toBeVisible();
    await offer
      .getByRole('button', { name: 'Remove deliverable: Unwanted step' })
      .click();
    await offer.getByRole('button', { name: 'Create project' }).click();
    await expect(offer.getByText('Created')).toBeVisible();
    await expect(
      offer.getByRole('button', { name: 'Create project' }),
    ).toHaveCount(0);

    // The follow-up question is answered right there; the answer goes back
    // to the assistant, which now also knows the new project.
    const asked = page.getByRole('region', {
      name: 'Follow-up question from the assistant',
    });
    await asked
      .getByLabel('Answer: Which company are you applying to?')
      .fill('Acme Robotics');
    await asked.getByRole('button', { name: 'Answer' }).click();
    await expect(page.getByText('Then start with the CV.')).toBeVisible();
    const followUp = bodies.at(-1)!;
    expect(followUp.task).toContain('Acme Robotics');
    expect(followUp.context.questions).toContainEqual({
      question: 'Which company are you applying to?',
      answer: 'Acme Robotics',
    });
    expect(followUp.context.projects?.map(({ name }) => name)).toEqual([
      'Internship application',
    ]);
    await expect(asked.getByText('Acme Robotics')).toBeVisible();

    // The project and its due dates are in Projects; the check-in lists them.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(page.getByText('Internship application')).toBeVisible();
    await expect(page.getByText('Unwanted step')).toHaveCount(0);
    await expect(page.locator('.project-due').first()).toContainText('Due on');
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const agenda = page.getByRole('region', { name: 'Today’s check-in' });
    await expect(agenda.getByText('tomorrow')).toBeVisible();
    await expect(agenda.getByText('Update CV')).toBeVisible();
    await expect(agenda.getByText('Cover letter')).toBeVisible();

    // The daily push only knows the time.
    await page
      .getByRole('button', { name: 'Notifications', exact: true })
      .click();
    const reminder = page.getByRole('region', { name: 'Daily check-in' });
    await reminder.getByLabel('Remind me daily').check();
    await expect(reminder.getByText('Saved.')).toBeVisible();
    await reminder.getByLabel('Time').fill('07:30');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ minute_of_day: number; enabled: boolean }>(
              'select minute_of_day,enabled from daily_reminders where user_id=$1',
              [fixtureAccount],
            )
          ).rows[0],
      )
      .toEqual({ minute_of_day: 450, enabled: true });

    // Everything saved can be seen as it is stored.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const saved = page.getByRole('region', { name: 'Your saved data' });
    await saved.getByRole('button', { name: 'Show data' }).click();
    await saved.getByText(/^assistant_questions · 1 entries/).click();
    await expect(saved.locator('pre').first()).toContainText('Acme Robotics');
    await saved.getByText(/^_inbox_crypto/).click();
    await expect(saved.getByText('"privateKey": "(hidden)"')).toBeVisible();
    await saved.getByText(/^assistant_chats/).click();
    await expect(saved.getByText(/Encrypted record · version/)).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath('saved-data.png'),
      fullPage: true,
    });
    const vault = (
      await backend.db.query<{ payload: unknown }>(
        'select payload from private_vault_chunks where user_id=$1',
        [fixtureAccount],
      )
    ).rows;
    expect(JSON.stringify(vault)).not.toContain('Acme Robotics');
    expect(JSON.stringify(vault)).not.toContain('Internship application');
  } finally {
    await backend.close();
  }
});
