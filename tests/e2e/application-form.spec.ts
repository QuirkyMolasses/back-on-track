import { chromium, expect, test } from '@playwright/test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const page = (body: string) =>
  `<!doctype html><title>Acme careers</title><body>${body}</body>`;
const form = `<h1>Apply as data engineer</h1>
  <form action="/submitted" method="post" enctype="multipart/form-data">
    <label>Full name <input name="name" required></label>
    <label for="mail">E-mail</label><input id="mail" type="email" required>
    <label>City <input name="city" value="Karlsruhe"></label>
    <label style="position:absolute;left:-9999px">Leave empty <input name="trap"></label>
    <label>Start <select name="start"><option value="">Choose</option><option value="n">Now</option><option value="l">Later</option></select></label>
    <fieldset><legend>Remote?</legend><label><input type="radio" name="remote" value="1"> Yes</label><label><input type="radio" name="remote" value="0"> No</label></fieldset>
    <label>Motivation <textarea name="why" maxlength="40"></textarea></label>
    <label>CV <input type="file" name="cv"></label>
    <label><input type="checkbox" required name="ok"> I accept the privacy policy</label>
    <button type="button">Save draft</button><button>Send application</button>
  </form>`;

test('the extension opens an application, fills what it is given and sends it only when told', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bot-application-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  );
  manifest.host_permissions = ['https://*/*', 'http://localhost/*'];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  // A real local HTTPS server; its certificate is trusted only by this test.
  const [key, cert] = ['key.pem', 'cert.pem'].map((name) =>
    join(directory, name),
  ) as [string, string];
  execFileSync(
    'openssl',
    `req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=acme.example.org -keyout ${key} -out ${cert}`.split(
      ' ',
    ),
    { stdio: 'ignore' },
  );
  const requests: string[] = [];
  const bodies: Promise<string>[] = [];
  const pages: Record<string, string> = {
    '/job/1': page(
      '<h1>Data engineer</h1><p>Python and SQL.</p><form><input type="email" aria-label="Job alert"><button>Subscribe</button></form><div id="cookies">We use cookies <button type="button" onclick="this.parentNode.remove()">Only necessary</button></div><button type="button" onclick="setTimeout(() => window.open(\'/choose\'), 1500)">Become one of us</button>',
    ),
    '/choose': page(
      '<a href="mailto:jobs@acme.example.org">By mail</a><a target="_blank" href="/apply/1">Without an account</a>',
    ),
    '/apply/1': page(form),
    '/submitted': page('<h1>Thank you for your application!</h1>'),
    '/steps': page(
      '<form><label>Name <input required></label><label>E-mail <input type="email"></label><label>City <input></label><button type="submit">Next</button></form>',
    ),
    '/login': page(
      '<form><input type="email" aria-label="E-mail"><input type="password" aria-label="Password"><button>Sign in</button></form>',
    ),
  };
  const server = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    (request, response) => {
      requests.push(`${request.method} ${request.url}`);
      if (request.method === 'POST')
        bodies.push(
          (async () => {
            const parts: Buffer[] = [];
            for await (const part of request) parts.push(part as Buffer);
            return Buffer.concat(parts).toString('latin1');
          })(),
        );
      const body = pages[request.url ?? ''];
      response.writeHead(body ? 200 : 404, {
        'Content-Type': 'text/html; charset=utf-8',
      });
      response.end(body ?? 'missing');
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const context = await chromium.launchPersistentContext(
    join(directory, 'profile'),
    {
      channel: 'chromium',
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        '--no-proxy-server',
        // For tabs the extension opens, which load before the option above
        // reaches them.
        '--ignore-certificate-errors',
        `--host-resolver-rules=MAP acme.example.org:443 127.0.0.1:${port}`,
        `--disable-extensions-except=${directory}`,
        `--load-extension=${directory}`,
      ],
    },
  );
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    const app = await context.newPage();
    await app.goto('http://localhost:5173/');
    const nonce = '00000000-0000-4000-8000-000000000021';
    const send = (message: object) =>
      app.evaluate(
        ([id, message]) =>
          chrome.runtime.sendMessage(id as string, message as object),
        [id, { version: 1, nonce, ...message }] as const,
      );

    type Control = { id: number; frameId: number; label: string };
    type Look = {
      tabId: number;
      page: { url: string; text: string; controls: Control[] };
    };
    const open = async (path: string): Promise<Look> => {
      const { look, ...rest } = await send({
        kind: 'back-on-track/application-look',
        url: `https://acme.example.org${path}`,
      });
      expect(rest).toMatchObject({ ok: true });
      return look;
    };
    const on = ({ tabId, page: { controls } }: Look, label: string) => {
      const { id, frameId } = controls.find((item) => item.label === label)!;
      return { tabId, frameId, id, page: nonce };
    };
    const press = (from: Look, label: string) =>
      send({ kind: 'back-on-track/application-press', ...on(from, label) });
    const readAt = (from: Look, label: string) =>
      send({ kind: 'back-on-track/application-read', ...on(from, label) });
    const labels = ({ page: { controls } }: Look) =>
      controls.map(({ label }) => label);

    const posting = await open('/job/1');
    // The button that would send a form is not offered.
    expect(labels(posting)).toEqual([
      ...['Job alert', 'Only necessary', 'Become one of us'],
    ]);
    expect(posting.page.text).toContain('Python and SQL.');
    const { look: cleared } = await press(posting, 'Only necessary');
    expect(labels(cleared)).toEqual(['Job alert', 'Become one of us']);
    // A slow button that opens a window stays in the tab.
    const { look: choice } = await press(cleared, 'Become one of us');
    expect(choice.page.url).toBe('https://acme.example.org/choose');
    expect(labels(choice)).toEqual(['Without an account']);
    const { look: reached } = await press(choice, 'Without an account');
    expect(reached.tabId).toBe(posting.tabId);
    expect(labels(reached)).toContain('Save draft');
    expect(labels(reached)).not.toContain('Send application');
    const { ok, read, detail } = await readAt(reached, 'Full name');
    expect({ ok, detail }).toEqual({ ok: true, detail: undefined });
    expect(read).toMatchObject({
      frameId: 0,
      form: { url: 'https://acme.example.org/apply/1', title: 'Acme careers' },
      files: [{ id: 0, label: 'CV', accept: '', required: false }],
      consents: [{ id: 0, label: 'I accept the privacy policy' }],
    });
    // Neither the prefilled city nor the hidden trap is offered.
    expect(read.form.fields).toEqual([
      { id: 0, label: 'Full name', type: 'text', required: true },
      { id: 1, label: 'E-mail', type: 'email', required: true },
      {
        id: 2,
        label: 'Start',
        type: 'select',
        required: false,
        options: ['Now', 'Later'],
      },
      {
        id: 3,
        label: 'Remote?',
        type: 'radio',
        required: false,
        options: ['Yes', 'No'],
      },
      {
        id: 4,
        label: 'Motivation',
        type: 'textarea',
        required: false,
        maxLength: 40,
      },
    ]);

    const tab = context
      .pages()
      .find((item) => item.url().startsWith('https://acme.example.org'))!;
    // Typed by the user while the assistant was writing: kept.
    await tab.getByLabel('Full name').fill('Typed by me');
    const fill = (tabId: number, values: object[]) =>
      send({
        kind: 'back-on-track/application-fill',
        tabId,
        frameId: read.frameId,
        form: nonce,
        values,
        notice: 'Please check and send it yourself.',
      });
    const filled = await fill(read.tabId, [
      { id: 0, value: 'Someone else' },
      { id: 1, value: 'me@example.org' },
      { id: 2, value: 'Later' },
      { id: 3, value: 'Yes' },
      { id: 4, value: 'x'.repeat(41) },
    ]);
    expect(filled).toMatchObject({ ok: true, filled: [1, 2, 3] });
    await expect(tab.getByLabel('Full name')).toHaveValue('Typed by me');
    await expect(tab.getByLabel('E-mail')).toHaveValue('me@example.org');
    await expect(tab.getByLabel('Start')).toHaveValue('l');
    await expect(tab.getByLabel('Yes')).toBeChecked();
    await expect(tab.getByLabel('Motivation')).toHaveValue('');
    await expect(
      tab.getByText('Please check and send it yourself.'),
    ).toBeVisible();
    await tab.waitForTimeout(500);
    expect(requests.filter((request) => request.startsWith('POST'))).toEqual(
      [],
    );
    await tab.screenshot({
      path: test.info().outputPath('application.png'),
    });

    // Documents are attached; the tab stays where it is when asked to.
    const attach = () =>
      send({
        kind: 'back-on-track/application-fill',
        tabId: read.tabId,
        frameId: read.frameId,
        form: nonce,
        values: [],
        notice: 'Ready',
        quiet: true,
        files: [
          {
            id: 0,
            name: 'CV Acme.pdf',
            type: 'application/pdf',
            data: Buffer.from('%PDF ÿþ').toString('base64url'),
          },
        ],
      });
    expect(await attach()).toMatchObject({ ok: true, attached: [0] });
    // A file that is already there is not replaced.
    expect(await attach()).toMatchObject({ ok: true, attached: [] });
    const submit = (tabId: number, form: string, consents: number[]) =>
      send({
        kind: 'back-on-track/application-submit',
        ...{ tabId, frameId: 0, form, consents },
      });
    // Without the user's consent nothing is sent.
    expect(await submit(read.tabId, nonce, [])).toMatchObject({
      submitted: 'missing',
      missing: ['I accept the privacy policy'],
    });
    expect(bodies).toHaveLength(0);
    expect(await submit(read.tabId, nonce, [0])).toMatchObject({
      submitted: 'sent',
    });
    expect(bodies).toHaveLength(1);
    const body = await bodies[0]!;
    expect(body).toContain('filename="CV Acme.pdf"');
    expect(body).toContain('Typed by me');
    // The same yes never sends a second one.
    expect(await submit(read.tabId, nonce, [0])).toMatchObject({ ok: false });
    expect(bodies).toHaveLength(1);

    // A form with more pages is not sent halfway.
    const pages = await open('/steps');
    expect(labels(pages)).toEqual(['Name', 'E-mail', 'City']);
    const steps = await readAt(pages, 'Name');
    await send({
      kind: 'back-on-track/application-fill',
      ...{ tabId: steps.read.tabId, frameId: 0, form: nonce, notice: '' },
      values: [{ id: 0, value: 'Kim' }],
    });
    expect(await submit(steps.read.tabId, nonce, [])).toMatchObject({
      submitted: 'steps',
    });

    // The assistant sees a login as one and can press nothing in it.
    const login = await open('/login');
    expect(login.page.controls).toMatchObject([
      { kind: 'field', type: 'email' },
      { kind: 'field', type: 'password' },
    ]);

    // Only tabs opened for applications can be filled, and only the
    // document that was read.
    const appTab = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://localhost/*' });
      return tab!.id!;
    });
    expect(await fill(appTab, [{ id: 0, value: 'x' }])).toMatchObject({
      ok: false,
    });
    expect(await submit(appTab, nonce, [])).toMatchObject({ ok: false });
    expect(await press({ ...login, tabId: appTab }, 'Password')).toMatchObject({
      ok: false,
    });
    await tab.reload();
    expect(
      await fill(read.tabId, [{ id: 1, value: 'me@example.org' }]),
    ).toMatchObject({ ok: false });
  } finally {
    await context.close();
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
