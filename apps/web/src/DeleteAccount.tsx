import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { apiTransport } from './api-transport';
import { forgetAccountOnDevice } from './forget-device';
import { cloud } from './persistence';
import { errorText, Field, type T } from './ui';

/** Deletes the signed-in account, on the server and on this device. */
export function DeleteAccount({ email, t }: { email: string; t: T }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = typed.trim().toLowerCase() === email.toLowerCase();
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      const { data } = await cloud!.auth.getSession();
      const account = data.session?.user.id;
      await apiTransport('/api/account', 'DELETE', { email: typed }, account);
      // Signing out first stops everything that would still write here.
      await cloud!.auth.signOut({ scope: 'local' });
      if (account) await forgetAccountOnDevice(account).catch(() => {});
      location.replace('/');
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  return (
    <details className="delete-account">
      <summary>{t('accountDelete')}</summary>
      <p>{t('accountDeleteText')}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (matches && !busy) void remove();
        }}
      >
        <Field label={t('accountDeleteConfirm').replace('{email}', email)}>
          <input
            type="email"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
        <button
          type="submit"
          className="secondary danger-text"
          disabled={!matches || busy}
        >
          <Trash2 size={15} /> {t('accountDeleteButton')}
        </button>
      </form>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
