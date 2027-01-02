import { useState } from 'react';
import { ExternalLink, FileText } from 'lucide-react';
import {
  CANVA,
  designIn,
  designUrl,
  documentTemplateSchema,
  isShortLink,
  type DocumentTemplate,
} from '../../../packages/domain/src/canva';
import { canvaProblem } from './application-runner';
import {
  canvaOf,
  connectCanva,
  connectionList,
  disconnectCanva,
  removeTemplate,
  templateList,
} from './canva';
import { usePrivateVault } from './PrivateVault';
import { Field, fill, formData, str, type T } from './ui';

const USES = {
  cv: 'canvaUseCv',
  letter: 'canvaUseLetter',
  other: 'canvaUseOther',
} as const;

/** What the assistant is to do with a design. */
function Purpose({ template, t }: { template?: DocumentTemplate; t: T }) {
  return (
    <>
      <div className="form-grid">
        <Field label={t('canvaName')}>
          <input
            name="name"
            maxLength={100}
            required={Boolean(template)}
            defaultValue={template?.name}
          />
        </Field>
        <Field label={t('canvaUse')}>
          <select name="use" defaultValue={template?.use ?? 'cv'}>
            {Object.entries(USES).map(([use, label]) => (
              <option key={use} value={use}>
                {t(label)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={t('canvaAbout')}>
        <textarea
          name="about"
          rows={2}
          maxLength={2_000}
          placeholder={t('canvaAboutHint')}
          defaultValue={template?.about}
        />
      </Field>
    </>
  );
}

/** The user's designs at Canva from which documents are made. */
export function CanvaSettings({ t }: { t: T }) {
  const vault = usePrivateVault().controller;
  const [connection] = connectionList.useList(vault);
  const templates = templateList.useList(vault);
  /** Until the vault's news arrive. */
  const [gone, setGone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: '', failed: false });
  if (!vault) return null;
  const connected = connection && !gone.includes(connection.connectedAt);
  const shown = templates.filter(({ id }) => !gone.includes(id));
  const act = (work: () => Promise<string>) => {
    setBusy(true);
    setMessage({ text: '', failed: false });
    work()
      .then(
        (text) => setMessage({ text, failed: false }),
        (error: unknown) =>
          setMessage({ text: canvaProblem(error, t), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  const purpose = (data: FormData) => ({
    use: str(data, 'use'),
    about: str(data, 'about'),
  });
  const add = (form: HTMLFormElement, data: FormData) =>
    act(async () => {
      const canva = canvaOf(vault);
      const link = str(data, 'link').trim();
      const design = isShortLink(link)
        ? (await canva({ do: 'find', link })).design
        : designIn(link);
      if (!design) throw new Error(t('canvaLinkWrong'));
      // Also shows that the design can be reached.
      const { title } = await canva({ do: 'title', design });
      const template = documentTemplateSchema.parse({
        ...{ id: crypto.randomUUID(), design, ...purpose(data) },
        name: (str(data, 'name').trim() || title || design).slice(0, 100),
        addedAt: new Date().toISOString(),
      });
      await templateList.save(vault, [template]);
      form.reset();
      return fill(t('canvaAdded'), { name: template.name });
    });
  return (
    <section className="panel" aria-label={t('canvaTitle')}>
      <h2>
        <FileText size={20} /> {t('canvaTitle')}
      </h2>
      <p>{t('canvaText')}</p>
      {connected ? (
        <>
          <p className="signed-in">{t('canvaConnected')}</p>
          {shown.map((template) => (
            <details key={template.id}>
              <summary>
                {template.name} · {t(USES[template.use])}
              </summary>
              <form
                aria-label={template.name}
                onSubmit={(event) => {
                  const data = formData(event);
                  act(async () => {
                    await templateList.save(vault, [
                      documentTemplateSchema.parse({
                        ...{ ...template, ...purpose(data) },
                        name: str(data, 'name'),
                      }),
                    ]);
                    return t('canvaSaved');
                  });
                }}
              >
                <Purpose template={template} t={t} />
                <div className="button-row">
                  <button type="submit" className="secondary" disabled={busy}>
                    {t('canvaSave')}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        await removeTemplate(vault, template.id);
                        setGone((ids) => [...ids, template.id]);
                        return '';
                      })
                    }
                  >
                    {t('canvaRemove')}
                  </button>
                  <a
                    href={designUrl(template.design)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('canvaOpen')} <ExternalLink size={13} />
                  </a>
                </div>
              </form>
            </details>
          ))}
          {shown.length < CANVA.templates && (
            <form
              aria-label={t('canvaAdd')}
              onSubmit={(event) => {
                const form = event.currentTarget;
                add(form, formData(event));
              }}
            >
              <Field label={t('canvaLink')}>
                <input
                  name="link"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://www.canva.com/design/D…/edit"
                />
              </Field>
              <Purpose t={t} />
              <button type="submit" className="primary" disabled={busy}>
                {t('canvaAdd')}
              </button>
            </form>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              act(async () => {
                await disconnectCanva(vault);
                setGone((ids) => [...ids, connection.connectedAt]);
                return t('canvaDisconnected');
              })
            }
          >
            {t('canvaDisconnect')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            act(async () => {
              await connectCanva(vault);
              return '';
            })
          }
        >
          {t(busy ? 'canvaConnecting' : 'canvaConnect')}
        </button>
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
