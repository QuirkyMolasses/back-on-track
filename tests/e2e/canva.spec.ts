import { expect, test } from '@playwright/test';
import { canvaPage } from '../../packages/domain/src/canva';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { fixtureAccount, startWorkspaceBackend } from './workspace-backend';

const password = 'E2E encryption passphrase 2026';
const CV = 'DAmycvmycv1';
const LETTER = 'DAletterle1';
const JOB = 'https://jobs.example.org/job/1';

/** Canva behind the relay: a line holds 20 letters, and nothing moves. */
function canvaAccount() {
  const designs: Record<string, string[]> = {
    [CV]: ['Kim Example', 'Student', 'Skills: Rust'],
    [LETTER]: ['Dear Initrode team', 'Kind regards'],
  };
  const titles: Record<string, string> = { [CV]: 'My CV', [LETTER]: 'Letter' };
  const original = structuredClone(designs);
  const asked: Record<string, unknown>[] = [];
  let open: { design: string; texts: string[] } | null = null;
  let copies = 0;
  let renewals = 0;
  const page = (texts: string[]) =>
    canvaPage(
      {
        dimensions: { height: 300 },
        elements: texts.map((text, index) => ({
          ...{ locator_id: `t${index}`, type: 'text', left: 10, width: 180 },
          top: 20 + index * 30,
          height: Math.ceil(text.length / 20) * 20,
          textRegions: [{ characters: text, formatting: { fontSize: 20 } }],
        })),
      },
      1,
    );
  const access = () => ({
    access: `access-${renewals}`,
    refresh: `refresh-${renewals}`,
    // The first access is about to end, so it has to be renewed once.
    expiresAt: new Date(
      Date.now() + (renewals ? 240 : 1) * 60_000,
    ).toISOString(),
  });
  const answer = (body: {
    do: string;
    design: string;
    title?: string;
    edits: { element: string; find: string; replace: string }[];
  }) => {
    asked.push(body);
    switch (body.do) {
      case 'login':
        return access();
      case 'refresh':
        renewals++;
        return access();
      case 'title':
        return { title: titles[body.design] };
      case 'copy': {
        const design = `DAcopycopy${++copies}`;
        designs[design] = [...designs[body.design]!];
        return { design };
      }
      case 'open':
        open = { design: body.design, texts: [...designs[body.design]!] };
        return { transaction: 'draft', pages: [page(open.texts)] };
      case 'edit':
        for (const { element, find, replace } of body.edits) {
          const index = Number(element.slice(1));
          open!.texts[index] = open!.texts[index]!.replace(find, replace);
        }
        return { page: page(open!.texts) };
      case 'save':
        designs[open!.design] = open!.texts;
        return { ok: true };
      case 'pdf':
        return {
          data: Buffer.from(`%PDF-${designs[body.design]!.join('|')}`).toString(
            'base64url',
          ),
        };
      default:
        return { ok: true };
    }
  };
  return { designs, original, asked, answer };
}

test('documents for an application are made from the user’s Canva designs', async ({
  context,
  page,
}) => {
  test.setTimeout(90_000);
  const backend = await startWorkspaceBackend();
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    workspace.projects = [
      {
        ...{ id: crypto.randomUUID(), name: 'Find a job', deliverables: [] },
        dates: { startDate: '2026-01-01', deadline: null },
        routines: [
          {
            ...{ id: crypto.randomUUID(), title: 'Check job boards' },
            ...{ urls: ['https://jobs.example.org/list'], active: true },
            note: 'student software jobs',
          },
        ],
      },
    ];
    await seedWorkspace(backend, fixtureAccount, workspace);
    await connectBrowser(context, backend);
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        ...[fixtureAccount, 'Canva fixture', 'b'.repeat(32)],
        ...['canva-token-hash', '2099-01-01T00:00:00Z'],
      ],
    );
    // A stand-in for the extension: a job board and a form with two files.
    await page.addInitScript((job) => {
      const fills: unknown[] = [];
      const answers: Record<string, object> = {
        'read-links': {
          pages: [
            {
              ...{ url: 'https://jobs.example.org/list', title: 'Job board' },
              text: 'Backend intern at Initech',
              links: [{ text: 'Backend intern at Initech', url: job }],
            },
          ],
        },
        'application-look': {
          look: {
            tabId: 7,
            page: {
              ...{ url: job, title: 'Job', text: 'We use Rust.' },
              controls: [
                { id: 0, frameId: 0, kind: 'field', label: 'Name', type: '' },
              ],
            },
          },
        },
        'application-read': {
          read: {
            ...{ tabId: 7, frameId: 0, consents: [] },
            form: {
              ...{ url: job, title: 'Apply', text: 'Backend intern' },
              fields: [{ id: 0, label: 'Name', type: 'text', required: true }],
            },
            files: [
              { id: 0, label: 'CV', accept: '.pdf', required: true },
              { id: 1, label: 'Cover letter', accept: '.pdf', required: true },
            ],
          },
        },
        'application-fill': { filled: [0], attached: [0, 1] },
      };
      Object.assign(window, {
        fills,
        chrome: {
          runtime: {
            sendMessage: async (
              _id: string,
              request: { kind?: string; nonce: string },
            ) => {
              const kind = request.kind?.split('/')[1] ?? '';
              if (!answers[kind]) return null;
              if (kind === 'application-fill') fills.push(request);
              return {
                ...{ version: 1, nonce: request.nonce, ok: true },
                ...answers[kind],
              };
            },
          },
        },
      });
    }, JOB);

    // Canva's sign-in, which leads back to the app's own address.
    let signIn: URL | undefined;
    await context.route('https://www.canva.com/api/oauth/**', async (route) => {
      signIn = new URL(route.request().url());
      const back = new URL(signIn.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({
        ...{ code: 'the-code', state: signIn.searchParams.get('state')! },
      }).toString();
      await route.fulfill({
        contentType: 'text/html',
        body: `<script>location.replace(${JSON.stringify(back.href)})</script>`,
      });
    });
    const canva = canvaAccount();
    await page.route('**/api/canva', (route) =>
      route.fulfill({ json: canva.answer(route.request().postDataJSON()) }),
    );

    type Asked = {
      task: string;
      context: {
        path?: object;
        form?: { available: { name: string }[] };
        design?: {
          name: string;
          about: string;
          files: string[];
          boxes: { id: number; text: string }[];
          problems?: string[];
        };
      };
    };
    const asked: Asked[] = [];
    const edit = (box: number, find: string, replace: string) => ({
      answer: `Changed ${find}.`,
      edits: [{ box, find, replace }],
    });
    await page.route('**/api/assistant{,/agent}', async (route) => {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: { available: true } });
      const body = route.request().postDataJSON() as Asked;
      asked.push(body);
      const { path, form, design } = body.context;
      await route.fulfill({
        json: path
          ? { answer: 'There.', move: { do: 'form', id: 0 } }
          : form
            ? { answer: 'Filled in.', fields: [{ id: 0, value: 'Kim' }] }
            : design?.name === 'Letter'
              ? edit(0, 'Initrode', 'Initech')
              : design
                ? design.problems
                  ? edit(1, 'Student', 'Rust student')
                  : edit(1, 'Student', 'Student who has used Rust for years')
                : {
                    ...{ answer: 'One job.', nothingNew: true },
                    applications: [
                      {
                        ...{ title: 'Backend intern', url: JOB },
                        ...{ organization: 'Initech', reason: 'It fits.' },
                      },
                    ],
                  },
      });
    });

    await page.goto('/#settings');
    await page
      .getByRole('button', { name: 'Set up encrypted cloud storage' })
      .click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await dialog.getByLabel('Confirm encryption password').fill(password);
    await dialog
      .getByRole('button', { name: 'Encrypt existing content' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });

    const settings = page.getByRole('region', { name: 'Documents from Canva' });
    const popup = page.waitForEvent('popup');
    await settings.getByRole('button', { name: 'Connect Canva' }).click();
    await expect(settings.getByText('Canva is connected.')).toBeVisible();
    // The window closes by itself once it has handed the answer on.
    await expect.poll(async () => (await popup).isClosed()).toBe(true);
    expect(signIn!.searchParams.get('code_challenge_method')).toBe('S256');
    expect(canva.asked[0]).toMatchObject({ do: 'login', code: 'the-code' });

    const add = settings.getByRole('form', { name: 'Add design' });
    await add
      .getByLabel('Link to the design')
      .fill('https://example.org/my-cv');
    await add.getByRole('button', { name: 'Add design' }).click();
    await expect(settings.getByRole('alert')).toContainText('no link');
    await add
      .getByLabel('Link to the design')
      .fill(`https://www.canva.com/design/${CV}/abc/edit`);
    await add.getByLabel('When to use it').fill('Only change the subtitle.');
    await add.getByRole('button', { name: 'Add design' }).click();
    await expect(settings.getByRole('status')).toContainText('My CV');
    await add
      .getByLabel('Link to the design')
      .fill(`https://www.canva.com/design/${LETTER}/abc/edit`);
    await add.getByLabel('Used as').selectOption('letter');
    await add.getByRole('button', { name: 'Add design' }).click();
    await expect(settings.getByRole('status')).toContainText('Letter');
    await page.screenshot({
      path: test.info().outputPath('canva-settings.png'),
      fullPage: true,
    });

    // The project knows the user from an attached CV.
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'Assistant settings' }).click();
    await page
      .getByRole('combobox', { name: 'Active project' })
      .selectOption({ label: 'Find a job' });
    await page.keyboard.press('Escape');
    await page
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        ...{ name: 'cv.txt', mimeType: 'text/plain' },
        buffer: Buffer.from('My name is Kim Example.'),
      });
    await expect(page.getByText('cv.txt').first()).toBeVisible();

    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    const job = page
      .getByRole('region', { name: 'Applications' })
      .getByRole('listitem', { name: 'Backend intern' });
    await expect(job.getByText('Shall I prepare this')).toBeVisible({
      timeout: 20000,
    });
    // No design is copied before the yes.
    expect(canva.asked.some((request) => request.do === 'copy')).toBe(false);
    await job.getByRole('button', { name: 'Yes, prepare it' }).click();
    await expect(job.getByText('Shall I send this application?')).toBeVisible({
      timeout: 30000,
    });

    // The assistant was told what to do, and that its first text was too long.
    const rounds = asked.flatMap(({ context }) => context.design ?? []);
    expect(rounds.map(({ name }) => name)).toEqual([
      ...['Letter', 'My CV', 'My CV'],
    ]);
    expect(rounds[1]).toMatchObject({
      ...{ about: 'Only change the subtitle.', files: ['CV', 'Cover letter'] },
      boxes: [{ text: 'Kim Example' }, { text: 'Student' }, {}],
    });
    expect(rounds[2]!.problems![0]).toContain('too long');
    // The app wrote no documents of its own next to them.
    expect(
      asked.find(({ context }) => context.form)!.context.form!.available,
    ).toMatchObject([
      ...[{ name: 'Letter Initech' }, { name: 'My CV Initech' }],
      { name: 'cv.txt' },
    ]);

    // Every change is shown before the yes to send; the PDFs are attached.
    const cv = job.getByRole('region', { name: 'My CV Initech' });
    await expect(cv.locator('del')).toHaveText('Student');
    await expect(cv.getByText('Rust student', { exact: true })).toBeVisible();
    await expect(
      job.getByRole('region', { name: 'Letter Initech' }).locator('del'),
    ).toHaveText('Initrode');
    await page.screenshot({
      path: test.info().outputPath('canva-offer.png'),
      fullPage: true,
    });
    const [fill] = await page.evaluate(
      () =>
        (
          window as unknown as {
            fills: { files: { id: number; name: string; data: string }[] }[];
          }
        ).fills,
    );
    expect(
      fill!.files.map(({ id, name, data }) => [
        ...[id, name, Buffer.from(data, 'base64url').toString()],
      ]),
    ).toEqual([
      [0, 'My CV Initech.pdf', '%PDF-Kim Example|Rust student|Skills: Rust'],
      [1, 'Letter Initech.pdf', '%PDF-Dear Initech team|Kind regards'],
    ]);
    const download = page.waitForEvent('download');
    await cv.getByRole('button', { name: 'Download PDF' }).click();
    expect((await download).suggestedFilename()).toBe('My CV Initech.pdf');

    // The designs themselves were only ever read and copied.
    expect(canva.designs).toMatchObject(canva.original);
    expect(
      canva.asked
        .filter(({ design }) => design === CV || design === LETTER)
        .map((request) => request.do),
    ).toEqual(['title', 'title', 'copy', 'copy']);
    // The access was renewed once, and the new one was kept.
    const renewed = canva.asked.filter((request) => request.do === 'refresh');
    expect(renewed).toMatchObject([{ refresh: 'refresh-0' }]);
    expect(canva.asked.at(-1)).toMatchObject({ do: 'pdf', access: 'access-1' });

    // "Your saved data" shows that there is an access, but not the access.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const saved = page.getByRole('region', { name: 'Your saved data' });
    await saved.getByRole('button', { name: 'Show data' }).click();
    await saved.getByText(/^canva_connection/).click();
    await expect(saved.getByText('"access": "(hidden)"')).toBeVisible();
    await expect(saved.getByText('"refresh": "(hidden)"')).toBeVisible();
    await expect(saved).not.toContainText('access-1');
    await expect(saved).not.toContainText('refresh-1');

    await settings.getByRole('button', { name: 'Disconnect' }).click();
    await expect(
      settings.getByRole('button', { name: 'Connect Canva' }),
    ).toBeVisible();
    expect(canva.asked.at(-1)).toMatchObject({
      ...{ do: 'logout', refresh: 'refresh-1' },
    });
  } finally {
    await backend.close();
  }
});
