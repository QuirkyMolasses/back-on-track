import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { cp, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { startIliasBrowserFixture } from './ilias-browser-fixture';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { connectBrowser, openCourse } from './workspace-browser';
import { digest } from '../../packages/push/src/index';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';

async function extensionDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'bot-local-ai-'));
  await cp(resolve('.test-artifacts/extension'), directory, {
    recursive: true,
  });
  return directory;
}

test('local AI defaults to no model and probes the real offscreen WebGPU context without downloading weights', async () => {
  const directory = await extensionDirectory();
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + directory,
      '--load-extension=' + directory,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    // ILIAS features are off by default; these tests exercise them.
    await worker.evaluate(() =>
      chrome.storage.local.set({ iliasFeatures: true }),
    );
    const downloads: string[] = [];
    context.on('request', (request) => {
      if (/huggingface|githubusercontent|xethub/.test(request.url()))
        downloads.push(request.url());
    });
    const popup = await context.newPage();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await expect(popup.locator('#local-ai-model option')).not.toHaveCount(1);
    await expect(popup.locator('#local-ai-model')).toHaveValue('');
    await expect(popup.locator('#local-ai-enabled')).not.toBeChecked();
    await expect(popup.locator('#local-ai-current')).toHaveText(
      'Kein Modell aktiv',
    );
    await expect(popup.locator('#local-ai-cache-status')).toHaveText(
      'Noch kein Modell vollständig heruntergeladen.',
    );
    await popup.locator('#settings > summary').click();
    await popup.locator('#local-ai-enabled').check();
    await popup.locator('#local-ai-save').click();
    await expect(popup.locator('#local-ai-status')).toContainText(
      'Bitte zuerst ein Modell',
    );
    await popup.locator('#local-ai-enabled').uncheck();
    await popup.locator('#local-ai-probe').click();
    await expect(popup.locator('#local-ai-status')).toContainText(/WebGPU/, {
      timeout: 20000,
    });
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.runtime.getContexts({
                contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
              }),
            )
          ).length,
      )
      .toBe(0);
    expect(downloads).toEqual([]);
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('model panel verifies cached shards and shows live download, inference and unload across popup reopening', async () => {
  const directory = await extensionDirectory();
  // Only engine activity is simulated; the cache inventory executes WebLLM's
  // real hasModelInCache() against Chrome CacheStorage, without downloading weights.
  await writeFile(
    join(directory, 'local-ai-offscreen.js'),
    `
    let state = {modelId: null, phase: 'idle', progress: null};
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
      if (sender.id !== chrome.runtime.id) return false;
      if (request.kind === 'fixture-model-state') { state = request.state; respond({ok: true}); return false; }
      if (request.kind === 'back-on-track/local-ai-runtime') { respond({nonce: request.nonce, ...state}); return false; }
      return false;
    });
  `,
  );
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + directory,
      '--load-extension=' + directory,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    // ILIAS features are off by default; these tests exercise them.
    await worker.evaluate(() =>
      chrome.storage.local.set({ iliasFeatures: true }),
    );
    const downloads: string[] = [];
    context.on('request', (request) => {
      if (/huggingface|githubusercontent|xethub/.test(request.url()))
        downloads.push(request.url());
    });
    let popup = await context.newPage();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await expect(popup.locator('#local-ai-cache-status')).toHaveText(
      'Noch kein Modell vollständig heruntergeladen.',
    );
    const model = prebuiltAppConfig.model_list.find(
      (record) => record.model_id === 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    )!;
    const modelURL = model.model.replace(/\/$/, '') + '/resolve/main/';
    await worker.evaluate(
      async ({ modelId, modelURL }) => {
        await chrome.storage.local.set({
          localAISettings: { modelId, enabled: true },
        });
        const cache = await caches.open('webllm/model');
        await cache.put(
          modelURL + 'tensor-cache.json',
          Response.json({
            records: [
              { dataPath: 'params_shard_0.bin' },
              { dataPath: 'params_shard_1.bin' },
            ],
          }),
        );
        await cache.put(
          modelURL + 'params_shard_0.bin',
          new Response('fixture shard 0'),
        );
        await chrome.offscreen.createDocument({
          url: 'local-ai-offscreen.html',
          reasons: [chrome.offscreen.Reason.WORKERS],
          justification: 'Engine activity fixture',
        });
      },
      { modelId: model.model_id, modelURL },
    );
    await worker.evaluate(async (modelId) => {
      await chrome.runtime.sendMessage({
        kind: 'fixture-model-state',
        state: { modelId, phase: 'downloading', progress: 0.42 },
      });
    }, model.model_id);
    await expect(popup.locator('#local-ai-selected')).toContainText(
      model.model_id,
    );
    await expect(popup.locator('#local-ai-current')).toContainText(
      'Wird heruntergeladen',
    );
    await expect(popup.locator('#local-ai-download-label')).toHaveText(
      'Download · 42 %',
    );
    await expect(popup.locator('#local-ai-download-progress')).toHaveAttribute(
      'value',
      '0.42',
    );
    await popup.locator('#local-ai-cache-refresh').click();
    await expect(popup.locator('#local-ai-cache-status')).toHaveText(
      'Noch kein Modell vollständig heruntergeladen.',
    );
    await popup.close();
    await worker.evaluate(
      async ({ modelId, modelURL }) => {
        const cache = await caches.open('webllm/model');
        await cache.put(
          modelURL + 'params_shard_1.bin',
          new Response('fixture shard 1'),
        );
        await chrome.runtime.sendMessage({
          kind: 'fixture-model-state',
          state: { modelId, phase: 'loading', progress: 0.7 },
        });
      },
      { modelId: model.model_id, modelURL },
    );
    popup = await context.newPage();
    await popup.setViewportSize({ width: 360, height: 800 });
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await expect(popup.locator('#local-ai-downloaded')).toContainText(
      model.model_id,
    );
    await expect(popup.locator('#local-ai-current')).toContainText(
      'Wird in den Grafikspeicher geladen',
    );
    await expect(popup.locator('#local-ai-download-label')).toHaveText(
      'Vorbereitung auf diesem Gerät · 70 %',
    );
    await popup.screenshot({
      path: test.info().outputPath('model-status.png'),
      fullPage: true,
    });
    await worker.evaluate(async (modelId) => {
      await chrome.runtime.sendMessage({
        kind: 'fixture-model-state',
        state: { modelId, phase: 'classifying', progress: 1 },
      });
    }, model.model_id);
    await expect(popup.locator('#local-ai-current')).toContainText(
      'Läuft · ordnet Materialien zu',
    );
    await expect(popup.locator('#local-ai-download')).toBeHidden();
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        localAIStatus: 'Neue Materialien werden zugeordnet …',
      });
      await chrome.offscreen.closeDocument();
    });
    await expect(popup.locator('#local-ai-current')).toHaveText(
      'Kein Modell aktiv',
    );
    await expect(popup.locator('#local-ai-downloaded')).toContainText(
      model.model_id,
    );
    await worker.evaluate(async (modelURL) => {
      const cache = await caches.open('webllm/model');
      await cache.delete(modelURL + 'params_shard_1.bin');
    }, modelURL);
    await popup.locator('#local-ai-cache-refresh').click();
    await expect(popup.locator('#local-ai-downloaded li')).toHaveCount(0);
    await expect(popup.locator('#local-ai-cache-status')).toHaveText(
      'Noch kein Modell vollständig heruntergeladen.',
    );
    expect(
      await popup.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    expect(downloads).toEqual([]);
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('local AI selects sources before traversal, then parser counts without answers and retries the original upload across restart', async () => {
  test.setTimeout(150000);
  const directory = await extensionDirectory();
  const manifest = JSON.parse(
    await readFile(join(directory, 'manifest.json'), 'utf8'),
  );
  manifest.host_permissions = [
    'https://ilias.studium.kit.edu/*',
    'http://localhost/*',
  ];
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(
    join(directory, 'background.js'),
    (await readFile(join(directory, 'background.js'), 'utf8')) +
      `
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
      if (request.kind !== 'fixture-source-plan-request' || sender.id !== chrome.runtime.id) return false;
      void fetch('http://localhost:5173/fixture-source-discovery', {method:'POST',body:JSON.stringify(request.page)}).then(() => respond({ok:true}));
      return true;
    });
  `,
  );
  // Simulate only model output. Browser reads, routing, parser, cache, sync,
  // persistence, HTTP acknowledgements and the database execute real code.
  await writeFile(
    join(directory, 'local-ai-offscreen.js'),
    `
    let state = {modelId: null, phase: 'idle', progress: null};
    chrome.runtime.onMessage.addListener((request, sender, respond) => {
      if (sender.id !== chrome.runtime.id) return false;
      if (request.kind === 'back-on-track/local-ai-runtime') {respond({nonce: request.nonce, ...state}); return false;}
      if (request.kind !== 'back-on-track/local-ai-source-discovery') return false;
      state = {modelId: request.modelId, phase: 'discovering', progress: 1};
      void (async () => {
        await chrome.runtime.sendMessage({kind:'fixture-source-plan-request',page:request.page});
        const sources = Object.fromEntries(['lectures','exercises','worksheets','tutorials','tutorialSheets'].map(kind => [kind, {status:'not_present', keys:[]}]));
        request.page.links.forEach((link, index) => {
          if (link.title === 'Bereich A') sources.lectures = {status:'found', keys:['link-' + index]};
          if (link.title === 'Bereich B') sources.worksheets = {status:'found', keys:['link-' + index]};
        });
        state.phase = 'ready';
        const intermediate = request.page.links.some(link => link.title === 'Weiter zu den Inhalten' || link.title === 'Materialsammlung');
        const destination = request.page.stage === 'destination' && !intermediate
          ? {status:'materials', kinds:request.page.requestedKinds} : {status:'navigate', kinds:[]};
        const inspect = request.page.stage === 'destination' && intermediate
          ? request.page.links.flatMap((link,index) => link.type === 'container' ? ['link-' + index] : []) : [];
        respond({nonce: request.nonce, ok:true, plan:{destination, sources, inspect}});
      })();
      return true;
    });
  `,
  );
  const ilias = await startIliasBrowserFixture(directory, {
    '100':
      '<h1>Analysis</h1><a href="/goto.php/fold/101">Bereich A</a><a href="/goto.php/fold/102">Bereich B</a><a href="/goto.php/fold/999">Archiv</a>',
    '101':
      '<h1>Bereich A</h1><a href="/goto.php/fold/106">Weiter zu den Inhalten</a><a href="/goto.php/file/777">Organisation.pdf</a>',
    '106':
      '<h1>Weitere Übersicht</h1><a href="/goto.php/fold/107">Materialsammlung</a>',
    '107':
      '<h1>Materialsammlung</h1><a href="/goto.php/file/1">Kapitel 1.pdf</a><a href="/goto.php/file/4">Kapitel 1.pptx</a>',
    '102':
      '<h1>Bereich B</h1><a href="/goto.php/file/2">Serie 1.pdf</a><a href="/goto.php/file/5">Serie 1.ipynb</a><a href="/goto.php/file/3">Musterlösung 1.pdf</a>',
    '999': '<h1>Archiv</h1><a href="/goto.php/file/999">Alte Datei.pdf</a>',
  });
  const backend = await startWorkspaceBackend();
  const launch = () =>
    chromium.launchPersistentContext(join(directory, 'profile'), {
      channel: 'chromium',
      headless: true,
      ignoreHTTPSErrors: true,
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP ilias.studium.kit.edu:443 127.0.0.1:' +
          ilias.port,
        '--disable-extensions-except=' + directory,
        '--load-extension=' + directory,
      ],
    });
  let context = await launch();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let modelCalls = 0;
  let legacyCalls = 0;
  let drop = true;
  const requestIds: string[] = [];
  const attach = async (browser: BrowserContext) => {
    await connectBrowser(browser, backend);
    await browser.route(
      'http://localhost:5173/fixture-source-discovery',
      async (route) => {
        modelCalls++;
        await held;
        await route.fulfill({ status: 200, body: '{}' });
      },
    );
    await browser.route(
      'http://localhost:5173/api/integration/local-classification',
      async (route) => {
        legacyCalls++;
        await route.abort();
      },
    );
    await browser.route(
      'http://localhost:5173/api/integration/sync',
      async (route) => {
        requestIds.push(route.request().postDataJSON().requestId);
        const response = await route.fetch({
          url: backend.origin + '/api/integration/sync',
        });
        if (drop) {
          drop = false;
          await route.abort('failed');
        } else await route.fulfill({ response });
      },
    );
  };
  try {
    await attach(context);
    let worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    // ILIAS features are off by default; these tests exercise them.
    await worker.evaluate(() =>
      chrome.storage.local.set({ iliasFeatures: true }),
    );
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Source discovery fixture',
        id,
        await digest('bot_sync_' + 'a'.repeat(43)),
        '2099-01-01T00:00:00Z',
      ],
    );
    const popup = await context.newPage();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await expect(popup.locator('#local-ai-model option')).not.toHaveCount(1);
    const model = await popup
      .locator('#local-ai-model option')
      .nth(1)
      .getAttribute('value');
    await popup.locator('#settings > summary').click();
    await popup.locator('#local-ai-model').selectOption(model!);
    await popup.locator('#local-ai-enabled').check();
    await popup.locator('#local-ai-save').click();
    await expect(popup.locator('#local-ai-status')).toContainText('Aktiviert');
    await context.addCookies([
      {
        name: 'fixture_login',
        value: 'signed-in',
        domain: 'ilias.studium.kit.edu',
        path: '/',
        secure: true,
        httpOnly: true,
        expires: Math.floor(Date.now() / 1000) + 86400,
      },
    ]);
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        connectionToken: 'bot_sync_' + 'a'.repeat(43),
        dailySyncEnabled: false,
        lastAttempt: 0,
      });
    });
    await popup.locator('#read-dashboard').click();
    await expect.poll(() => modelCalls, { timeout: 20000 }).toBe(1);
    await expect(popup.locator('#local-ai-current')).toContainText(
      'sucht Materialquellen',
    );
    expect(ilias.requests).not.toContain('/goto.php/fold/101');
    expect(ilias.requests).not.toContain('/goto.php/fold/102');
    expect(requestIds).toHaveLength(0);
    await popup.close();
    release();
    await expect.poll(() => requestIds.length, { timeout: 30000 }).toBe(1);
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.local.get('pendingUploads'),
            )
          ).pendingUploads,
      )
      .toHaveLength(1);
    expect(ilias.requests).not.toContain('/goto.php/fold/999');
    expect(ilias.requests).toContain('/goto.php/fold/106');
    expect(ilias.requests).toContain('/goto.php/fold/107');
    const app = await context.newPage();
    await openCourse(app, 'Analysis');
    await expect(
      app
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' })
        .getByRole('spinbutton', {
          name: 'Insgesamt vorhanden: Vorlesungen',
          exact: true,
        }),
    ).toHaveValue('1');
    await expect(
      app
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Übungsblätter' })
        .getByRole('spinbutton', {
          name: 'Insgesamt vorhanden: Übungsblätter',
          exact: true,
        }),
    ).toHaveValue('1');
    await expect(
      app.locator('.source-discovery-results, .material-sources, .task-panel'),
    ).toHaveCount(0);
    await app
      .getByRole('spinbutton', { name: 'Gewicht je Element: Übungsblätter' })
      .fill('0.65');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              "select material_plan #>> '{worksheets,weight}' as completion from courses where source_id='kit:crs:100'",
            )
          ).rows[0]?.completion,
      )
      .toBe('0.65');
    await context.close();
    context = await launch();
    await attach(context);
    worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    // The starting extension sets its own alarm of this name, a minute ahead.
    // If that comes later it replaces this one, so it is set until it rang.
    await expect
      .poll(
        async () => {
          if (requestIds.length < 2)
            await worker.evaluate(() =>
              chrome.alarms.create('ilias-upload', { when: Date.now() + 100 }),
            );
          return requestIds.length;
        },
        { timeout: 20000, intervals: [2000] },
      )
      .toBe(2);
    expect(requestIds[1]).toBe(requestIds[0]);
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.local.get('pendingUploads'),
            )
          ).pendingUploads,
      )
      .toEqual([]);
    expect(
      (
        await backend.db.query(
          'select id from workspace_requests where id=$1',
          [requestIds[0]],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await backend.db.query<{ completion: string }>(
          "select material_plan #>> '{worksheets,weight}' as completion from courses where source_id='kit:crs:100'",
        )
      ).rows[0]?.completion,
    ).toBe('0.65');
    expect(
      (
        await backend.db.query<{ data: { relevant: boolean } }>(
          "select data from ilias_documents where source_id='kit:file:3'",
        )
      ).rows[0]?.data.relevant,
    ).toBe(false);
    await worker.evaluate(() => chrome.storage.local.set({ lastAttempt: 0 }));
    const cachedPopup = await context.newPage();
    await cachedPopup.goto('chrome-extension://' + id + '/popup.html');
    await cachedPopup.locator('#read-dashboard').click();
    await expect(cachedPopup.locator('#status')).toContainText(
      '1 Kurs geprüft',
      { timeout: 30000 },
    );
    expect(modelCalls).toBe(5);
    await cachedPopup.close();
    await worker.evaluate(async () => {
      await chrome.storage.local.set({
        lastFileCheckSuccess: 0,
        dailySyncEnabled: true,
        lastAttempt: 0,
      });
      await chrome.alarms.create('ilias-sync', { when: Date.now() + 100 });
    });
    await expect
      .poll(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.storage.local.get('lastFileCheckSuccess'),
            )
          ).lastFileCheckSuccess,
        { timeout: 30000 },
      )
      .toBeTruthy();
    expect(modelCalls).toBe(5);
    expect(legacyCalls).toBe(0);
  } finally {
    release();
    await context.close();
    await backend.close();
    await ilias.close();
    await rm(directory, { recursive: true, force: true });
  }
});
