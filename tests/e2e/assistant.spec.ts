import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { AGENT_PROMPT } from '../../packages/domain/src/agent';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  },
});

test('prefixes typed questions and transcripts and encrypts each request before sending', async ({
  context,
  page,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    const sent: {
      kind: string;
      content: string;
      records: unknown[];
      preferences: unknown[];
    }[] = [];
    const agentBodies: Record<string, unknown>[] = [];
    // Encrypted preferences; the other entry is the random ID of the last
    // request (no content), kept for the settings view.
    const encrypted = (entries: unknown[]) =>
      entries.filter((entry) => typeof entry === 'object');
    let wav = '';
    await page.route(
      '**/api/assistant{,/agent,/transcription,/speech}',
      async (route) => {
        if (route.request().method() === 'GET') {
          await route.fulfill({ json: { available: true } });
          return;
        }
        const request = route.request().postDataJSON();
        expect(request).not.toHaveProperty('model');
        const transcribing = route.request().url().endsWith('/transcription');
        const speech = route.request().url().endsWith('/speech');
        const content = transcribing
          ? (request.file.data as string)
          : speech
            ? (request.input as string)
            : [request.instructions, request.task].filter(Boolean).join('\n\n');
        const stored = await page.evaluate(
          () =>
            new Promise<{ records: unknown[]; preferences: unknown[] }>(
              (resolve, reject) => {
                const open = indexedDB.open('back-on-track-assistant');
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                  const db = open.result;
                  const transaction = db.transaction([
                    'requests',
                    'preferences',
                  ]);
                  const records = transaction.objectStore('requests').getAll();
                  const preferences = transaction
                    .objectStore('preferences')
                    .getAll();
                  transaction.onerror = () => reject(transaction.error);
                  transaction.oncomplete = () => {
                    db.close();
                    resolve({
                      records: records.result,
                      preferences: preferences.result,
                    });
                  };
                };
              },
            ),
        );
        sent.push({ kind: request.kind, content, ...stored });
        if (request.kind === 'agent') agentBodies.push(request);
        if (transcribing) {
          wav = content;
          await route.fulfill({ json: { text: 'My spoken question' } });
          return;
        }
        if (speech) {
          await route.fulfill({
            contentType: 'audio/wav',
            body: Buffer.from(wav, 'base64'),
          });
          return;
        }
        if (content.endsWith('My spoken question')) {
          await route.fulfill({
            status: 502,
            json: { error: 'Answer provider unavailable' },
          });
          return;
        }
        const spoken = content.endsWith('My edited transcript');
        if (spoken || content.endsWith('Question with settings')) {
          // Streaming is switched off in settings for the latter.
          if (!spoken) expect(request).not.toHaveProperty('stream');
          await route.fulfill({
            json: {
              answer: spoken ? 'Reply to recording' : 'Reply to question',
            },
          });
          return;
        }
        // Typed questions ask for a streamed reply, relayed in parts.
        expect(request.stream).toBe(true);
        await route.fulfill({
          contentType: 'text/event-stream',
          body: ['{"answer": "Reply ', 'to ques', 'tion"}']
            .map((content) => ({ choices: [{ delta: { content } }] }))
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(''),
        });
      },
    );

    await page.goto('/');
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page).toHaveURL(/#assistant$/);
    await expect(page.getByText('Your pace matters.')).toHaveCount(0);
    await expect(page.getByText('YOUR STUDIES')).toHaveCount(0);
    const password = 'local test password';
    await page
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await page.getByLabel('Repeat password').fill(password);
    await page.getByRole('button', { name: 'Set up local encryption' }).click();
    const preprompt = 'Explain like a tutor.';
    // Everything about the agent is set in the Assistant settings dialog.
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    await expect(settings.getByText(AGENT_PROMPT.slice(0, 40))).toBeAttached();
    await settings.getByLabel('Preprompt', { exact: true }).fill(preprompt);
    await settings.getByRole('button', { name: 'Close' }).click();
    await page.getByLabel('Your question').fill('My private text question');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Reply to question')).toBeVisible();
    expect(sent[0]!.content).toBe(`${preprompt}\n\nMy private text question`);
    expect(encrypted(sent[0]!.preferences)).toHaveLength(1);
    expect(JSON.stringify(sent[0]!.preferences)).not.toContain(preprompt);

    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Recording · as long' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Stop recording' }),
    ).toBeEnabled();
    // Let the fake microphone supply audio frames before stopping the recorder.
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await expect(
      page.getByRole('button', { name: 'Send recording' }),
    ).toBeEnabled();
    expect(sent).toHaveLength(1);
    await page.getByRole('button', { name: 'Send recording' }).click();
    await expect(page.getByText('Answer provider unavailable')).toBeVisible();
    const transcript = page.getByRole('textbox', {
      name: 'Transcript',
      exact: true,
    });
    await expect(transcript).toHaveValue('My spoken question');
    expect(sent[1]!.kind).toBe('transcription');
    expect(sent[2]!.kind).toBe('agent');
    expect(sent[2]!.content).toBe(`${preprompt}\n\nMy spoken question`);
    await transcript.fill('My edited transcript');
    await page.getByRole('button', { name: 'Send transcript' }).click();
    await expect(page.getByText('Reply to recording')).toBeVisible();
    expect(sent[3]!.content).toBe(`${preprompt}\n\nMy edited transcript`);
    expect(
      Buffer.from(sent[1]!.content, 'base64').subarray(0, 4).toString(),
    ).toBe('RIFF');
    await page.getByRole('button', { name: 'Read aloud' }).last().click();
    const player = page.locator('audio');
    await expect(player).toBeVisible();
    await expect
      .poll(() => player.evaluate((node: HTMLAudioElement) => node.readyState))
      .toBeGreaterThan(0);
    expect(sent[4]).toMatchObject({
      kind: 'speech',
      content: 'Reply to recording',
    });

    for (const [index, entry] of sent.entries()) {
      expect(entry.records).toHaveLength(index + 1);
      expect(entry.records[0]).toMatchObject({
        version: 1,
        iv: expect.any(String),
        data: expect.any(String),
      });
      expect(JSON.stringify(entry.records)).not.toContain(entry.content);
    }
    await page.getByRole('button', { name: 'Lock', exact: true }).click();
    await expect(page.getByText('Reply to recording')).toHaveCount(0);
    await page.reload();
    await page
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await page.getByRole('button', { name: 'Unlock assistant' }).click();
    await expect(page.getByLabel('Your question')).toBeVisible();
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await expect(
      settings.getByRole('button', { name: 'Remove preprompt' }),
    ).toBeVisible();
    // What is saved stands in the field and is changed right there.
    const field = settings.getByLabel('Preprompt', { exact: true });
    await expect(field).toHaveValue(preprompt);
    const save = settings.getByRole('button', { name: 'Save preprompt' });
    await expect(save).toBeDisabled();
    await field.press('End');
    await field.pressSequentially(' Be brief.');
    await page.screenshot({ path: testInfo.outputPath('preprompt.png') });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(field).toHaveValue(`${preprompt} Be brief.`);
    await settings.getByRole('button', { name: 'Close' }).click();
    await page.getByLabel('Your question').fill('Question after unlock');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Reply to question')).toBeVisible();
    expect(sent[5]!.content).toBe(
      `${preprompt} Be brief.\n\nQuestion after unlock`,
    );
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await settings.getByRole('button', { name: 'Remove preprompt' }).click();
    await expect(field).toHaveValue('');
    await settings.getByRole('button', { name: 'Close' }).click();
    await page
      .getByLabel('Your question')
      .fill('Question after removing preprompt');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByLabel('Your question')).toHaveValue('');
    // The composer empties as soon as a question is sent; wait for the request.
    await expect.poll(() => sent.length).toBe(7);
    expect(sent[6]!.content).toBe('Question after removing preprompt');
    expect(encrypted(sent[6]!.preferences)).toHaveLength(0);

    // Every part of an agent request can be changed in Assistant settings,
    // and the last request is shown exactly as it was sent.
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await settings
      .getByLabel('System instructions')
      .fill('Answer briefly. Return JSON with answer and proposals.');
    await settings.getByLabel('Maximum reply length (tokens)').fill('600');
    await settings
      .getByLabel('Document text per request (characters)')
      .fill('8000');
    await settings
      .getByRole('checkbox', { name: 'Show replies while they are written' })
      .uncheck();
    await settings.getByRole('button', { name: 'Save agent settings' }).click();
    await expect(
      settings.getByText('Saved. Used from the next request on.'),
    ).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).click();
    await page.getByLabel('Your question').fill('Question with settings');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByLabel('Your question')).toHaveValue('');
    await expect.poll(() => sent.length).toBe(8);
    expect(agentBodies.at(-1)).toMatchObject({
      system: 'Answer briefly. Return JSON with answer and proposals.',
      max_tokens: 600,
      store: false,
    });
    expect(agentBodies.at(-1)).not.toHaveProperty('stream');
    expect(agentBodies.at(-1)).not.toHaveProperty('model');
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await settings.getByRole('button', { name: 'Show last request' }).click();
    const shown = settings.getByLabel('Last request sent');
    await expect(shown).toContainText('Answer briefly. Return JSON');
    await expect(shown).toContainText('"max_tokens": 600');
    await expect(shown).toContainText('Question with settings');
    await settings.getByRole('button', { name: 'Restore defaults' }).click();
    await expect(
      settings.getByLabel('Maximum reply length (tokens)'),
    ).toHaveValue('6000');
    await settings.getByRole('button', { name: 'Close' }).click();
    await page.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (value, key) {
        const request = add.call(this, value, key);
        if (this.name === 'requests') this.transaction.abort();
        return request;
      };
    });
    await page.getByLabel('Your question').fill('This cannot be saved');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Encrypted local save failed.')).toBeVisible();
    expect(sent).toHaveLength(8);
  } finally {
    await backend.close();
  }
});
