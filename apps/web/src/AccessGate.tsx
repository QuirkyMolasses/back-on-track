// Sign-in approval: accounts need the administrator's approval before the app
// opens. The Worker enforces this on every request; this gate shows the
// waiting screen. If the access check cannot reach the server (e.g. offline),
// the app opens as before and the server still refuses unapproved requests.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type PropsWithChildren,
} from 'react';
import type { User } from '@supabase/supabase-js';
import { Check, Clock, RefreshCw, ShieldCheck, X } from 'lucide-react';
import {
  accountAccessSchema,
  accountApprovalSchema,
  type AccountAccess,
  type AccountApproval,
} from '../../../packages/domain/src/account-access';
import { ACCESS_CHANGED_EVENT, apiTransport } from './api-transport';
import { cloud } from './persistence';
import { errorText, type T } from './ui';
import { z } from 'zod';

const AccessContext = createContext<{ admin: boolean }>({ admin: false });
export const useAccountAccess = () => useContext(AccessContext);

export function AccessGate({
  user,
  t,
  children,
}: PropsWithChildren<{ user: User | null; t: T }>) {
  const [access, setAccess] = useState<AccountAccess | null | 'unknown'>(
    user ? null : 'unknown',
  );
  const [checking, setChecking] = useState(false);
  const check = useCallback(async () => {
    if (!user) return;
    setChecking(true);
    try {
      setAccess(
        accountAccessSchema.parse(
          await apiTransport('/api/access', 'GET', undefined, user.id),
        ),
      );
    } catch {
      // Unreachable server or older backend: do not block offline use.
      setAccess((current) =>
        current && current !== 'unknown' ? current : 'unknown',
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
  if (!user) return <>{children}</>;
  if (access === null)
    return <main className="fatal">Back on Track · {t('accessChecking')}</main>;
  if (access !== 'unknown' && access.status !== 'approved')
    return (
      <main className="fatal access-wait">
        <h1>Back on Track</h1>
        <div className="access-wait-icon" aria-hidden="true">
          <Clock size={28} />
        </div>
        <h2>
          {t(
            access.status === 'rejected'
              ? 'accessRejectedTitle'
              : 'accessPendingTitle',
          )}
        </h2>
        <p>
          {t(
            access.status === 'rejected'
              ? 'accessRejectedText'
              : 'accessPendingText',
          )}
        </p>
        <p className="subtle">{user.email}</p>
        <div className="button-row">
          {access.status === 'pending' && (
            <button
              className="secondary"
              disabled={checking}
              onClick={() => void check()}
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
        </div>
      </main>
    );
  return (
    <AccessContext.Provider
      value={{ admin: access !== 'unknown' && access.admin }}
    >
      {children}
    </AccessContext.Provider>
  );
}

/** Administrator panel: approve or reject account sign-in requests. */
export function AccountApprovals({ account, t }: { account: string; t: T }) {
  const [accounts, setAccounts] = useState<AccountApproval[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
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
