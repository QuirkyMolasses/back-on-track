import { useState, useSyncExternalStore } from 'react';
import { KeyRound } from 'lucide-react';
import {
  aiServiceSchema,
  type AiService,
  type OwnService,
} from '../../../packages/domain/src/ai-connection';
import {
  loadOwnModels,
  onServices,
  removeService,
  saveService,
  servicesNow,
} from './ai-services';
import { OwnModels } from './OwnModels';
import { isExternal } from '../../../packages/domain/src/chat-models';
import { isPrivatemode } from '../../../packages/domain/src/own-models';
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
  /** Shown beside the button that was pressed. */
  const [message, setMessage] = useState<{
    id: AiService['id'];
    text: string;
    failed?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!vault) return null;
  const act = (id: AiService['id'], work: Promise<string | void>) => {
    setBusy(true);
    setMessage({ id, text: t('serviceBusy') });
    work
      .then(
        (text) => setMessage(text ? { id, text } : null),
        (error: unknown) =>
          setMessage({ id, text: errorText(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  /** Loads its models; what to tell the user. */
  const sync = async (service: OwnService) => {
    let checked = '';
    if (isPrivatemode(service)) {
      const { checkPrivatemode } = await import('./privatemode');
      await checkPrivatemode(service.key);
      checked = t('serviceChecked');
    }
    const count = await loadOwnModels(vault.account);
    return [
      count === null
        ? t('ownModelsNone')
        : fill(t('ownModelsFound'), { count }),
      checked,
    ]
      .filter(Boolean)
      .join(' ');
  };
  /** Its models are loaded at once; without them the key is saved all the same. */
  const save = async (service: AiService) => {
    await saveService(vault, service);
    if (service.id !== 'own') return t('serviceSaved');
    try {
      return `${t('serviceSaved')} ${await sync(service)}`;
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
              name: isPrivatemode({ url: rest.url ?? '' })
                ? 'Privatemode'
                : URL.parse(rest.url ?? '')?.hostname.slice(0, 60),
              models: [
                ...new Set((models ?? '').split(/[\s,;]+/).filter(Boolean)),
              ],
            }),
            ...rest,
            ...(photos && { photos: true }),
            id,
          });
          const external =
            service.data?.id === 'kit' &&
            [service.data.model, service.data.chatModel].find(
              (model) => model && isExternal(model),
            );
          if (external)
            setMessage({
              id,
              text: fill(t('serviceExternal'), { model: external }),
              failed: true,
            });
          else if (service.success) act(id, save(service.data));
          else setMessage({ id, text: t('serviceInvalid'), failed: true });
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
        {saved?.id === 'own' && (
          <OwnModels
            service={saved}
            account={vault.account}
            locale={locale}
            onError={(error) =>
              setMessage({ id, text: errorText(error), failed: true })
            }
            t={t}
          />
        )}
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy}>
            {t('serviceSave')}
          </button>
          {saved?.id === 'own' && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(id, sync(saved))}
            >
              {t('ownModelsSync')}
            </button>
          )}
          {saved && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => act(id, removeService(vault, id))}
            >
              {t('serviceRemove')}
            </button>
          )}
        </div>
        {message?.id === id && (
          <p
            className={`alert ${message.failed ? 'error' : 'success'}`}
            role={message.failed ? 'alert' : 'status'}
          >
            {message.text}
          </p>
        )}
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
      {form('own', t('serviceOwn'), t('serviceOwnText'))}
    </section>
  );
}
