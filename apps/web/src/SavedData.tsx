import { useState } from 'react';
import { Database, Download } from 'lucide-react';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';

type Inspection = Awaited<
  ReturnType<
    NonNullable<ReturnType<typeof usePrivateVault>['controller']>['inspect']
  >
>;

/**
 * Shows everything the account stores, exactly in the form it is saved:
 * each table of the encrypted vault, decrypted here in the browser, and the
 * encrypted record the server keeps.
 */
export function SavedData({ t }: { t: T }) {
  const vault = usePrivateVault().controller;
  const [data, setData] = useState<Inspection | null>(null);
  const [error, setError] = useState('');
  if (!vault) return null;
  const load = async () => {
    setError('');
    try {
      setData(await vault.inspect());
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  const download = () => {
    if (!data) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data.tables, null, 2)], {
        type: 'application/json',
      }),
    );
    Object.assign(document.createElement('a'), {
      href: url,
      download: 'back-on-track-data.json',
    }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const tables = data
    ? Object.entries(data.tables)
        .filter(([, rows]) => rows.length > 0)
        .sort(([a], [b]) => a.localeCompare(b))
    : [];
  return (
    <section className="panel saved-data" aria-label={t('savedDataTitle')}>
      <h2>
        <Database size={18} /> {t('savedDataTitle')}
      </h2>
      <p className="subtle">{t('savedDataHint')}</p>
      <div className="button-row">
        <button type="button" className="secondary" onClick={() => void load()}>
          {t(data ? 'savedDataReload' : 'savedDataShow')}
        </button>
        {data && (
          <button type="button" className="secondary" onClick={download}>
            <Download size={15} /> {t('savedDataDownload')}
          </button>
        )}
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <h3>{t('savedDataDecrypted')}</h3>
          <ul className="saved-data-tables">
            {tables.map(([name, rows]) => (
              <li key={name}>
                <JsonDetails
                  label={`${name} · ${t('savedDataRows').replace('{count}', String(rows.length))}`}
                  value={rows}
                />
              </li>
            ))}
          </ul>
          <h3>{t('savedDataServer')}</h3>
          <p className="subtle">{t('savedDataServerHint')}</p>
          <JsonDetails
            label={t('savedDataServerRecord')
              .replace('{revision}', String(data.server.revision))
              .replace('{chunks}', String(data.server.chunks))}
            value={{
              ...data.server,
              payload: shorten(data.server.payload),
            }}
          />
          <p className="subtle">{t('savedDataReadable')}</p>
        </>
      )}
    </section>
  );
}

/** JSON that is only formatted once it is opened (tables can be large). */
function JsonDetails({ label, value }: { label: string; value: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{label}</summary>
      {open && (
        <pre className="saved-data-json">{JSON.stringify(value, null, 2)}</pre>
      )}
    </details>
  );
}

/** Long ciphertext strings, cut for display. */
function shorten(value: unknown): unknown {
  if (typeof value === 'string')
    return value.length > 120
      ? `${value.slice(0, 120)}… (${value.length})`
      : value;
  if (Array.isArray(value)) return value.map(shorten);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, shorten(inner)]),
    );
  return value;
}
