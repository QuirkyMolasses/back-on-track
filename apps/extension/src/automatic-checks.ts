declare const __AUTOMATIC_CHECKS__: boolean;
/**
 * Automatic ILIAS checks (the hourly alarm and the check after the browser
 * starts) are paused. Manual checks and imports still work. The build
 * for the browser tests switches them on, so that they stay tested.
 * To resume them, build with BOT_AUTOMATIC_CHECKS=on.
 */
export const AUTOMATIC_CHECKS_PAUSED =
  typeof __AUTOMATIC_CHECKS__ === 'undefined' || !__AUTOMATIC_CHECKS__;
export const PAUSED_MESSAGE =
  'Automatische ILIAS-Prüfungen sind vorübergehend pausiert. Manuelle Prüfungen bleiben möglich.';
