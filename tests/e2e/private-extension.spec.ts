import { test, expect, chromium } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connectBrowser } from './workspace-browser';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { digest } from '../../packages/push/src/index';
import {
  privateDatabaseSchema,
  inboxPublicKeySchema,
  ciphertextSchema,
} from '../../packages/domain/src/private-vault';
import {
  decryptVault,
  vaultDecode,
} from '../../packages/domain/src/vault-crypto';
import { z } from 'zod';

test('the installed extension receives importer configuration from the unlocked website without the content key', async () => {
  const backend = await startWorkspaceBackend(),
    profile = await mkdtemp(join(tmpdir(), 'bot-private-extension-'));
  const directory = resolve('.test-artifacts/extension');
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${directory}`,
      `--load-extension=${directory}`,
    ],
  });
  try {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker'));
    const extensionId = new URL(worker.url()).hostname,
      token = 'bot_sync_' + 'p'.repeat(43);
    // ILIAS features are off by default; these tests exercise them.
    await worker.evaluate(() =>
      chrome.storage.local.set({ iliasFeatures: true }),
    );
    await backend.db.query(
      'insert into extension_connections(user_id,label,extension_id,token_hash,expires_at) values($1,$2,$3,$4,$5)',
      [
        fixtureAccount,
        'Private extension label',
        extensionId,
        await digest(token),
        '2099-01-01T00:00:00Z',
      ],
    );
    await worker.evaluate(
      async ({ account, token }) => {
        await chrome.storage.local.set({
          connectionAccount: account,
          connectionToken: token,
        });
      },
      { account: fixtureAccount, token },
    );
    await connectBrowser(context, backend);
    const page = await context.newPage();
    await page.goto('/#settings');
    await page
      .getByRole('button', {
        name: 'Set up encrypted cloud storage',
        exact: true,
      })
      .click();
    const modal = page.getByRole('dialog'),
      password = 'Synthetic private extension passphrase';
    await modal
      .getByLabel('Encryption password', { exact: true })
      .fill(password);
    await modal
      .getByLabel('Confirm encryption password', { exact: true })
      .fill(password);
    await modal
      .getByRole('button', { name: 'Encrypt existing content', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Lock encrypted content', exact: true }),
    ).toBeVisible({ timeout: 20000 });
    await expect
      .poll(async () =>
        worker.evaluate(
          async (account) =>
            (
              await chrome.storage.local.get(
                `privateCache:${account}:privateSync:${account}`,
              )
            )[`privateCache:${account}:privateSync:${account}`],
          fixtureAccount,
        ),
      )
      .toMatchObject({
        account: fixtureAccount,
        format: 'back-on-track/extension-cache',
      });
    const { disk, session } = await worker.evaluate(async () => ({
      disk: await chrome.storage.local.get(null),
      session: (await chrome.storage.session.get('privateCacheLease'))
        .privateCacheLease,
    }));
    const stored = z
      .object({ payload: ciphertextSchema })
      .parse(
        disk[`privateCache:${fixtureAccount}:privateSync:${fixtureAccount}`],
      );
    const cacheKey = z.object({ cacheKey: z.string() }).parse(session).cacheKey;
    expect(JSON.stringify(disk)).not.toContain('Private extension label');
    expect(JSON.stringify(disk)).not.toContain(cacheKey);
    const key = await crypto.subtle.importKey(
      'raw',
      vaultDecode(cacheKey),
      'AES-GCM',
      false,
      ['decrypt'],
    );
    const grant = z
      .object({
        publicKey: inboxPublicKeySchema,
        database: privateDatabaseSchema,
      })
      .parse(
        await decryptVault(
          key,
          `extension-cache/${fixtureAccount}/privateSync:${fixtureAccount}`,
          1,
          stored.payload,
        ),
      );
    expect(grant.publicKey).not.toHaveProperty('d');
    expect(grant.database.tables).not.toHaveProperty('_inbox_crypto');
    for (const table of [
      'courses',
      'fitness_accounts',
      'habits',
      'study_intervals',
      'pomodoro_accounts',
    ])
      expect(grant.database.tables).not.toHaveProperty(table);
    expect(JSON.stringify(grant)).not.toContain(password);
    expect(
      (
        await backend.db.query(
          'select label from extension_connections where user_id=$1',
          [fixtureAccount],
        )
      ).rows,
    ).toEqual([{ label: 'Encrypted connection' }]);
    await page
      .getByRole('button', { name: 'Lock encrypted content', exact: true })
      .click();
    await expect
      .poll(() =>
        worker.evaluate(
          async () =>
            (await chrome.storage.session.get('privateCacheLease'))
              .privateCacheLease,
        ),
      )
      .toBeUndefined();
  } finally {
    await context.close();
    await backend.close();
    await rm(profile, { recursive: true, force: true });
  }
});
