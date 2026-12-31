import { useState, useSyncExternalStore } from 'react';
import { KeyRound } from 'lucide-react';
import {
  aiServiceSchema,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  loadOwnModels,
  onServices,
  ownService,
  removeService,
  saveService,
  servicesNow,
} from './ai-services';
import { OwnModels } from './OwnModels';
import { usePrivateVault } from './PrivateVault';
import type { MessageKey } from './i18n';
import { errorText, Field, fill, type T } from './ui';

type FieldRow = {
  name: string;
  label: MessageKey;
  secret?: true;
  /** Folded away, as it is rarely needed. */
  more?: true;
};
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
    { name: 'url', label: 'serviceUrl' },
    { name: 'key', label: 'serviceKey', secret: true },
    { name: 'name', label: 'serviceName', more: true },
    { name: 'models', label: 'serviceModels', more: true },
  ],
};

/** The keys with which this account's devices reach the AI services. */
export function AiServiceSettings({ t, locale }: { t: T; locale: string }) {
  const vault = usePrivateVault().controller;
  const services = useSyncExternalStore(onServices, servicesNow);
  const [message, setMessage] = useState({ text: '', failed: false });
  const [busy, setBusy] = useState(false);
  if (!vault) return null;
  const own = ownService(services);
  const failed = (error: unknown) =>
    setMessage({ text: errorText(error), failed: true });
  const act = (work: Promise<string | void>) => {
    setBusy(true);
    work
      .then((said) => setMessage({ text: said ?? '', failed: false }), failed)
      .finally(() => setBusy(false));
  };
  /** Each service in its own way; what to tell the user. */
  const check = async (saved: AiService) => {
    if (saved.id === 'privatemode') {
      const { checkPrivatemode } = await import('./privatemode');
      await checkPrivatemode(saved.key);
      return t('serviceChecked');
    }
    const count = await loadOwnModels(vault.account);
    return count === null
      ? t('ownModelsNone')
      : fill(t('ownModelsFound'), { count });
  };
  /** Its models are loaded at once; without them the key is saved all the same. */
  const save = async (service: AiService) => {
    await saveService(vault, service);
    if (service.id !== 'own') return t('serviceSaved');
    try {
      return `${t('serviceSaved')} ${await check(service)}`;
    } catch (error) {
      throw new Error(`${t('serviceSaved')} ${errorText(error)}`);
    }
  };
  const form = (id: AiService['id'], title: string, text?: string) => {
    const saved = services.find((one) => one.id === id);
    // The loaded models change by themselves and are no part of the form.
    const listed = saved?.id === 'own' && saved.listed;
    const values: Record<string, unknown> = {
      ...{ ...saved, listed: undefined, off: undefined },
    };
    const fields = (more?: true) => (
      <div className="form-grid">
        {FIELDS[id]
          .filter((field) => field.more === more)
          .map(({ name, label, secret }) => (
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
    );
    return (
      <form
        // Shows what another device saved.
        key={`${id}:${JSON.stringify(values)}`}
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
            ...(id === 'own' && {
              name: URL.parse(rest.url ?? '')?.hostname.slice(0, 60),
              models: [
                ...new Set((models ?? '').split(/[\s,;]+/).filter(Boolean)),
              ],
            }),
            ...rest,
            ...(photos && { photos: true }),
            id,
          });
          if (service.success) act(save(service.data));
          else setMessage({ text: t('serviceInvalid'), failed: true });
        }}
      >
        <h3>{title}</h3>
        {text && <p className="subtle">{text}</p>}
        {saved && <p className="subtle">{t('serviceConnected')}</p>}
        {fields()}
        {id === 'own' && (
          // Open where names have to be typed.
          <details open={!!saved && !listed}>
            <summary>{t('serviceMore')}</summary>
            <p className="subtle">{t('serviceMoreText')}</p>
            {fields(true)}
            <label className="checkbox-label">
              <input
                type="checkbox"
                name="photos"
                defaultChecked={values.photos === true}
              />
              {t('servicePhotos')}
            </label>
          </details>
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
              {t(id === 'own' ? 'ownModelsSync' : 'serviceCheck')}
            </button>
          )}
          {saved && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(removeService(vault, id))}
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
      {own && (
        <OwnModels
          service={own}
          account={vault.account}
          locale={locale}
          onError={failed}
          t={t}
        />
      )}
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
