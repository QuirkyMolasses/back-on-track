import { chromium } from '@playwright/test';
import { mkdir, chmod } from 'node:fs/promises';
import { resolve } from 'node:path';
process.umask(0o077);
const profile = resolve('.test-auth/ilias-profile');
await mkdir(profile, { recursive: true, mode: 0o700 });
await chmod(resolve('.test-auth'), 0o700);
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium',
  headless: false,
});
const page = context.pages()[0] ?? (await context.newPage());
console.log(
  'Sign into KIT ILIAS in this dedicated browser, then close the browser. Credentials are entered only on KIT’s login page. This test profile stays local and is ignored by Git.',
);
await page.goto(
  'https://ilias.studium.kit.edu/ilias.php?baseClass=ilDashboardGUI',
);
await context.waitForEvent('close', { timeout: 0 });
