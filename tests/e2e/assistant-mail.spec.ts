import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

test('the assistant asks an office by email only after a yes, and goes on with the answer', async ({
  context,
  page,
}) => {
  // Long by nature; the default limit is too tight on a busy computer.
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    type Mail = {
      action: string;
      to?: string;
      text?: string;
      messageId?: string;
      waiting?: { messageId: string }[];
      known?: string[];
    };
    const mails: Mail[] = [];
    const answers: { ok: boolean; problem?: string }[] = [
      { ok: false, problem: 'recipient' },
      { ok: true },
    ];
    await page.route('**/api/assistant/mail', (route) => {
      const body = route.request().postDataJSON() as Mail;
      mails.push(body);
      if (body.action === 'check') return route.fulfill({ json: { ok: true } });
      if (body.action === 'send')
        return route.fulfill({ json: answers.shift() });
      const raw = 'Subject: Re: Fee\r\n\r\nThe fee is 30 euros.\r\n\r\n> old';
      return route.fulfill({
        json: {
          ok: true,
          replies: body.known!.length
            ? []
            : [
                {
                  ...{ messageId: body.waiting![0]!.messageId, id: '<r@x>' },
                  ...{ from: 'k@amt.example.de', at: new Date().toISOString() },
                  raw: Buffer.from(raw).toString('base64'),
                },
              ],
        },
      });
    });
    const contexts: { mail?: { messages: Record<string, unknown>[] } }[] = [];
    await page.route('**/api/assistant{,/agent}', (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      contexts.push(route.request().postDataJSON().context);
      return route.fulfill({
        json:
          contexts.length === 1
            ? {
                answer: 'An email is waiting for your yes.',
                emails: [
                  {
                    ...{
                      to: 'info@amt.example.de',
                      organization: 'City office',
                    },
                    ...{ subject: 'Fee', body: 'How much is it?' },
                    why: 'The fee is not on the website.',
                  },
                ],
              }
            : { answer: 'So it costs 30 euros.' },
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

    // Proposed without a mailbox: it can be read, but not sent.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const question = page.getByLabel('Your question');
    await question.fill('What does a new passport cost?');
    await page.getByRole('button', { name: 'Send question' }).click();
    const box = page.getByRole('region', { name: 'Emails to offices' });
    // On a phone the cards are folded.
    const unfold = async () => {
      await expect(box.getByText('City office', { exact: false })).toBeVisible({
        timeout: 20000,
      });
      const fold = box.locator('details.fold:not([open]) > summary');
      if (await fold.count()) await fold.click();
    };
    await unfold();
    await expect(box.getByLabel('Text')).toHaveValue('How much is it?');
    await expect(box.getByText('I cannot tell where')).toBeVisible();
    const allow = box.getByRole('button', { name: 'Allow and send' });
    await expect(allow).toBeDisabled();
    expect(mails).toHaveLength(0);

    await box.getByRole('link', { name: 'Open settings' }).click();
    const settings = page.getByRole('region', {
      name: 'Mailbox of the assistant',
    });
    await settings.getByLabel('Your name').fill('Test Person');
    await settings.getByLabel('Email address').fill('helper@gmail.com');
    await expect(settings.getByLabel('Provider')).toHaveValue('gmail');
    const secret = settings.getByLabel('App password');
    await secret.fill('abcd efgh ijkl mnop');
    await expect(secret).toHaveAttribute('type', 'password');
    await settings.getByLabel('Show password').check();
    await expect(secret).toHaveAttribute('type', 'text');
    await expect(secret).toHaveValue('abcd efgh ijkl mnop');
    await page.screenshot({
      path: test.info().outputPath('mailbox.png'),
      fullPage: true,
    });
    await settings.getByRole('button', { name: 'Test and connect' }).click();
    await expect(settings.getByText('helper@gmail.com')).toBeVisible();
    expect(mails).toMatchObject([
      { action: 'check', mailbox: { password: 'abcdefghijklmnop' } },
    ]);

    // On the overview too. Changed, refused by the server, sent once.
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await unfold();
    await expect(box.getByText(/sent from helper@gmail\.com/)).toBeVisible();
    await box.getByLabel('Text').fill('How much is a new passport?');
    // What was changed is still there after a look at another page.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await unfold();
    await expect(box.getByLabel('Text')).toHaveValue(
      'How much is a new passport?',
    );
    await page.screenshot({
      path: test.info().outputPath('draft.png'),
      fullPage: true,
    });
    await allow.click();
    await expect(box.getByRole('alert')).toContainText('It was not sent');
    await allow.click();
    await expect(box).toHaveCount(0);
    const sent = mails.filter(({ action }) => action === 'send');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      to: 'info@amt.example.de',
      text: 'How much is a new passport?',
    });

    // The answer comes back and the chat goes on with it.
    await page.goto('/#settings');
    await settings.getByRole('button', { name: 'Look for answers' }).click();
    await expect(settings.getByRole('status')).toContainText('answered');
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await unfold();
    await expect(box.getByText('The fee is 30 euros.')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('answer.png') });
    await box.getByRole('button', { name: 'Go on with this answer' }).click();
    await expect(page.getByText('So it costs 30 euros.')).toBeVisible();
    expect(contexts[1]!.mail).toMatchObject({
      ...{ name: 'Test Person', address: 'helper@gmail.com' },
      messages: [
        { status: 'sent', replies: [{ text: 'The fee is 30 euros.' }] },
      ],
    });
    expect(JSON.stringify(contexts)).not.toContain('abcd');
    expect(mails.filter(({ action }) => action === 'send')).toHaveLength(2);
  } finally {
    await backend.close();
  }
});
