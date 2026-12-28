import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Lock } from 'lucide-react';
import { readAssistantHeader, unlockAssistant } from './assistant-store';
import { PhotoAccess } from './ChatPhotos';
import { errorText, Field, type T } from './ui';
import { usePrivateVault } from './PrivateVault';
import './assistant.css';

type AssistantAccessProps = {
  account?: string;
  onSettings: () => void;
  t: T;
  /** Shown above the sign-in, loading and unlock states (e.g. view controls). */
  header?: ReactNode;
  children: (account: string, key: CryptoKey, onLock: () => void) => ReactNode;
};

export function AssistantAccess({
  account,
  onSettings,
  t,
  header,
  children,
}: AssistantAccessProps) {
  if (account)
    return (
      <AssistantUnlock key={account} account={account} t={t} header={header}>
        {children}
      </AssistantUnlock>
    );
  return withHeader(
    header,
    <section className="panel">
      <p>{t('assistantSignIn')}</p>
      <button className="secondary" onClick={onSettings}>
        {t('settings')}
      </button>
    </section>,
  );
}

function withHeader(header: ReactNode, node: ReactNode) {
  return header ? (
    <>
      <div className="assistant-gate-header">{header}</div>
      {node}
    </>
  ) : (
    node
  );
}

/** Photos in the chats within are read with this key. */
function Opened({
  account,
  encryptionKey,
  children,
}: {
  account: string;
  encryptionKey: CryptoKey;
  children: ReactNode;
}) {
  const access = useMemo(
    () => ({ account, encryptionKey }),
    [account, encryptionKey],
  );
  return <PhotoAccess value={access}>{children}</PhotoAccess>;
}

function AssistantUnlock({
  account,
  t,
  header,
  children,
}: {
  account: string;
  t: T;
  header?: ReactNode;
  children: AssistantAccessProps['children'];
}) {
  const vault = usePrivateVault();
  const [key, setKey] = useState<CryptoKey | null>(null);
  const [hasPassword, setHasPassword] = useState<boolean>();
  const [usesLegacyPassword, setUsesLegacyPassword] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [retry, setRetry] = useState(0);
  const [unlocking, setUnlocking] = useState(false);
  const lifetime = useRef<AbortSignal>(null);
  const accountUnlocked = vault.controller?.account === account;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    void readAssistantHeader(account)
      .then((header) => {
        if (!controller.signal.aborted) {
          setHasPassword(Boolean(header));
          setUsesLegacyPassword(header?.version === 1);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setSetupError(errorText(error));
      });
    return () => controller.abort();
  }, [account, retry]);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = lifetime.current;
    if (!signal || unlocking) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') ?? '');
    if (
      !accountUnlocked &&
      !hasPassword &&
      password !== fields.get('repeatPassword')
    ) {
      setPasswordError(t('assistantPasswordMismatch'));
      return;
    }
    form.reset();
    setUnlocking(true);
    setPasswordError('');
    try {
      if (accountUnlocked) {
        await vault.linkAssistant(password);
        return;
      }
      const unlocked = await unlockAssistant(account, password);
      if (!signal.aborted) {
        setHasPassword(true);
        setKey(unlocked);
      }
    } catch (error) {
      if (!signal.aborted) setPasswordError(errorText(error));
    } finally {
      if (!signal.aborted) setUnlocking(false);
    }
  }

  const opened = (encryptionKey: CryptoKey, onLock: () => void) => (
    <Opened account={account} encryptionKey={encryptionKey}>
      {children(account, encryptionKey, onLock)}
    </Opened>
  );
  if (setupError)
    return withHeader(
      header,
      <section className="panel">
        <p role="alert">{setupError}</p>
        <button
          className="secondary"
          onClick={() => {
            setSetupError('');
            setRetry((value) => value + 1);
          }}
        >
          {t('assistantRetry')}
        </button>
      </section>,
    );
  if (hasPassword === undefined)
    return withHeader(header, <p role="status">{t('assistantLoading')}</p>);
  if (accountUnlocked && vault.assistantKey)
    return opened(vault.assistantKey, vault.lock);
  if (accountUnlocked && !usesLegacyPassword)
    return withHeader(
      header,
      <section className="panel">
        {passwordError && <p role="alert">{passwordError}</p>}
        <button
          className="secondary"
          disabled={unlocking}
          onClick={() => {
            setUnlocking(true);
            setPasswordError('');
            void vault
              .linkAssistant('')
              .catch((failure) => {
                setPasswordError(errorText(failure));
              })
              .finally(() => setUnlocking(false));
          }}
        >
          {t('assistantRetry')}
        </button>
      </section>,
    );
  if (key) return opened(key, () => setKey(null));
  const action = t(
    accountUnlocked
      ? 'assistantLink'
      : hasPassword
        ? 'assistantUnlock'
        : 'assistantSetup',
  );
  const hint = t(
    accountUnlocked
      ? 'assistantLinkHint'
      : hasPassword
        ? 'assistantUnlockHint'
        : 'assistantSetupHint',
  );
  return withHeader(
    header,
    <section className="panel">
      <h2>
        <Lock size={19} />
        {action}
      </h2>
      <p>{hint}</p>
      <form
        className="assistant-password"
        onSubmit={(event) => void unlock(event)}
      >
        <Field label={t('assistantPassword')}>
          <input
            type="password"
            name="password"
            autoComplete={
              accountUnlocked || hasPassword
                ? 'current-password'
                : 'new-password'
            }
            required
            minLength={accountUnlocked || hasPassword ? undefined : 12}
            maxLength={1024}
            disabled={unlocking}
          />
        </Field>
        {!accountUnlocked && !hasPassword && (
          <Field label={t('assistantRepeatPassword')}>
            <input
              type="password"
              name="repeatPassword"
              autoComplete="new-password"
              required
              maxLength={1024}
              disabled={unlocking}
            />
          </Field>
        )}
        {passwordError && (
          <p className="alert error" role="alert">
            {passwordError}
          </p>
        )}
        <button className="primary" disabled={unlocking}>
          {action}
        </button>
      </form>
    </section>,
  );
}
