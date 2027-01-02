import { useState } from 'react';
import { Mail } from 'lucide-react';
import {
  MAIL_PROVIDERS,
  mailboxSchema,
  providerOf,
  type MailProvider,
} from '../../../packages/domain/src/mail';
import { connectMailbox, MailFailure, saveMailbox } from './mails';
import { lookForReplies, mailError, useMailbox } from './Mails';
import { usePrivateVault } from './PrivateVault';
import { Field, type T } from './ui';

/** The assistant's own mailbox, for questions to offices. */
export function MailboxSettings({ t }: { t: T }) {
  const vault = usePrivateVault().controller;
  const connected = useMailbox(vault);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [chosen, setChosen] = useState<MailProvider | ''>('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ text: '', failed: false });
  if (!vault || connected === undefined) return null;
  const provider = chosen || providerOf(address);
  const act = (work: () => Promise<string>) => {
    setBusy(true);
    setMessage({ text: '', failed: false });
    work()
      .then(
        (text) => setMessage({ text, failed: false }),
        (error: unknown) =>
          setMessage({ text: mailError(error, t), failed: true }),
      )
      .finally(() => setBusy(false));
  };
  const connect = () => {
    const mailbox = mailboxSchema.safeParse({
      ...{ id: 'mailbox', address, name, provider },
      // Google shows app passwords in groups of four.
      password: provider === 'gmail' ? password.replace(/\s/g, '') : password,
    });
    if (!mailbox.success) {
      setMessage({ text: t('mailboxIncomplete'), failed: true });
      return;
    }
    act(async () => {
      await connectMailbox(vault, mailbox.data).catch((error: unknown) => {
        if (
          provider === 'gmail' &&
          error instanceof MailFailure &&
          error.problem === 'login'
        )
          throw new Error(`${t('mailboxGoogleRefused')} (${error.detail})`);
        throw error;
      });
      setPassword('');
      setVisible(false);
      return t('mailboxConnected');
    });
  };
  return (
    <section className="panel" aria-label={t('mailboxTitle')}>
      <h2>
        <Mail size={20} /> {t('mailboxTitle')}
      </h2>
      <p>{t('mailboxText')}</p>
      {connected ? (
        <>
          <p className="signed-in">{connected}</p>
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  const { length } = await lookForReplies(vault);
                  return t(length ? 'mailNotify' : 'mailboxNothing');
                })
              }
            >
              {t('mailboxCheck')}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await saveMailbox(vault, null);
                  return t('mailboxRemoved');
                })
              }
            >
              {t('mailboxRemove')}
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            connect();
          }}
        >
          <div className="form-grid">
            <Field label={t('mailboxName')}>
              <input
                value={name}
                maxLength={100}
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field label={t('mailboxAddress')}>
              <input
                type="email"
                value={address}
                autoComplete="off"
                onChange={(event) => setAddress(event.target.value)}
              />
            </Field>
            <Field label={t('mailboxProvider')}>
              <select
                value={provider ?? ''}
                onChange={(event) =>
                  setChosen(event.target.value as MailProvider | '')
                }
              >
                <option value="">–</option>
                {Object.entries(MAIL_PROVIDERS).map(([key, { name }]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('mailboxPassword')}>
              <input
                type={visible ? 'text' : 'password'}
                value={password}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
          </div>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={visible}
              onChange={(event) => setVisible(event.target.checked)}
            />
            {t('mailboxShowPassword')}
          </label>
          <p className="subtle">
            {t('mailboxHint')} {provider === 'gmail' && t('mailboxGoogleSteps')}{' '}
            {provider === 'gmail' && (
              <a
                href="https://myaccount.google.com/apppasswords"
                target="_blank"
                rel="noreferrer"
              >
                {t('mailboxGoogle')}
              </a>
            )}
          </p>
          <button type="submit" className="primary" disabled={busy}>
            {t(busy ? 'mailboxConnecting' : 'mailboxConnect')}
          </button>
        </form>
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
