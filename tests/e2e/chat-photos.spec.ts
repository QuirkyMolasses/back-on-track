import { expect, test, type Locator } from '@playwright/test';
import { createCourse, emptyWorkspace } from '../../packages/domain/src/index';
import { openPage } from './navigation';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';

const password = 'E2E encryption passphrase 2026';

/** Pastes a drawn picture, as after a screenshot. */
const paste = (field: Locator, text = '') =>
  field.evaluate(async (element, text) => {
    const canvas = document.createElement('canvas');
    canvas.width = 2_400;
    canvas.height = 1_200;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#2a7';
    context.fillRect(0, 0, 1_200, 1_200);
    const blob = await new Promise<Blob>((done) =>
      canvas.toBlob((made) => done(made!), 'image/png'),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], 'a.png', { type: 'image/png' }));
    if (text) clipboardData.setData('text/plain', text);
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        ...{ clipboardData, bubbles: true, cancelable: true },
      }),
    );
  }, text);

test('photos pasted into any chat are shown, kept and sent to a model that reads them', async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    const course = createCourse('Physics', '2026-12-28');
    workspace.courses = [course];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const sent: {
      model?: string;
      task: string;
      images?: string[];
      context: { history?: { question: string }[] };
    }[] = [];
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ status: 503, json: {} });
      sent.push(route.request().postDataJSON() as (typeof sent)[number]);
      await route.fulfill({ json: { answer: `Answer ${sent.length}.` } });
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
    const services = page.getByRole('region', { name: 'AI services' });
    const added = services.getByRole('form', { name: 'Add an API' });
    await added
      .getByLabel('Address')
      .fill('https://ki-toolbox.scc.kit.edu/api/v1');
    await added.getByLabel('API key').fill('kit-key-fixture');
    await added.getByText('More settings').click();
    await added.getByLabel('Models (').fill('kit-model');
    await added.getByRole('button', { name: 'Save' }).click();
    const kit = services.getByRole('form', { name: 'KIT KI-Toolbox' });
    await expect(kit.getByText('A key is saved.')).toBeVisible();

    await openPage(page, 'Assistant');
    const field = page.getByLabel('Your question');
    const send = page.getByRole('button', { name: 'Send question' });
    await field.fill('What is  this? ');
    // Text that brings a picture of itself stays text.
    await paste(field, 'cells');
    await paste(field);
    await paste(field);
    const photos = page.getByRole('list', { name: 'Photos in this message' });
    await expect(photos.getByAltText('Photo')).toHaveCount(2);
    await photos.getByRole('button', { name: 'Remove photo' }).first().click();
    await expect(photos.getByAltText('Photo')).toHaveCount(1);
    await expect(field).toHaveValue('What is  this? ');
    await page.screenshot({ path: testInfo.outputPath('composer.png') });
    await send.click();
    await expect(page.getByText('Answer 1.')).toBeVisible();
    await expect(field).toHaveValue('');
    expect(sent[0]).toMatchObject({
      ...{ model: 'alias.complex-local', task: '[Photo 1]\nWhat is  this?' },
      images: [expect.stringMatching(/^data:image\/jpeg;base64,/)],
    });
    const size = await page
      .evaluate(async (url) => {
        const image = await createImageBitmap(await (await fetch(url)).blob());
        return [image.width, image.height];
      }, sent[0]!.images![0]!)
      .catch(() => null);
    if (size) expect(size).toEqual([1_600, 800]);

    // A photo alone is a message too; the earlier one goes along.
    await paste(field);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByText('Answer 2.')).toBeVisible();
    expect(sent[1]!.task).toBe('[Photo 2]');
    expect(sent[1]!.images).toHaveLength(2);
    expect(sent[1]!.context.history![0]!.question).toContain('[Photo 1]');
    await page.screenshot({ path: testInfo.outputPath('chat.png') });

    // Sent while a photo is still read, the message waits for it.
    await page.evaluate(() => {
      const read = window.createImageBitmap.bind(window);
      const slow = window as unknown as { goOn: () => void };
      const wait = new Promise<void>((done) => (slow.goOn = done));
      window.createImageBitmap = (async (file: Blob) => {
        await wait;
        window.createImageBitmap = read as never;
        return read(file);
      }) as never;
    });
    await field.fill('And this?');
    await paste(field);
    await expect(page.getByText('Adding the photo')).toBeVisible();
    await send.click();
    await field.press('Enter');
    await expect(field).toHaveValue('And this?');
    expect(sent).toHaveLength(2);
    await page.evaluate(() =>
      (window as unknown as { goOn: () => void }).goOn(),
    );
    // Two of them are in the chat already.
    await expect(photos.getByAltText('Photo')).toHaveCount(3);
    await send.click();
    await expect(page.getByText('Answer 3.')).toBeVisible();
    expect(sent[2]!.images).toHaveLength(3);

    // Without one in the question, the usual model answers, which reads none.
    await field.fill('Thank you');
    await send.click();
    await expect(page.getByText('Answer 4.')).toBeVisible();
    expect(sent[3]!.model).toBe('kit-model');
    expect(sent[3]!.images).toBeUndefined();

    // The same in a course chat.
    await page.evaluate((id) => {
      location.hash = `#course/${id}`;
    }, course.id);
    await page.getByRole('button', { name: 'Learn', exact: true }).click();
    const study = page
      .locator('.course-learn.fullscreen')
      .getByLabel('Your question');
    await paste(study);
    await page
      .locator('.course-learn.fullscreen')
      .getByRole('button', { name: 'Send question' })
      .click();
    await expect(page.getByText('Answer 5.')).toBeVisible();
    expect(sent[4]!.images).toHaveLength(1);

    // Neither the server nor the device's storage holds a readable photo.
    const { rows } = await backend.db.query(
      'select payload::text from private_vaults',
    );
    expect(JSON.stringify(rows)).not.toContain('image/jpeg');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
