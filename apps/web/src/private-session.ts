type Handler = (
  path: string,
  method: string,
  body?: unknown,
) => Promise<unknown>;
const sessions = new Map<string, Handler>();
const encryptedAccounts = new Set<string>();
const localKeys = new Map<string, CryptoKey>();
const locked: Handler = async () => {
  throw new Error(
    'Unlock your encrypted content with your encryption password first.',
  );
};
export function privateSessionFor(account: string) {
  return sessions.get(account);
}
export function privateLocalKey(account: string): CryptoKey | null | undefined {
  return encryptedAccounts.has(account)
    ? (localKeys.get(account) ?? null)
    : undefined;
}
export function registerPrivateSession(
  account: string,
  key: CryptoKey,
  handler: Handler,
) {
  encryptedAccounts.add(account);
  localKeys.set(account, key);
  sessions.set(account, handler);
}
export function removePrivateSession(account: string) {
  localKeys.delete(account);
  if (encryptedAccounts.has(account)) sessions.set(account, locked);
  else sessions.delete(account);
}
export function lockPrivateSession(account: string, confirmed = false) {
  localKeys.delete(account);
  if (confirmed) encryptedAccounts.add(account);
  if (encryptedAccounts.has(account)) sessions.set(account, locked);
}
