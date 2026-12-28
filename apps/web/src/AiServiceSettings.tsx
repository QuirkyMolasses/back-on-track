import { useState, useSyncExternalStore } from 'react';
import { KeyRound } from 'lucide-react';
import {
  aiServiceSchema,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  onServices,
  removeService,
  saveService,
  servicesNow,
} from './ai-services';
import { usePrivateVault } from './PrivateVault';
import type { MessageKey } from './i18n';
import { errorText, Field, type T } from './ui';

type FieldRow = { name: string; label: MessageKey; secret?: true };
const FIELDS: Record<AiService['id'], FieldRow[]> = {
  kit: [
    { name: 'url', label: 'serviceUrl' },
    { name: 'key', label: 'serviceKey', secret: true },
    { name: 'model', label: 'serviceModel' },
    { name: 'chatModel', label: 'serviceChatModel' },
    { name: 'transcriptionModel', label: 'serviceTranscription' },
    { name: 'speechModel', label: 'serviceSpeech' },
    { name: 'speechVoice', label: 'serviceVoice' },
  ],
  privatemode: [{ name: 'key', label: 'serviceKey', secret: true }],
};

/** The keys with which this account's devices reach the AI services. */
export function AiServiceSettings({ t }: { t: T }) {
  const vault = usePrivateVault().controller;
  const services = useSyncExternalStore(onServices, servicesNow);
  const [message, setMessage] = useState({ text: '', failed: false });
  const [busy, setBusy] = useState(false);
  if (!vault) return null;
  const act = (work: Promise<void>, done: string) => {
    setBusy(true);
    work
      .then(
        () => setMessage({ text: done, failed: false }),
        (error: unknown) =>
          setMessage({ text: errorText(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  const form = (id: AiService['id'], title: string) => {
    const saved = services.find((one) => one.id === id);
    const values = (saved ?? {}) as Record<string, string | undefined>;
    return (
      <form
        // Shows what another device saved.
        key={`${id}:${JSON.stringify(saved ?? null)}`}
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          const entered = Object.fromEntries(
            [...new FormData(event.currentTarget)].flatMap(([name, value]) =>
              typeof value === 'string' && value.trim() ? [[name, value]] : [],
            ),
          );
          const service = aiServiceSchema.safeParse({
            // The saved key is not shown, so an empty field keeps it.
            ...(saved && { key: saved.key }),
            ...entered,
            id,
          });
          if (service.success)
            act(saveService(vault, service.data), t('serviceSaved'));
          else setMessage({ text: t('serviceInvalid'), failed: true });
        }}
      >
        <h3>{title}</h3>
        {saved && <p className="subtle">{t('serviceConnected')}</p>}
        <div className="form-grid">
          {FIELDS[id].map(({ name, label, secret }) => (
            <Field key={name} label={t(label)}>
              <input
                name={name}
                type={secret ? 'password' : 'text'}
                defaultValue={secret ? '' : values[name]}
                placeholder={secret && saved ? '••••••••' : undefined}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          ))}
        </div>
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy}>
            {t('serviceSave')}
          </button>
          {saved && id === 'privatemode' && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                act(
                  import('./privatemode').then(({ checkPrivatemode }) =>
                    checkPrivatemode(saved.key),
                  ),
                  t('serviceChecked'),
                )
              }
            >
              {t('serviceCheck')}
            </button>
          )}
          {saved && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(removeService(vault, id), '')}
            >
              {t('serviceRemove')}
            </button>
          )}
        </div>
      </form>
    );
  };
  return (
    <section className="panel" aria-label={t('servicesTitle')}>
      <h2>
        <KeyRound size={20} /> {t('servicesTitle')}
      </h2>
      <p>{t('servicesText')}</p>
      {form('kit', t('serviceKit'))}
      {form('privatemode', t('servicePrivatemode'))}
      {message.text && (
        <p
          className={`alert ${message.failed ? 'error' : 'success'}`}
          role={message.failed ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
