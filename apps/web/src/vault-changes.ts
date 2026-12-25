import type { PrivateVaultController } from './private-vault-controller';

/**
 * Calls `listener` whenever the vault's stored content is another one, for
 * example because this device received what was saved on another. The new
 * content is already here, so peek() is enough to show it.
 */
export function onVaultContent(
  vault: Pick<PrivateVaultController, 'listeners' | 'revision'>,
  listener: () => void,
) {
  let known = vault.revision;
  const check = () => {
    if (vault.revision === known) return;
    known = vault.revision;
    // 0: locked, there is nothing to read.
    if (known) listener();
  };
  vault.listeners.add(check);
  return () => {
    vault.listeners.delete(check);
  };
}

/**
 * Shows what the vault stores under a path and keeps it current: this
 * device's copy at once, then the synced one, then whatever another device
 * saves. `show` is told which of the three it gets.
 */
export function followVault(
  vault: Pick<
    PrivateVaultController,
    'listeners' | 'revision' | 'peek' | 'api'
  >,
  path: string,
  show: (raw: unknown, from: 'copy' | 'server' | 'news') => void,
  failed: (error: unknown) => void = () => {},
) {
  let alive = true;
  let synced = false;
  // The copy only fills the time until the synced content is there, so a
  // problem with it is not worth a message.
  const peek = (from: 'copy' | 'news') =>
    void vault
      .peek(path)
      .then((raw) => {
        if (alive && (from === 'news' || !synced)) show(raw, from);
      })
      .catch(() => {});
  const load = () =>
    void vault
      .api(path, 'GET')
      .then((raw) => {
        synced = true;
        if (alive) show(raw, 'server');
      })
      .catch((error: unknown) => {
        if (alive) failed(error);
      });
  peek('copy');
  load();
  const stop = onVaultContent(vault, () => peek('news'));
  return {
    /** Reads the synced content again. */
    load,
    /** After a change made here: shows it at once, then the synced content. */
    reload: () => {
      peek('news');
      load();
    },
    stop: () => {
      alive = false;
      stop();
    },
  };
}
