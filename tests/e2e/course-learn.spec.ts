import { expect, test } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import {
  AGENT_PROMPT,
  agentRequestSchema,
  type AgentRequest,
} from '../../packages/domain/src/agent';
import {
  createCourse,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

function fixturePdf(text: string) {
  const stream = `BT /F1 14 Tf 50 200 Td (${text}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test('keeps course documents encrypted and includes selected sources in summaries and follow-ups', async ({
  context,
  page,
}) => {
  // Long by nature; the default limit is too tight on a busy computer.
  test.setTimeout(60_000);
  const backend = await startWorkspaceBackend({ requireEncryption: true });
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    const first = createCourse('Physics seminar', todayInBerlin());
    const second = createCourse('Mathematics seminar', todayInBerlin());
    workspace.courses = [first, second];
    const project = {
      id: crypto.randomUUID(),
      name: 'Research project',
      dates: { startDate: todayInBerlin(), deadline: null },
      deliverables: [],
    };
    workspace.projects = [project];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await page.route('**/api/assistant', (route) =>
      route.fulfill({ json: { available: true } }),
    );
    const requests: AgentRequest[] = [];
    const observedRecords: unknown[][] = [];
    const projectMemory = 'Use diagrams to explain optical effects.';
    const globalText = 'Approved shared formula sheet.';
    await page.route('**/api/assistant/agent', async (route) => {
      requests.push(agentRequestSchema.parse(route.request().postDataJSON()));
      observedRecords.push(
        await page.evaluate(
          () =>
            new Promise<unknown[]>((resolve, reject) => {
              const open = indexedDB.open('back-on-track-assistant');
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result;
                const tx = db.transaction(['requests', 'course-documents']);
                const records = tx.objectStore('requests').getAll();
                const docs = tx.objectStore('course-documents').getAll();
                tx.oncomplete = () => {
                  db.close();
                  resolve([records.result, docs.result]);
                };
                tx.onabort = () => reject(tx.error);
              };
            }),
        ),
      );
      await route.fulfill({
        json: {
          approach: `Approach ${requests.length}`,
          answer: `Study reply ${requests.length} [Source 1]`,
          proposals:
            requests.length === 1
              ? [
                  { action: 'create', kind: 'preference', text: projectMemory },
                  {
                    action: 'create',
                    scope: 'global',
                    kind: 'fact',
                    text: 'Injected global content',
                  },
                ]
              : [],
        },
      });
    });

    await page.goto(`/#course/${first.id}`);
    const password = 'local study encryption password';
    await expect(
      page.getByRole('heading', { name: 'Set an encryption password' }),
    ).toBeVisible();
    await page
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await page.getByLabel('Confirm encryption password').fill(password);
    await page
      .getByRole('button', { name: 'Encrypt existing content' })
      .click();
    // With an account, a course opens full screen in Learn; Info is one click.
    await expect(page.locator('.course-learn.fullscreen')).toBeVisible();
    await expect(page.getByLabel('Notes to myself')).toHaveCount(0);
    await page.getByRole('button', { name: 'Info', exact: true }).click();
    await expect(page.getByLabel('Notes to myself')).toBeVisible();
    await page.getByRole('button', { name: 'Learn', exact: true }).click();
    await expect(page.getByLabel('Notes to myself')).toHaveCount(0);
    // Narrow screens start with the Learn sidebar closed, like a chat drawer.
    const narrow = test.info().project.name === 'mobile';
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await expect(
      page.getByLabel('Encryption password', { exact: true }),
    ).toHaveCount(0);

    const firstText = 'A prism refracts light.';
    const secondText = 'Interference changes the intensity.';
    await page.locator('input[type=file]').setInputFiles([
      {
        name: 'Optics.pdf',
        mimeType: 'application/pdf',
        buffer: fixturePdf(firstText),
      },
      {
        name: 'Interference.docx',
        mimeType:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from(
          zipSync({
            'word/document.xml': strToU8(
              `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${secondText}</w:t></w:r></w:p></w:body></w:document>`,
            ),
          }),
        ),
      },
    ]);
    await expect(
      page.getByRole('checkbox', { name: 'Interference.docx' }),
    ).toBeChecked();
    const sharedUpload = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Add global documents' }).click();
    await (
      await sharedUpload
    ).setFiles({
      name: 'Formulas.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(globalText),
    });
    const sharedDocument = page.getByRole('checkbox', { name: 'Formulas.txt' });
    await expect(sharedDocument).toBeVisible();
    await expect(sharedDocument).not.toBeChecked();
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: 'Summarize selected' }).click();
    await expect(page.getByText('Study reply 1 [Source 1]')).toBeVisible();
    expect(requests[0]!.system).toBe(AGENT_PROMPT);
    expect(requests[0]!.context.project.documents).toContain(firstText);
    expect(requests[0]!.context.project.documents).toContain(secondText);
    expect(requests[0]!.context.global).toEqual({ documents: '', memory: [] });
    await expect(page.getByText('Injected global content')).toHaveCount(0);
    await page.getByRole('button', { name: 'Save to project' }).click();
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await page.getByText('Project memory', { exact: true }).click();
    const projectEntry = page.getByRole('checkbox', { name: projectMemory });
    await expect(projectEntry).toBeChecked();
    await page.getByRole('button', { name: 'Promote to global' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Cancel' })
      .click();

    await page.getByRole('checkbox', { name: 'Interference.docx' }).uncheck();
    await sharedDocument.check();
    const question = 'Can you explain refraction in simpler terms?';
    await page.getByRole('button', { name: 'Close sidebar' }).click();
    await page.getByRole('textbox', { name: 'Your question' }).fill(question);
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Study reply 2 [Source 1]')).toBeVisible();
    await expect(
      page.getByRole('complementary', { name: 'Course documents' }),
    ).toBeHidden();
    await page.getByRole('button', { name: 'Open sidebar' }).click();
    await expect(
      page.getByRole('button', { name: 'Add documents', exact: true }),
    ).toBeVisible();
    expect(requests[1]!.task).toBe(question);
    expect(requests[1]!.context.project.documents).toContain(firstText);
    expect(requests[1]!.context.project.documents).not.toContain(secondText);
    expect(requests[1]!.context.project.memory).toEqual([
      {
        id: expect.any(String),
        revision: 1,
        kind: 'preference',
        text: projectMemory,
      },
    ]);
    expect(requests[1]!.context.global.documents).toContain(globalText);
    expect(requests[1]!.context.global.memory).toEqual([]);
    // The chat knows what was said in it before.
    expect(requests[1]!.context.history).toMatchObject([
      { answer: 'Study reply 1 [Source 1]' },
    ]);
    for (const [index, records] of observedRecords.entries()) {
      expect(records[0]).toHaveLength(index + 1);
      expect(records[1]).toHaveLength(3);
      const local = JSON.stringify(records);
      for (const text of [
        firstText,
        secondText,
        question,
        globalText,
        'Optics.pdf',
        'Interference.docx',
      ])
        expect(local).not.toContain(text);
    }

    if (narrow)
      await page.getByRole('button', { name: 'Close sidebar' }).click();
    await page.getByRole('button', { name: 'Info', exact: true }).click();
    await expect(page.getByText('Study reply 2 [Source 1]')).toBeHidden();
    await page.getByRole('button', { name: 'Learn', exact: true }).click();
    await expect(page.getByText('Study reply 2 [Source 1]')).toBeVisible();
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    const longText = `Beginning of notes.\n${'The velocity changes with time.\n'.repeat(3000)}End of notes.`;
    const projectUpload = page.waitForEvent('filechooser');
    await page
      .getByRole('button', { name: 'Add documents', exact: true })
      .click();
    await (
      await projectUpload
    ).setFiles({
      name: 'Dynamics.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(longText),
    });
    await expect(
      page.getByRole('checkbox', { name: 'Dynamics.txt' }),
    ).toBeChecked();
    await page.getByRole('button', { name: 'Summarize selected' }).click();
    await expect(
      page.getByText(/Study reply 4 \[Source 1\]/).first(),
    ).toBeVisible();
    const parts = requests
      .slice(2, 4)
      .map(({ context }) => context.project.documents)
      .join('\n');
    expect(parts).toContain('Beginning of notes.');
    expect(parts).toContain('End of notes.');
    expect(requests).toHaveLength(4);
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await page.getByRole('button', { name: 'Promote to global' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Confirm' })
      .click();
    await page.getByText('Global memory', { exact: true }).click();
    await expect(
      page.getByRole('checkbox', { name: projectMemory }).last(),
    ).toBeChecked();

    // The key kept on this device reopens the account without the password.
    // The reload keeps the Learn view that was open.
    await page.reload();
    await expect(page.locator('.course-learn.fullscreen')).toBeVisible();
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await expect(
      page.getByLabel('Encryption password', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('checkbox', { name: 'Optics.pdf' }),
    ).toBeChecked();
    // A new chat is shown; the earlier one is listed and can be reopened.
    await expect(page.getByText('Study reply 2 [Source 1]')).toHaveCount(0);
    const chats = page.getByRole('navigation', { name: 'Earlier chats' });
    await expect(chats.getByRole('listitem')).toHaveCount(1);
    await chats.locator('.assistant-history-open').click();
    await expect(page.getByText('Study reply 2 [Source 1]')).toBeVisible();
    await expect(page.getByText(question, { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('chats.png') });
    await page.getByRole('button', { name: 'Info', exact: true }).click();
    await expect(page.getByLabel('Notes to myself')).toBeVisible();

    await page.evaluate((id) => {
      location.hash = `#course/${id}`;
    }, second.id);
    // Another course opens in full-screen Learn, titled with its name.
    await expect(page.locator('.course-learn-subtitle')).toHaveText(
      second.name,
    );
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await expect(
      page.getByLabel('Encryption password', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('checkbox', { name: 'Optics.pdf' }),
    ).toHaveCount(0);
    // Another course does not list them.
    await expect(
      page
        .getByRole('navigation', { name: 'Earlier chats' })
        .getByRole('listitem'),
    ).toHaveCount(0);
    await expect(sharedDocument).not.toBeChecked();
    await page.getByText('Global memory', { exact: true }).click();
    // What is global is used everywhere until it is unticked.
    const shared = page.getByRole('checkbox', { name: projectMemory });
    await expect(shared).toBeChecked();
    await shared.uncheck();
    if (narrow)
      await page.getByRole('button', { name: 'Close sidebar' }).click();
    await page
      .getByRole('textbox', { name: 'Your question' })
      .fill('What applies here?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Study reply 5 [Source 1]')).toBeVisible();
    // Nothing of the first course: only its own place and the global one.
    expect(requests[4]!.context).toEqual({
      contents: [],
      knowledge: { notes: [], total: 0 },
      mail: { messages: [] },
      project: { documents: '', memory: [] },
      global: { documents: '', memory: [] },
      memoryPlaces: {
        current: `course:${second.id}`,
        default: `course:${second.id}`,
        places: [
          { id: 'global', name: 'Global memory' },
          { id: `course:${second.id}`, name: second.name },
        ],
      },
      questions: [],
      today: expect.any(String),
      searchProblem: expect.stringContaining('cannot search on this device'),
    });

    // Full-screen Learn covers the menu; its Back button leaves the course.
    await page
      .locator('.course-learn.fullscreen')
      .getByRole('button', { name: 'Back to overview' })
      .click();
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page
      .getByRole('button', { name: 'Project assistant', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Project chat' }),
    ).toBeVisible();
    await expect(
      page.getByLabel('Encryption password', { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('checkbox', { name: 'Optics.pdf' }),
    ).toHaveCount(0);
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    const projectFilePicker = page.waitForEvent('filechooser');
    await page
      .getByRole('button', { name: 'Add documents', exact: true })
      .click();
    await (
      await projectFilePicker
    ).setFiles({
      name: 'Research.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('The prototype measures soil moisture.'),
    });
    await expect(
      page.getByRole('checkbox', { name: 'Research.txt' }),
    ).toBeChecked();
    if (narrow)
      await page.getByRole('button', { name: 'Close sidebar' }).click();
    await page
      .locator('.course-learn.fullscreen')
      .getByRole('button', { name: 'Projects', exact: true })
      .click();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Assistant settings' });
    await settings
      .getByRole('combobox', { name: /^Active project/ })
      .selectOption(`project:${project.id}`);
    await settings.getByRole('button', { name: 'Close' }).click();
    await page
      .getByLabel('Your question')
      .fill('What does the prototype measure?');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page.getByText('Study reply 6 [Source 1]')).toBeVisible();
    // Asked in the assistant, listed in the project's own chat.
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await page
      .getByRole('button', { name: 'Project assistant', exact: true })
      .click();
    if (narrow)
      await page.getByRole('button', { name: 'Open sidebar' }).click();
    await expect(
      page.getByRole('button', { name: /^What does the prototype measure/ }),
    ).toBeVisible();
    expect(requests[5]!.context.project.documents).toContain('soil moisture');
    expect(requests[5]!.context.project.documents).not.toContain(firstText);
    expect(requests[5]!.context.global).toMatchObject({
      documents: '',
      memory: [{ text: projectMemory }],
    });
  } finally {
    await backend.close();
  }
});
