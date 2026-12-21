/**
 * ILIAS features (synchronisation, file checks, local models) can be
 * switched off in the extension menu. Off is the default: the extension
 * then only connects the account and searches the web for the assistant.
 */
export const ILIAS_FEATURES = 'iliasFeatures';
export const ILIAS_OFF_MESSAGE =
  'ILIAS-Funktionen sind in der Erweiterung ausgeschaltet. Im Menü der Erweiterung unter „ILIAS-Funktionen“ einschalten.';

export async function iliasEnabled() {
  const stored = await chrome.storage.local.get(ILIAS_FEATURES);
  return stored[ILIAS_FEATURES] === true;
}

export async function requireIlias() {
  if (!(await iliasEnabled())) throw new Error(ILIAS_OFF_MESSAGE);
}
