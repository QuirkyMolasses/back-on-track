import { chromium, expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('the real extension carries a question straight to the AI service and streams the answer', async () => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), 'bot-ai-relay-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  const manifestFile = join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  // What the user allows in the extension's menu.
  manifest.host_permissions = ['https://*/*'];
  await writeFile(manifestFile, JSON.stringify(manifest));
  const [key, cert] = [join(directory, 'k.pem'), join(directory, 'c.pem')];
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1'],
      ...['-subj', '/CN=ki-toolbox.scc.kit.edu', '-keyout', key, '-out', cert],
    ],
    { stdio: 'ignore' },
  );
  const received: { headers: unknown; body: string }[] = [];
  let hungUp = 0;
  const service = createServer(
    { key: await readFile(key), cert: await readFile(cert) },
    async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      received.push({
        headers: request.headers,
        body: Buffer.concat(chunks).toString(),
      });
      response.on('close', () => {
        if (!response.writableEnded) hungUp++;
      });
      if (request.url === '/api/v1/endless') return;
      // Longer than Chrome lets a silent extension live.
      await new Promise((done) => setTimeout(done, 45_000));
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write('data: first ü\n\n');
      await new Promise((done) => setTimeout(done, 1_000));
      response.end('data: last\n\n');
    },
  ).listen(0, '127.0.0.1');
  await once(service, 'listening');
  const { port } = service.address() as { port: number };
  const context = await chromium.launchPersistentContext(
    join(directory, 'profile'),
    {
      ...{ channel: 'chromium', headless: true },
      args: [
        '--no-proxy-server',
        '--ignore-certificate-errors',
        `--host-resolver-rules=MAP ki-toolbox.scc.kit.edu:443 127.0.0.1:${port}`,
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
    const page = await context.newPage();
    await page.goto('/');
    const ask = (path: string, stopAfter = 0) =>
      page.evaluate(
        async ({ id, url, stopAfter }) => {
          const source = '/src/direct-fetch.ts';
          const { extensionFetch } = (await import(
            /* @vite-ignore */ source
          )) as typeof import('../../apps/web/src/direct-fetch');
          const stop = new AbortController();
          if (stopAfter) setTimeout(() => stop.abort(), stopAfter);
          try {
            const response = await extensionFetch(async () => [
              'a'.repeat(32),
              id,
            ])(url, {
              method: 'POST',
              headers: { Authorization: 'Bearer fixture-key' },
              body: '{"question":"ü"}',
              signal: stop.signal,
            });
            const pieces: string[] = [];
            const reader = response
              .body!.pipeThrough(new TextDecoderStream())
              .getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              pieces.push(value);
            }
            return { status: response.status, pieces };
          } catch (error) {
            return { error: String(error) };
          }
        },
        { id, url: `https://ki-toolbox.scc.kit.edu${path}`, stopAfter },
      );
    // Independent of each other, so the slow one costs its time only once.
    const [answer, stopped] = await Promise.all([
      ask('/api/v1/chat/completions'),
      ask('/api/v1/endless', 2_000),
    ]);
    expect(answer).toEqual({
      status: 200,
      pieces: ['data: first ü\n\n', 'data: last\n\n'],
    });
    expect(stopped.error).toContain('Abort');
    await expect.poll(() => hungUp).toBe(1);
    expect(received).toHaveLength(2);
    expect(received[0]).toMatchObject({
      headers: { authorization: 'Bearer fixture-key' },
      body: '{"question":"ü"}',
    });
    expect(received[0]!.headers).not.toHaveProperty('cookie');
  } finally {
    await context.close();
    service.closeAllConnections();
    service.close();
    await rm(directory, { recursive: true, force: true });
  }
});
