import { useState, useSyncExternalStore } from 'react';
import { KeyRound } from 'lucide-react';
import {
  aiServiceSchema,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  checkOwn,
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
  own: [
    { name: 'name', label: 'serviceName' },
    { name: 'url', label: 'serviceUrl' },
    { name: 'key', label: 'serviceKey', secret: true },
    { name: 'models', label: 'serviceModels' },
  ],
};

/** The keys with which this account's devices reach the AI services. */
export function AiServiceSettings({ t }: { t: T }) {
  const vault = usePrivateVault().controller;
  const services = useSyncExternalStore(onServices, servicesNow);
  const [message, setMessage] = useState({ text: '', failed: false });
  const [busy, setBusy] = useState(false);
  if (!vault) return null;
  const act = (work: Promise<string | void>, done = '') => {
    setBusy(true);
    work
      .then(
        (said) => setMessage({ text: said ?? done, failed: false }),
        (error: unknown) =>
          setMessage({ text: errorText(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  /** Each service in its own way; what to tell the user. */
  const check = async (saved: AiService) => {
    if (saved.id === 'privatemode') {
      const { checkPrivatemode } = await import('./privatemode');
      await checkPrivatemode(saved.key);
      return t('serviceChecked');
    }
    const { ids, missing } = await checkOwn(vault.account);
    return [
      t('serviceAnswers'),
      missing.length && `${t('serviceMissing')} ${missing.join(', ')}.`,
      missing.length && `${t('serviceHas')} ${ids.slice(0, 40).join(', ')}`,
    ]
      .filter(Boolean)
      .join(' ');
  };
  const form = (id: AiService['id'], title: string, text?: string) => {
    const saved = services.find((one) => one.id === id);
    const values = (saved ?? {}) as Record<string, unknown>;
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
          const { models, photos, ...rest } = entered as Record<string, string>;
          // The saved key is not shown, so an empty field keeps it, but never
          // for another address.
          const keep =
            saved &&
            (saved.id !== 'own' ||
              URL.parse(saved.url)?.origin ===
                URL.parse(rest.url ?? '')?.origin);
          const service = aiServiceSchema.safeParse({
            ...(keep && { key: saved.key }),
            ...rest,
            ...(models && {
              models: [...new Set(models.split(/[\s,;]+/).filter(Boolean))],
            }),
            ...(photos && { photos: true }),
            id,
          });
          if (service.success)
            act(saveService(vault, service.data), t('serviceSaved'));
          else setMessage({ text: t('serviceInvalid'), failed: true });
        }}
      >
        <h3>{title}</h3>
        {text && <p className="subtle">{text}</p>}
        {saved && <p className="subtle">{t('serviceConnected')}</p>}
        <div className="form-grid">
          {FIELDS[id].map(({ name, label, secret }) => (
            <Field key={name} label={t(label)}>
              <input
                name={name}
                type={secret ? 'password' : 'text'}
                defaultValue={
                  secret ? '' : [values[name] ?? ''].flat().join(', ')
                }
                placeholder={secret && saved ? '••••••••' : undefined}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          ))}
        </div>
        {id === 'own' && (
          <label className="checkbox-label">
            <input
              type="checkbox"
              name="photos"
              defaultChecked={values.photos === true}
            />
            {t('servicePhotos')}
          </label>
        )}
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy}>
            {t('serviceSave')}
          </button>
          {saved && id !== 'kit' && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(check(saved))}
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
      {form('own', t('serviceOwn'), t('serviceOwnText'))}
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
