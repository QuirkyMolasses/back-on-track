import { chromium, test, expect } from '@playwright/test';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { liveContractSchema } from './ilias-contract';
import { KIT_DASHBOARD_URL } from '../../packages/ilias/src/index';

test('current authenticated KIT markup satisfies the independently supplied course and document contract', async () => {
  test.setTimeout(120000);
  const profile = resolve('.test-auth/ilias-profile');
  const contractPath = resolve('.test-auth/ilias-expectations.json');
  await access(profile).catch(() => {
    throw new Error(
      'Run npm run test:ilias:login once to sign into the dedicated test browser.',
    );
  });
  const contract = liveContractSchema.parse(
    JSON.parse(
      await readFile(contractPath, 'utf8').catch(() => {
        throw new Error(
          'Copy tests/fixtures/ilias-live-contract.example.json to .test-auth/ilias-expectations.json and enter known course/document IDs.',
        );
      }),
    ),
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: process.env.BOT_LIVE_HEADED !== '1',
    bypassCSP: true,
    serviceWorkers: 'block',
  });
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(KIT_DASHBOARD_URL, { waitUntil: 'domcontentloaded' });
    await page.addScriptTag({
      path: resolve('.test-artifacts/extension/content-page.js'),
    });
    const favourites = await page.evaluate(() =>
      window.__backOnTrackReadPage!(true),
    );
    expect(
      favourites.favoritesFound,
      'ILIAS login expired or favourites markup changed.',
    ).toBe(true);
    for (const expected of contract.favourites) {
      const found = favourites.links.find((link) => link.id === expected.id);
      expect(
        Boolean(found),
        'A required favourite is absent from the rendered Dashboard.',
      ).toBe(true);
      if (expected.title !== undefined)
        expect(found!.title).toBe(expected.title);
    }
    for (const entry of contract.pages) {
      await page.waitForTimeout(2000);
      await page.goto(entry.url, { waitUntil: 'domcontentloaded' });
      expect(
        new URL(page.url()).origin,
        'ILIAS redirected to login; renew the test login.',
      ).toBe('https://ilias.studium.kit.edu');
      await page.addScriptTag({
        path: resolve('.test-artifacts/extension/content-page.js'),
      });
      const extracted = await page.evaluate(() =>
        window.__backOnTrackReadPage!(false),
      );
      for (const expected of entry.documents) {
        const found = extracted.links.find((link) => link.id === expected.id);
        expect(
          Boolean(found),
          'A required document was not extracted from the rendered page.',
        ).toBe(true);
        if (expected.title !== undefined)
          expect(found!.title).toBe(expected.title);
        if (expected.uploadedOn !== undefined)
          expect(found!.uploadedOn).toBe(expected.uploadedOn);
      }
    }
  } finally {
    await context.close();
  }
});
