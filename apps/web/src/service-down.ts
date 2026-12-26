/**
 * The AI service cannot be used right now: no connection, no access, too many
 * requests or restarting. The same request can work later, unlike one that
 * the service refuses for what is in it.
 */
export class ServiceDown extends Error {}

const LATER = new Set([401, 402, 403, 408, 429, 503, 504, 529]);
export const isDown = (status: number) =>
  LATER.has(status) || (status >= 520 && status < 600);
