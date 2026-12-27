import { expect, test, type Page } from '@playwright/test';
import {
  createCourse,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';

/** Marks these words in a chat, as the mouse or a finger would. */
const mark = (page: Page, chat: string, words: string) =>
  page
    .getByRole('log', { name: chat, exact: true })
    .getByText(words)
    .last()
    .evaluate((element, words) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const start = node.textContent!.indexOf(words);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + words.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        return;
      }
      throw new Error('Not in one piece');
    }, words);

test('text picked in a chat is asked about in a chat beside it', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    const course = createCourse('Physics seminar', todayInBerlin());
    workspace.courses = [course];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const sent: { context: { history?: unknown } }[] = [];
    let release = () => {};
    const answers = [
      'Entropy measures disorder, says **Boltzmann**.',
      'He was a physicist.',
      'In Vienna.',
      'Main goes on.',
      'Late answer.',
      'Course answer about torque.',
      'Torque turns things.',
    ];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const count = sent.push(route.request().postDataJSON());
      if (count === 5) await new Promise<void>((done) => (release = done));
      return route.fulfill({ json: { answer: answers[count - 1] ?? 'More.' } });
    });
    await page.goto('/#settings');
    await page
      .getByRole('button', { name: 'Set up encrypted cloud storage' })
      .click();
    const setup = page.getByRole('dialog');
    await setup
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await setup.getByLabel('Confirm encryption password').fill(password);
    await setup
      .getByRole('button', { name: 'Encrypt existing content' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();

    const main = page.locator('.assistant-chat');
    const side = page.getByRole('complementary', { name: 'Side chat' });
    const button = page.getByRole('button', { name: 'Ask in side chat' });
    await main.getByLabel('Your question').fill('What is entropy?');
    await main.getByRole('button', { name: 'Send question' }).click();
    await expect(main).toContainText('Entropy measures disorder');

    await mark(page, 'Assistant', 'measures disorder');
    await expect(button).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('marked.png') });
    await button.click();
    await expect(side.locator('.side-quote')).toContainText(
      'measures disorder',
    );
    await expect(button).toHaveCount(0);
    await side.getByLabel('Your question').fill('Who said that?');
    await side.getByLabel('Your question').press('Enter');
    await expect(side).toContainText('He was a physicist.');
    // The quote went along once, and so did the conversation beside it.
    await expect(side.locator('.side-quote')).toHaveCount(0);
    await expect(side.locator('blockquote')).toHaveText('measures disorder');
    const first = JSON.stringify(sent[1]);
    expect(first).toContain('> measures disorder\\n\\nWho said that?');
    expect(JSON.stringify(sent[1]!.context.history)).toContain(
      'What is entropy?',
    );
    await side.getByLabel('Your question').fill('Where?');
    await side.getByLabel('Your question').press('Enter');
    await expect(side).toContainText('In Vienna.');
    expect(JSON.stringify(sent[2]!.context.history)).toContain(
      'He was a physicist.',
    );
    await page.screenshot({ path: testInfo.outputPath('side.png') });

    // Closed: the main chat knows nothing of it and goes on.
    await side.getByRole('button', { name: 'Close side chat' }).click();
    await expect(side).toHaveCount(0);
    await expect(main).not.toContainText('In Vienna.');
    await main.getByLabel('Your question').fill('Go on');
    await main.getByRole('button', { name: 'Send question' }).click();
    await expect(main).toContainText('Main goes on.');
    expect(JSON.stringify(sent[3])).not.toContain('He was a physicist.');

    // Closed while it answers: a new side chat, whose answer is announced.
    await mark(page, 'Assistant', 'Main goes on.');
    await button.click();
    await expect(side).not.toContainText('In Vienna.');
    await side.getByLabel('Your question').fill('Take your time');
    await side.getByLabel('Your question').press('Enter');
    await expect.poll(() => sent.length).toBe(5);
    await side.getByRole('button', { name: 'Close side chat' }).click();
    release();
    const notice = page.locator('.assistant-notice');
    await expect(notice).toBeVisible();
    await notice.getByRole('button').first().click();
    await expect(main).toContainText('Late answer.');
    await expect(main).not.toContainText('What is entropy?');

    // Both are in the history, named after the question and not the quote.
    const list = page.getByRole('button', { name: 'Show chats' });
    if (await list.isVisible()) await list.click();
    await expect(
      page.getByRole('button', { name: /^Take your time/ }),
    ).toBeVisible();
    await page.getByRole('button', { name: /^Who said that\?/ }).click();
    await expect(main).toContainText('In Vienna.');

    // The same in a course, and it can become the main chat.
    await page.goto(`/#course/${course.id}`);
    await page.getByRole('button', { name: 'Learn', exact: true }).click();
    const learn = page.locator('.course-learn-chat');
    await learn.getByLabel('Your question').fill('What is torque?');
    await learn.getByRole('button', { name: 'Send question' }).click();
    await expect(learn).toContainText('Course answer about torque.');
    await mark(page, 'Course chat', 'about torque');
    await button.click();
    await side.getByLabel('Your question').fill('Simpler?');
    await side.getByLabel('Your question').press('Enter');
    await expect(side).toContainText('Torque turns things.');
    await page.screenshot({ path: testInfo.outputPath('course.png') });
    await side.getByRole('button', { name: 'Open as main chat' }).click();
    await expect(side).toHaveCount(0);
    await expect(learn).toContainText('Torque turns things.');
    await expect(learn).not.toContainText('What is torque?');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
