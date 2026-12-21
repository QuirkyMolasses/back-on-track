import { z } from 'zod';
import { AUTOMATIC_CHECKS_PAUSED } from './automatic-checks';
import { connectionTokenSchema } from '../../../packages/domain/src/extension-pairing';
declare const __APP_ORIGIN__: string;

/** Host access the extension needs to reach the Back on Track website. */
export const appPattern = () => {
  const url = new URL(__APP_ORIGIN__);
  return `${url.protocol}//${url.hostname}/*`;
};

export class AppAccessMissing extends Error {}

/**
 * Stores a connection code after the website confirmed it. The website
 * either sends it directly or the user pastes it into the menu.
 */
export async function pairWithToken(token: string) {
  if (!connectionTokenSchema.safeParse(token).success)
    throw new Error('Ungültiger Verbindungscode');
  if (!(await chrome.permissions.contains({ origins: [appPattern()] })))
    throw new AppAccessMissing('Website-Berechtigung nicht erteilt');
  const response = await fetch(`${__APP_ORIGIN__}/api/private-mode`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      'Verbindungscode ungültig oder abgelaufen. In Back on Track einen neuen Code erstellen.',
    );
  const config = z
    .object({
      accountId: z.string().uuid(),
      active: z.boolean().default(false),
      requiresEncryption: z.boolean().default(false),
    })
    .parse(await response.json());
  const privateAccount = config.active || config.requiresEncryption;
  await chrome.storage.local.set({
    connectionToken: token,
    connectionAccount: config.accountId,
    ...(privateAccount
      ? { ['privateModePin:' + config.accountId]: true }
      : {
          desktopSeen: {},
          pageCache: {},
          fileCheckStatus: null,
          externalAccessNeeded: null,
        }),
    lastAutomaticSuccess: 0,
    lastFileCheckSuccess: 0,
  });
  if (!AUTOMATIC_CHECKS_PAUSED)
    await chrome.alarms.create('ilias-files', { periodInMinutes: 60 });
  await chrome.alarms.create('ilias-upload', { periodInMinutes: 1 });
}
