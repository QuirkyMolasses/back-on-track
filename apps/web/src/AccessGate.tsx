// Account access. Without an approved account the app is a read-only tour:
// visitors can move between pages but cannot change anything. Signing in
// asks the administrator for access; the Worker and the database refuse
// every request from accounts that are not approved, so this gate only
// decides what the browser shows. When the access check cannot reach the
// server, the app opens only for an account this browser has already seen
// approved (offline use); otherwise it stays in the tour.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { User } from '@supabase/supabase-js';
import {
  Check,
  Clock,
  Eye,
  LogIn,
  Mail,
  RefreshCw,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import {
  accountAccessSchema,
  accountApprovalSchema,
  type AccountAccess,
  type AccountApproval,
} from '../../../packages/domain/src/account-access';
import { ACCESS_CHANGED_EVENT, apiTransport } from './api-transport';
import { inAndroidApp } from './native-app';
import { cloud } from './persistence';
import { Field, Modal, errorText, type T } from './ui';
import { z } from 'zod';

type AccessState = {
  admin: boolean;
  /** Account requests waiting for the administrator. */
  pendingRequests: number;
  reloadRequests: () => void;
};
const AccessContext = createContext<AccessState>({
  admin: false,
  pendingRequests: 0,
  reloadRequests: () => {},
});
export const useAccountAccess = () => useContext(AccessContext);

export type TourReason = 'signedOut' | 'pending' | 'rejected' | 'unreachable';
export type Tour = {
  reason: TourReason;
  email: string | null;
  checking: boolean;
  checkAgain: () => void;
  /** Error from a sign-in link that could not be used. */
  linkError: string | null;
};
const TourContext = createContext<Tour | null>(null);
/** Set while the app is a read-only tour (no approved account). */
export const useTour = () => useContext(TourContext);

/**
 * Signed-out local use is only for setups without a backend, or builds that
 * opt in explicitly (the browser tests). Production builds never do.
 */
export const localModeAllowed = () =>
  !cloud || import.meta.env.VITE_LOCAL_MODE === 'allow';

const APPROVED_PREFIX = 'back-on-track:approved:';
const rememberApproved = (account: string, approved: boolean) => {
  try {
    if (approved) localStorage.setItem(APPROVED_PREFIX + account, '1');
    else localStorage.removeItem(APPROVED_PREFIX + account);
  } catch {
    // Storage may be unavailable (private mode); then offline entry is off.
  }
};
const seenApproved = (account: string) => {
  try {
    return localStorage.getItem(APPROVED_PREFIX + account) === '1';
  } catch {
    return false;
  }
};
/** Forgets every remembered approval, e.g. after signing out. */
export function forgetApprovals() {
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(APPROVED_PREFIX)) localStorage.removeItem(key);
  } catch {
    // Nothing to forget.
  }
}

/** Reads and removes an error a failed sign-in link left in the address. */
function takeLinkError() {
  if (typeof location === 'undefined') return null;
  const params = new URLSearchParams(
    location.hash.slice(1) || location.search.slice(1),
  );
  const message = params.get('error_description');
  if (!message) return null;
  history.replaceState(null, '', location.pathname);
  return message.replace(/\+/g, ' ');
}

export function AccessGate({
  user,
  children,
}: {
  user: User | null;
  children: (user: User | null) => ReactNode;
}) {
  const [linkError] = useState(takeLinkError);
  const [access, setAccess] = useState<AccountAccess | 'unreachable' | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [pendingRequests, setPendingRequests] = useState(0);
  const check = useCallback(async () => {
    if (!user) return;
    setChecking(true);
    try {
      const next = accountAccessSchema.parse(
        await apiTransport('/api/access', 'GET', undefined, user.id),
      );
      rememberApproved(user.id, next.status === 'approved');
      setAccess(next);
    } catch {
      // Keep a known answer; never open the app on an unanswered check.
      setAccess((current) =>
        current && current !== 'unreachable' ? current : 'unreachable',
      );
    } finally {
      setChecking(false);
    }
  }, [user]);
  useEffect(() => {
    if (!user) return;
    void check();
    const recheck = () => void check();
    window.addEventListener(ACCESS_CHANGED_EVENT, recheck);
    return () => window.removeEventListener(ACCESS_CHANGED_EVENT, recheck);
  }, [user, check]);
  const admin = access !== null && access !== 'unreachable' && access.admin;
  const reloadRequests = useCallback(() => {
    if (!user || !admin) return;
    void apiTransport('/api/admin/accounts', 'GET', undefined, user.id)
      .then((raw) =>
        setPendingRequests(
          z
            .object({ accounts: z.array(accountApprovalSchema) })
            .parse(raw)
            .accounts.filter((account) => account.status === 'pending').length,
        ),
      )
      .catch(() => {});
  }, [user, admin]);
  useEffect(reloadRequests, [reloadRequests]);

  const tour = (reason: TourReason) => (
    <TourContext.Provider
      value={{
        reason,
        email: user?.email ?? null,
        checking,
        checkAgain: () => void check(),
        linkError,
      }}
    >
      {children(null)}
    </TourContext.Provider>
  );
  if (!user)
    return localModeAllowed() ? <>{children(null)}</> : tour('signedOut');
  if (access === null) return <main className="fatal">Back on Track · …</main>;
  const approved =
    access === 'unreachable'
      ? seenApproved(user.id)
      : access.status === 'approved';
  if (!approved)
    return tour(
      access === 'unreachable' || access.status === 'approved'
        ? 'unreachable'
        : access.status,
    );
  return (
    <AccessContext.Provider value={{ admin, pendingRequests, reloadRequests }}>
      {children(user)}
    </AccessContext.Provider>
  );
}

/**
 * Makes everything inside read-only during the tour: form controls are
 * disabled, and clicks, typing and drops never reach the app's handlers.
 * Links and expandable sections still work so visitors can look around.
 */
export function TourScope({ children }: { children: ReactNode }) {
  const tour = useTour();
  const ref = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const scope = ref.current;
    if (!tour || !scope) return;
    const block = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (event.type === 'click' && target?.closest('a[href], summary')) return;
      event.stopPropagation();
      if (event.type === 'submit' || event.type === 'drop')
        event.preventDefault();
    };
    const events = [
      'click',
      'dblclick',
      'pointerdown',
      'mousedown',
      'keydown',
      'keyup',
      'input',
      'change',
      'submit',
      'paste',
      'drop',
      'dragstart',
    ];
    for (const type of events) scope.addEventListener(type, block, true);
    return () => {
      for (const type of events) scope.removeEventListener(type, block, true);
    };
  }, [tour]);
  if (!tour) return <>{children}</>;
  return (
    <fieldset ref={ref} disabled className="tour-scope">
      {children}
    </fieldset>
  );
}

/** Explains the tour and offers the next step: sign in, wait or retry. */
export function TourBanner({ t }: { t: T }) {
  const tour = useTour();
  const [signingIn, setSigningIn] = useState(Boolean(tour?.linkError));
  if (!tour) return null;
  const Icon =
    tour.reason === 'signedOut'
      ? Eye
      : tour.reason === 'unreachable'
        ? WifiOff
        : tour.reason === 'rejected'
          ? X
          : Clock;
  const title = {
    signedOut: t('tourTitle'),
    pending: t('accessPendingTitle'),
    rejected: t('accessRejectedTitle'),
    unreachable: t('accessUnreachableTitle'),
  }[tour.reason];
  const text = {
    signedOut: t('tourText'),
    pending: t('accessPendingText'),
    rejected: t('accessRejectedText'),
    unreachable: t('accessUnreachableText'),
  }[tour.reason];
  return (
    <section className={`tour-banner ${tour.reason}`} aria-label={title}>
      <span className="tour-banner-icon" aria-hidden="true">
        <Icon size={20} />
      </span>
      <div className="tour-banner-text">
        <strong>{title}</strong>
        <p>{text}</p>
        {tour.email && <p className="subtle">{tour.email}</p>}
      </div>
      <div className="button-row">
        {tour.reason === 'signedOut' ? (
          <button className="primary" onClick={() => setSigningIn(true)}>
            <LogIn size={16} />
            {t('tourSignIn')}
          </button>
        ) : (
          <>
            {tour.reason !== 'rejected' && (
              <button
                className="secondary"
                disabled={tour.checking}
                onClick={tour.checkAgain}
              >
                <RefreshCw size={16} />
                {t('accessCheckAgain')}
              </button>
            )}
            <button
              className="text-button"
              onClick={() => void cloud?.auth.signOut()}
            >
              {t('signOut')}
            </button>
          </>
        )}
      </div>
      {signingIn && (
        <Modal title={t('signInTitle')} onClose={() => setSigningIn(false)}>
          <SignInForm t={t} initialError={tour.linkError} />
        </Modal>
      )}
    </section>
  );
}

const RESEND_SECONDS = 60;
/** The sign-in link in pasted text, or null if it leads anywhere else. */
export function signInLink(text: string, origin: string, auth: string) {
  try {
    const url = new URL(text.trim());
    return (url.origin === new URL(auth).origin &&
      url.pathname === '/auth/v1/verify') ||
      url.origin === origin
      ? url.href
      : null;
  } catch {
    return null;
  }
}
/**
 * Email-link sign-in. The same form creates new accounts; the administrator
 * then approves them. There is no login password: content is protected by
 * the separate encryption password chosen after approval.
 */
export function SignInForm({
  t,
  initialError = null,
}: {
  t: T;
  initialError?: string | null;
}) {
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  async function send(address: string) {
    if (!cloud) return;
    setBusy(true);
    setError(null);
    try {
      const { error } = await cloud.auth.signInWithOtp({
        email: address,
        options: { emailRedirectTo: location.origin },
      });
      if (error) throw error;
      setSentTo(address);
      setWait(RESEND_SECONDS);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  if (!cloud) return <div className="alert">{t('unconfigured')}</div>;
  return (
    <div className="sign-in">
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {sentTo ? (
        <div className="sign-in-sent" role="status">
          <Mail size={28} aria-hidden="true" />
          <h3>{t('signInSentTitle')}</h3>
          <p>
            {t(inAndroidApp() ? 'signInSentTextApp' : 'signInSentText').replace(
              '{email}',
              sentTo,
            )}
          </p>
          {inAndroidApp() && (
            <form
              className="auth-form"
              onSubmit={(event) => {
                event.preventDefault();
                const address = signInLink(
                  link,
                  location.origin,
                  import.meta.env.VITE_SUPABASE_URL,
                );
                if (address) location.assign(address);
                else setError(t('signInLinkWrong'));
              }}
            >
              <Field label={t('signInLink')}>
                <input
                  name="link"
                  required
                  autoComplete="off"
                  value={link}
                  onChange={(event) => setLink(event.target.value)}
                  placeholder="https://"
                />
              </Field>
              <button className="primary">{t('signInLinkOpen')}</button>
            </form>
          )}
          <div className="button-row">
            <button
              className="secondary"
              disabled={busy || wait > 0}
              onClick={() => void send(sentTo)}
            >
              <RefreshCw size={16} />
              {wait > 0
                ? t('signInResendIn').replace('{seconds}', String(wait))
                : t('signInResend')}
            </button>
            <button
              className="text-button"
              onClick={() => {
                setSentTo(null);
                setError(null);
              }}
            >
              {t('signInOtherEmail')}
            </button>
          </div>
        </div>
      ) : (
        <form
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault();
            void send(email.trim());
          }}
        >
          <p>{t('signInIntro')}</p>
          <Field label={t('email')}>
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
              autoFocus
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="du@example.de"
            />
          </Field>
          <button className="primary" disabled={busy}>
            <Mail size={16} />
            {t('signIn')}
          </button>
          <p className="subtle sign-in-note">
            <ShieldCheck size={14} aria-hidden="true" />
            {t('signInEncryptionNote')}
          </p>
        </form>
      )}
    </div>
  );
}

/** Administrator panel: approve or reject account sign-in requests. */
export function AccountApprovals({ account, t }: { account: string; t: T }) {
  const [accounts, setAccounts] = useState<AccountApproval[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const { reloadRequests } = useAccountAccess();
  const load = useCallback(async () => {
    try {
      setAccounts(
        z
          .object({ accounts: z.array(accountApprovalSchema) })
          .parse(
            await apiTransport(
              '/api/admin/accounts',
              'GET',
              undefined,
              account,
            ),
          ).accounts,
      );
      setError('');
    } catch (failure) {
      setError(errorText(failure));
    }
  }, [account]);
  useEffect(() => {
    void load();
  }, [load]);
  async function decide(userId: string, status: 'approved' | 'rejected') {
    setBusy(userId);
    try {
      await apiTransport(
        '/api/admin/accounts',
        'POST',
        { userId, status },
        account,
      );
      await load();
      reloadRequests();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }
  const pending = accounts?.filter((a) => a.status === 'pending') ?? [];
  const others = accounts?.filter((a) => a.status !== 'pending') ?? [];
  return (
    <section className="panel account-approvals">
      <h2>
        <ShieldCheck size={18} />
        {t('accessAdminTitle')}
      </h2>
      <p className="subtle">{t('accessAdminHint')}</p>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {accounts === null && !error && <p role="status">…</p>}
      {accounts && !pending.length && (
        <p className="subtle">{t('accessNoPending')}</p>
      )}
      <ul className="account-approval-list">
        {[...pending, ...others].map((item) => (
          <li key={item.user_id}>
            <div>
              <strong>{item.email}</strong>
              <span className={`account-status ${item.status}`}>
                {t(
                  item.status === 'approved'
                    ? 'accessStatusApproved'
                    : item.status === 'rejected'
                      ? 'accessStatusRejected'
                      : 'accessStatusPending',
                )}
              </span>
            </div>
            {item.user_id !== account && (
              <div className="button-row">
                {item.status !== 'approved' && (
                  <button
                    className="secondary"
                    disabled={busy !== null}
                    onClick={() => void decide(item.user_id, 'approved')}
                  >
                    <Check size={15} />
                    {t('accessApprove')}
                  </button>
                )}
                {item.status !== 'rejected' && (
                  <button
                    className="text-button danger-text"
                    disabled={busy !== null}
                    onClick={() => void decide(item.user_id, 'rejected')}
                  >
                    <X size={15} />
                    {t(
                      item.status === 'approved'
                        ? 'accessRevoke'
                        : 'accessReject',
                    )}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
