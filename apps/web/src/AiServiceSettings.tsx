// The APIs the user entered, as many as they like: an address and a key each.
import { useState, useSyncExternalStore } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import {
  aiServiceSchema,
  KIT_NAME,
  newServiceId,
  type AiService,
} from '../../../packages/domain/src/ai-connection';
import {
  loadModels,
  onServices,
  removeService,
  saveService,
  servicesNow,
} from './ai-services';
import { OwnModels } from './OwnModels';
import { passedOn } from '../../../packages/domain/src/fair-use';
import {
  isKit,
  isPrivatemode,
  PRIVATEMODE_URL,
} from '../../../packages/domain/src/own-models';
import { usePrivateVault } from './PrivateVault';
import type { PrivateVaultController } from './private-vault-controller';
import type { MessageKey } from './i18n';
import { errorText, Field, fill, type T } from './ui';

type FieldRow = {
  name: string;
  label: MessageKey;
  secret?: true;
  /** Folded away, as it is rarely needed. */
  more?: true;
};
const FIELDS: FieldRow[] = [
  { name: 'url', label: 'serviceUrl' },
  { name: 'key', label: 'serviceKey', secret: true },
  { name: 'name', label: 'serviceName', more: true },
  { name: 'models', label: 'serviceModels', more: true },
  { name: 'transcriptionModel', label: 'serviceTranscription', more: true },
  { name: 'speechModel', label: 'serviceSpeech', more: true },
  { name: 'speechVoice', label: 'serviceVoice', more: true },
];
/** Offered while an address is typed. */
const KNOWN = [
  { name: KIT_NAME, url: 'https://ki-toolbox.scc.kit.edu/api/v1' },
  { name: 'Privatemode', url: PRIVATEMODE_URL },
];
const origin = (url = '') => URL.parse(url)?.origin;

/** What was entered, as it is saved; a text says why it cannot be. */
function read(
  form: HTMLFormElement,
  saved: AiService | undefined,
  services: AiService[],
  t: T,
): AiService | string {
  const entered = Object.fromEntries(
    [...new FormData(form)].flatMap(([name, value]) =>
      typeof value === 'string' && value.trim() ? [[name, value.trim()]] : [],
    ),
  );
  const { models = '', photos, name, ...rest } = entered;
  const others = services.filter(({ id }) => id !== saved?.id);
  const url = rest.url ?? '';
  const kit = isKit({ id: newServiceId(url, []) });
  if (kit && others.some(isKit)) return t('serviceTwice');
  const wanted = (
    name ??
    (kit
      ? KIT_NAME
      : isPrivatemode({ url })
        ? 'Privatemode'
        : (URL.parse(url)?.hostname ?? ''))
  ).slice(0, 55);
  // Above a chat they are told apart by their names.
  let called = wanted;
  for (let index = 2; others.some((one) => one.name === called); index++)
    called = `${wanted} ${index}`;
  const service = aiServiceSchema.safeParse({
    // The saved key is not shown, so an empty field keeps it, but never for
    // another address.
    ...(saved && origin(saved.url) === origin(url) && { key: saved.key }),
    ...rest,
    ...(photos && { photos: true }),
    models: [...new Set(models.split(/[\s,;]+/).filter(Boolean))],
    name: called,
    id:
      saved && kit === isKit(saved)
        ? saved.id
        : newServiceId(
            url,
            services.map(({ id }) => id),
          ),
  }).data;
  if (!service) return t('serviceInvalid');
  const external = kit && service.models.find(passedOn);
  return external ? fill(t('serviceExternal'), { model: external }) : service;
}

/** Loads its models; what to tell the user. */
async function sync(vault: PrivateVaultController, service: AiService, t: T) {
  let checked = '';
  if (isPrivatemode(service)) {
    const { checkPrivatemode } = await import('./privatemode');
    await checkPrivatemode(service.key);
    checked = t('serviceChecked');
  }
  const count = await loadModels(vault.account, service.id);
  return [
    count === null ? t('ownModelsNone') : fill(t('ownModelsFound'), { count }),
    checked,
  ]
    .filter(Boolean)
    .join(' ');
}

/** The form that adds one. */
const NEW = 'new';

/** The keys with which this account's devices reach the AI services. */
export function AiServiceSettings({ t, locale }: { t: T; locale: string }) {
  const vault = usePrivateVault().controller;
  const services = useSyncExternalStore(onServices, servicesNow);
  /** Shown beside the button that was pressed. */
  const [message, setMessage] = useState<{
    at: string;
    text: string;
    failed?: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!vault) return null;
  const act = (
    at: string,
    work: (moved: (to: string) => void) => Promise<string | void>,
  ) => {
    let place = at;
    setBusy(true);
    setMessage({ at, text: t('serviceBusy') });
    work((to) => {
      place = to;
      setMessage({ at: to, text: t('serviceBusy') });
    })
      .then(
        (text) => setMessage(text ? { at: place, text } : null),
        (error: unknown) =>
          setMessage({ at: place, text: errorText(error), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  /** Its models are loaded at once; without them the key is saved all the same. */
  const save = (service: AiService, saved?: AiService) =>
    act(saved?.id ?? NEW, async (moved) => {
      await saveService(vault, service);
      moved(service.id);
      if (!saved) setAdding(false);
      // Its address now is KIT's, or no longer.
      else if (saved.id !== service.id) await removeService(vault, saved.id);
      try {
        return `${t('serviceSaved')} ${await sync(vault, service, t)}`;
      } catch (error) {
        throw new Error(`${t('serviceSaved')} ${errorText(error)}`);
      }
    });
  const form = (saved?: AiService) => {
    const at = saved?.id ?? NEW;
    // The loaded models change by themselves and are no part of the form.
    const values: Record<string, unknown> = {
      ...{ ...saved, listed: undefined, off: undefined },
    };
    const fields = (more?: true) => (
      <div className="form-grid">
        {FIELDS.filter((field) => field.more === more).map(
          ({ name, label, secret }) => (
            <Field key={name} label={t(label)}>
              <input
                name={name}
                type={secret ? 'password' : 'text'}
                list={name === 'url' ? 'known-services' : undefined}
                defaultValue={
                  secret ? '' : [values[name] ?? ''].flat().join(', ')
                }
                placeholder={secret && saved ? '••••••••' : undefined}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
              />
            </Field>
          ),
        )}
      </div>
    );
    return (
      <form
        // Shows what another device saved.
        key={`${at}:${JSON.stringify(values)}`}
        aria-label={saved?.name ?? t('serviceAdd')}
        onSubmit={(event) => {
          event.preventDefault();
          const service = read(event.currentTarget, saved, services, t);
          if (typeof service === 'string')
            setMessage({ at, text: service, failed: true });
          else save(service, saved);
        }}
      >
        {saved ? (
          <p className="subtle">
            {t('serviceConnected')}
            {isKit(saved) && ` ${t('serviceKitText')}`}
          </p>
        ) : (
          <>
            <h3>{t('serviceAdd')}</h3>
            <p className="subtle">{t('serviceAddText')}</p>
          </>
        )}
        {fields()}
        {/* Open where names have to be typed. */}
        <details open={!!saved && !saved.listed && !isKit(saved)}>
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
        {saved && (
          <OwnModels
            service={saved}
            account={vault.account}
            locale={locale}
            onError={(error) =>
              setMessage({ at, text: errorText(error), failed: true })
            }
            t={t}
          />
        )}
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy}>
            {t('serviceSave')}
          </button>
          {saved && (
            <>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => act(at, () => sync(vault, saved, t))}
              >
                {t('ownModelsSync')}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => act(at, () => removeService(vault, saved.id))}
              >
                {t('serviceRemove')}
              </button>
            </>
          )}
          {!saved && services.length > 0 && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setAdding(false)}
            >
              {t('cancel')}
            </button>
          )}
        </div>
        {message?.at === at && (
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
      <datalist id="known-services">
        {KNOWN.map(({ name, url }) => (
          <option key={url} value={url} label={name} />
        ))}
      </datalist>
      {services.map((service) => (
        <details
          key={service.id}
          className="ai-service"
          open={services.length === 1 || message?.at === service.id}
        >
          <summary>
            {service.name} <small>{URL.parse(service.url)?.host}</small>
          </summary>
          {form(service)}
        </details>
      ))}
      {adding || !services.length ? (
        form()
      ) : (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            setMessage(null);
            setAdding(true);
          }}
        >
          <Plus size={16} /> {t('serviceAdd')}
        </button>
      )}
    </section>
  );
}
