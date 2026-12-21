import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
} from 'react';
import type { User } from '@supabase/supabase-js';
import { cloud, downloadJson } from './persistence';
import { PrivateVaultController } from './private-vault-controller';
import type { VaultSnapshot } from '../../../packages/domain/src/private-vault';
import { lockPrivateSession, removePrivateSession } from './private-session';
import { Modal } from './ui';
import { openAccountAssistant, readAssistantHeader } from './assistant-store';
import { encryptAccountCaches } from './account-cache-migration';
import {
  forgetDeviceKey,
  readDeviceKey,
  rememberDeviceKey,
} from './device-key-store';
const VaultContext = createContext<{
  controller: PrivateVaultController | null;
  assistantKey: CryptoKey | null;
  linkAssistant: (password: string) => Promise<void>;
  setup: () => void;
  lock: () => void;
}>({
  controller: null,
  assistantKey: null,
  linkAssistant: async () => {},
  setup: () => {},
  lock: () => {},
});
export const usePrivateVault = () => useContext(VaultContext);
export function PrivateVaultGate({
  user,
  children,
}: PropsWithChildren<{ user: User | null }>) {
  const [controller] = useState(() =>
    user ? new PrivateVaultController(user.id) : null,
  );
  const lifetime = useRef<AbortSignal>(null);
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null),
    [loading, setLoading] = useState(!!user),
    [error, setError] = useState(''),
    [setup, setSetup] = useState(false),
    [required, setRequired] = useState(false),
    [previousAssistant, setPreviousAssistant] = useState(false),
    [assistantKey, setAssistantKey] = useState<CryptoKey | null>(null),
    [linkError, setLinkError] = useState(''),
    [preparing, setPreparing] = useState(false),
    [unlocked, setUnlocked] = useState(false),
    [version, setVersion] = useState(0),
    [retry, setRetry] = useState(0);
  // Pending changes are normal while saving; only report them if they
  // stay unsent for a while (for example when the connection is down).
  const syncStuck = useLasting(Boolean(controller && controller.pending > 0));
  useEffect(() => {
    if (!controller) return;
    const abort = new AbortController();
    lifetime.current = abort.signal;
    void controller
      .load()
      .then(async ({ remote, requiresEncryption }) => {
        if (abort.signal.aborted) return;
        setSnapshot(remote);
        setRequired(requiresEncryption);
        if (remote?.active || requiresEncryption)
          lockPrivateSession(controller.account, true);
        if (requiresEncryption || remote?.active) {
          const previous = await readAssistantHeader(controller.account).catch(
            () => undefined,
          );
          if (abort.signal.aborted) return;
          setPreviousAssistant(previous?.version === 1);
        }
        // Reopen with the key kept on this device, so the password is only
        // needed when entering the account, not on every reload.
        if (remote?.active) {
          const kept = await readDeviceKey(controller.account).catch(
            () => null,
          );
          if (kept && !abort.signal.aborted) {
            try {
              await controller.unlockWithKey(kept, remote, abort.signal);
              await encryptAccountCaches(controller.account, kept);
              abort.signal.throwIfAborted();
              const linked = await openAccountAssistant(
                controller.account,
                kept,
                '',
              ).catch(() => null);
              if (abort.signal.aborted) return;
              setAssistantKey(linked);
              setUnlocked(true);
            } catch {
              if (abort.signal.aborted) return;
              controller.lock();
              await forgetDeviceKey(controller.account).catch(() => {});
            }
          }
        }
        if (abort.signal.aborted) return;
        setLoading(false);
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setError(e.message);
          setLoading(false);
        }
      });
    const refresh = () => setVersion((v) => v + 1);
    controller.listeners.add(refresh);
    return () => {
      abort.abort();
      controller.listeners.delete(refresh);
      controller.lock();
      removePrivateSession(controller.account);
    };
  }, [controller, retry]);
  if (loading || preparing)
    return <main className="fatal">Opening encrypted account…</main>;
  const locked = !!snapshot?.active && !unlocked;
  const mustCreate = required && !snapshot?.active && !unlocked;
  const lock = () => {
    if (!controller) return;
    controller.lock();
    setAssistantKey(null);
    setUnlocked(false);
    void forgetDeviceKey(controller.account)
      .catch(() => {})
      .finally(() => window.location.reload());
  };
  const linkAssistant = async (password: string) => {
    const key = controller?.localEncryptionKey;
    if (!controller || !key) throw new Error('Unlock your account first.');
    const linked = await openAccountAssistant(
      controller.account,
      key,
      password,
    );
    if (controller.localEncryptionKey === key) setAssistantKey(linked);
  };
  const enterAccount = () => {
    setUnlocked(true);
    setSetup(false);
    setLinkError('');
    setVersion((v) => v + 1);
  };
  const passwordForm = (creating: boolean) => (
    <VaultPasswordForm
      creating={creating}
      error={error}
      previousAssistant={previousAssistant}
      onSubmit={async (password, previousPassword, remember) => {
        const signal = lifetime.current;
        if (!controller || !signal || signal.aborted) return;
        setError('');
        if (creating) await controller.create(password, signal);
        else if (snapshot) await controller.unlock(password, snapshot, signal);
        const key = controller.localEncryptionKey;
        if (!key || signal.aborted) return;
        setPreparing(true);
        setSnapshot(
          controller.encryptedSnapshot
            ? {
                ...controller.encryptedSnapshot,
                header: controller.header!,
                active: true,
              }
            : null,
        );
        try {
          await encryptAccountCaches(controller.account, key);
          signal.throwIfAborted();
          await (
            remember
              ? rememberDeviceKey(controller.account, key)
              : forgetDeviceKey(controller.account)
          ).catch(() => {});
          try {
            await linkAssistant(previousPassword || password);
          } catch (failure) {
            if (previousAssistant && !signal.aborted) {
              setLinkError(
                failure instanceof Error
                  ? failure.message
                  : 'Existing assistant data could not be linked.',
              );
              return;
            }
          }
          signal.throwIfAborted();
          enterAccount();
        } catch (failure) {
          controller.lock();
          if (!signal.aborted)
            setError(
              failure instanceof Error
                ? failure.message
                : 'Local account data could not be encrypted.',
            );
        } finally {
          if (!signal.aborted) setPreparing(false);
        }
      }}
    />
  );
  if (locked || mustCreate || (error && !snapshot))
    return (
      <main className="fatal private-unlock">
        <h1>Back on Track</h1>
        {linkError ? (
          <>
            <VaultPasswordForm
              creating={false}
              linkOnly
              error={linkError}
              previousAssistant={false}
              onSubmit={async (password) => {
                await linkAssistant(password);
                enterAccount();
              }}
            />
            <button
              type="button"
              className="text-button"
              onClick={enterAccount}
            >
              Continue and link assistant data later
            </button>
          </>
        ) : locked || mustCreate ? (
          passwordForm(mustCreate)
        ) : (
          <>
            <p role="alert">{error}</p>
            <button
              onClick={() => {
                setError('');
                setLoading(true);
                setRetry((v) => v + 1);
              }}
            >
              Retry
            </button>
          </>
        )}
        <button
          className="text-button"
          onClick={() => void cloud?.auth.signOut()}
        >
          Sign out
        </button>
      </main>
    );
  return (
    <VaultContext.Provider
      value={{
        controller: unlocked ? controller : null,
        assistantKey,
        linkAssistant,
        setup: () => setSetup(true),
        lock,
      }}
    >
      {unlocked && controller && (controller.error || syncStuck) && (
        <div className="alert" role="status">
          {controller.error || 'Encrypted changes are waiting to sync.'}
          <button
            className="secondary"
            onClick={() => void controller.retry().catch(() => {})}
          >
            Retry encrypted synchronization
          </button>
        </div>
      )}
      <div key={unlocked ? 'private' : 'legacy'} data-private-version={version}>
        {children}
      </div>
      {setup && (
        <Modal
          title="Encrypt all Back on Track content"
          onClose={() => setSetup(false)}
        >
          {passwordForm(true)}
        </Modal>
      )}
    </VaultContext.Provider>
  );
}
function VaultPasswordForm({
  creating,
  linkOnly = false,
  error,
  previousAssistant,
  onSubmit,
}: {
  creating: boolean;
  linkOnly?: boolean;
  error: string;
  previousAssistant: boolean;
  onSubmit: (
    password: string,
    previousPassword: string,
    remember: boolean,
  ) => Promise<void>;
}) {
  const [password, setPassword] = useState(''),
    [confirmation, setConfirmation] = useState(''),
    [previousPassword, setPreviousPassword] = useState(''),
    [remember, setRemember] = useState(true),
    [busy, setBusy] = useState(false),
    [localError, setError] = useState('');
  return (
    <form
      className="auth-form private-password-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (creating && password !== confirmation) {
          setError('The encryption passwords do not match.');
          return;
        }
        setBusy(true);
        setError('');
        void onSubmit(password, previousPassword, remember)
          .catch((e) =>
            setError(
              e instanceof Error
                ? e.message
                : 'Encrypted content could not be opened.',
            ),
          )
          .finally(() => {
            setBusy(false);
            setPassword('');
            setConfirmation('');
            setPreviousPassword('');
          });
      }}
    >
      <h2>
        {linkOnly
          ? 'Link existing assistant data'
          : creating
            ? 'Set an encryption password'
            : 'Unlock encrypted content'}
      </h2>
      <p>
        {linkOnly
          ? 'Your account is unlocked. Enter the previous assistant password once to keep using its saved data.'
          : creating
            ? 'Your courses, history, habits, Pomodoro, Fitness and import content will be encrypted in this browser. Use this password on your other devices. It is separate from email-link sign-in and is never sent to the backend.'
            : 'Enter your encryption password. Decryption happens on this device.'}
      </p>
      {creating && (
        <p>
          Keep this password in your password manager. Email sign-in cannot
          reset it or recover encrypted content. The migration preserves your
          existing history and removes readable content from the active database
          after the encrypted copy is verified. Earlier provider backups follow
          the provider’s existing retention policy.
        </p>
      )}
      <label>
        {linkOnly ? 'Previous assistant password' : 'Encryption password'}
        <input
          type="password"
          value={password}
          autoComplete={creating ? 'new-password' : 'current-password'}
          minLength={creating ? 12 : 1}
          maxLength={1024}
          required
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {creating && (
        <label>
          Confirm encryption password
          <input
            type="password"
            value={confirmation}
            autoComplete="new-password"
            required
            onChange={(e) => setConfirmation(e.target.value)}
          />
        </label>
      )}
      {previousAssistant && (
        <details>
          <summary>Link existing assistant data</summary>
          <label>
            Previous assistant password (if different)
            <input
              type="password"
              autoComplete="current-password"
              value={previousPassword}
              onChange={(e) => setPreviousPassword(e.target.value)}
              maxLength={1024}
            />
          </label>
        </details>
      )}
      {!linkOnly && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          Stay unlocked on this device until I lock or sign out
        </label>
      )}
      {(error || localError) && <p role="alert">{localError || error}</p>}
      <button className="primary" disabled={busy}>
        {busy
          ? 'Working locally…'
          : linkOnly
            ? 'Link and continue'
            : creating
              ? 'Encrypt existing content'
              : 'Unlock'}
      </button>
    </form>
  );
}
export function PrivateVaultSettings() {
  const vault = usePrivateVault();
  return (
    <section className="panel">
      <h2>Content encryption</h2>
      {vault.controller ? (
        <>
          <p>
            Your account content is encrypted before upload and decrypted
            locally. Authentication and device-routing metadata remain necessary
            for sign-in and delivery.
          </p>
          {vault.controller.extensionWarning && (
            <p role="status">{vault.controller.extensionWarning}</p>
          )}
          {(vault.controller.rejectedCount > 0 ||
            vault.controller.rejectedImports > 0) && (
            <p role="status">
              Some rejected edits or imports are retained in your encrypted
              recovery copy for review.
            </p>
          )}
          <button
            className="secondary"
            onClick={() =>
              void vault
                .controller!.recoveryCopy()
                .then(({ cached, chunks }) =>
                  downloadJson(
                    {
                      format: 'back-on-track/encrypted-recovery',
                      version: 1,
                      accountId: vault.controller!.account,
                      cached,
                      // Chunked vaults: the manifest in `cached` lists these.
                      ...(chunks.length && { chunks }),
                    },
                    'back-on-track-encrypted-recovery.json',
                  ),
                )
                .catch(() => {})
            }
          >
            Download encrypted recovery copy
          </button>
          <ChangeEncryptionPassword controller={vault.controller} />
          <p>
            This device stays unlocked across reloads. Locking or signing out
            removes the kept key; the password is then needed again.
          </p>
          <button className="secondary" onClick={vault.lock}>
            Lock encrypted content
          </button>
        </>
      ) : (
        <>
          <p>
            Protect all account content with an encryption password that stays
            on your devices. Existing cloud content uses the current unencrypted
            storage until you complete this setup.
          </p>
          <button className="secondary" onClick={vault.setup}>
            Set up encrypted cloud storage
          </button>
        </>
      )}
    </section>
  );
}

function ChangeEncryptionPassword({
  controller,
}: {
  controller: PrivateVaultController;
}) {
  const [oldPassword, setOld] = useState(''),
    [password, setPassword] = useState(''),
    [confirmation, setConfirmation] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  return (
    <details>
      <summary>Change encryption password</summary>
      <form
        className="private-password-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (password !== confirmation) {
            setMessage('The new encryption passwords do not match.');
            return;
          }
          setBusy(true);
          setMessage('');
          void controller
            .changePassword(oldPassword, password)
            .then(() =>
              setMessage(
                'Encryption password changed. Use the new password when unlocking your other devices.',
              ),
            )
            .catch((e) =>
              setMessage(
                e instanceof Error ? e.message : 'Password change failed.',
              ),
            )
            .finally(() => {
              setBusy(false);
              setOld('');
              setPassword('');
              setConfirmation('');
            });
        }}
      >
        <label>
          Current encryption password
          <input
            type="password"
            autoComplete="current-password"
            value={oldPassword}
            onChange={(e) => setOld(e.target.value)}
            required
          />
        </label>
        <label>
          New encryption password
          <input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={12}
            maxLength={1024}
            required
          />
        </label>
        <label>
          Confirm new encryption password
          <input
            type="password"
            autoComplete="new-password"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            required
          />
        </label>
        <p>
          Previously unlocked devices can retain their existing access until
          locked. Previously downloaded content cannot be remotely erased.
        </p>
        {message && <p role="status">{message}</p>}
        <button className="secondary" disabled={busy}>
          {busy ? 'Changing locally…' : 'Change encryption password'}
        </button>
      </form>
    </details>
  );
}

/** True once `active` has stayed true for `ms` milliseconds. */
function useLasting(active: boolean, ms = 20_000) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    setLasting(false);
    if (!active) return;
    const timer = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return lasting;
}
