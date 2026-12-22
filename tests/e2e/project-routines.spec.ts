import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('a project checks websites daily and leaves the news and reminders on the overview', async ({
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        id: crypto.randomUUID(),
        name: 'Find a job',
        dates: { startDate: '2026-01-01', deadline: null },
        deliverables: [],
        routines: [
          {
            id: crypto.randomUUID(),
            title: 'Check job boards',
            urls: ['https://jobs.example.org/list'],
            note: 'student software jobs',
            active: true,
          },
          {
            id: crypto.randomUUID(),
            title: 'Send one application',
            urls: [],
            note: 'One application a day keeps the search moving.',
            active: true,
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Routine fixture',
        'b'.repeat(32),
        'routine-token-hash',
        '2099-01-01T00:00:00Z',
      ],
    );
    // A stand-in for the extension's page reader; the test changes the page.
    await page.addInitScript(() => {
      Object.assign(window, {
        jobBoard: 'Jobs\nBackend intern at Initech\nAbout us',
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string; urls?: string[] },
            ) => {
              if (request.kind !== 'back-on-track/read-links') return null;
              return {
                version: 1,
                nonce: request.nonce,
                ok: true,
                pages: (request.urls ?? []).map((url) => ({
                  url,
                  title: 'Job board',
                  text: (window as unknown as { jobBoard: string }).jobBoard,
                })),
              };
            },
          },
        },
      });
    });
    const summaries: { task: string; links: { text: string }[] }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({ json: { available: true } });
        return;
      }
      const body = route.request().postDataJSON() as {
        task: string;
        context: { links?: { text: string }[] };
      };
      summaries.push({ task: body.task, links: body.context.links ?? [] });
      await route.fulfill({
        json: {
          answer:
            summaries.length === 1
              ? '- Backend intern at Initech'
              : '- **Data engineer at Acme** (new)',
          proposals: [],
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

    // Opening the app runs the day's tasks once.
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const results = page.getByRole('region', { name: 'Daily tasks' });
    const board = results.getByRole('listitem', {
      name: 'Check job boards · Find a job',
    });
    await expect(
      board.locator('.markdown').getByText('Backend intern at Initech'),
    ).toBeVisible({
      timeout: 20000,
    });
    expect(summaries[0]!.task).toContain('student software jobs');
    const reminder = results.getByRole('listitem', {
      name: 'Send one application · Find a job',
    });
    await expect(
      reminder.getByText('One application a day keeps the search moving.'),
    ).toBeVisible();
    await reminder.getByRole('button', { name: 'Done' }).click();
    await board.getByRole('button', { name: 'Read' }).click();
    await expect(results).toHaveCount(0);

    // Reloading the same day does not check again.
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(3000);
    expect(summaries).toHaveLength(1);

    // The page changes; checking again shows only what is new.
    await page.evaluate(() => {
      (window as unknown as { jobBoard: string }).jobBoard =
        'Jobs\nData engineer at Acme\nBackend intern at Initech\nAbout us';
    });
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page
      .getByRole('button', { name: 'Check now · Check job boards' })
      .click();
    await expect(
      page.getByText('Checked – the result is on the overview.'),
    ).toBeVisible();
    expect(summaries[1]!.links.map(({ text }) => text)).toEqual([
      'Data engineer at Acme',
    ]);
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(
      results.locator('.markdown').getByText('Data engineer at Acme'),
    ).toBeVisible();
    await results.getByText('Show new content').click();
    await expect(results.locator('pre')).toHaveText('Data engineer at Acme');
    await page.screenshot({
      path: test.info().outputPath('routines.png'),
      fullPage: true,
    });
  } finally {
    await backend.close();
  }
});
