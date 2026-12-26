import { useEffect, useState, useSyncExternalStore } from 'react';
import { Mail, Send } from 'lucide-react';
import type { AssistantMail } from '../../../packages/domain/src/mail';
import type { Project } from '../../../packages/domain/src/model';
import { continueRoutine } from './daily-routines';
import { Fold } from './Fold';
import {
  fetchReplies,
  isStuck,
  MailFailure,
  mailList,
  MAILBOX_CHANGED,
  readMailbox,
  sendMail,
} from './mails';
import { usePrivateVault } from './PrivateVault';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, type T } from './ui';

/** Why it did not work, in words; the server's own ones behind it. */
export function mailError(error: unknown, t: T) {
  if (!(error instanceof MailFailure)) return errorText(error);
  const text = t(
    (
      {
        login: 'mailProblemLogin',
        recipient: 'mailProblemRecipient',
        refused: 'mailProblemRefused',
        connection: 'mailProblemConnection',
        unsure: 'mailProblemUnsure',
      } as const
    )[error.problem],
  );
  return error.detail ? `${text} (${error.detail})` : text;
}

/** Address the emails leave from; undefined while it is being read. */
export function useMailbox(vault: PrivateVaultController | null) {
  const [address, setAddress] = useState<string | null>();
  useEffect(() => {
    if (!vault) return;
    let alive = true;
    const load = () =>
      void readMailbox(vault).then(
        (mailbox) => {
          if (alive) setAddress(mailbox?.address ?? null);
        },
        () => {},
      );
    load();
    window.addEventListener(MAILBOX_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(MAILBOX_CHANGED, load);
    };
  }, [vault]);
  return address;
}

// The last look for answers failed; shown where emails wait for one.
let problem: unknown = null;
const watchers = new Set<() => void>();
const setProblem = (next: unknown) => {
  problem = next;
  watchers.forEach((watcher) => watcher());
};
const useProblem = () =>
  useSyncExternalStore(
    (watcher) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    () => problem,
  );
export async function lookForReplies(vault: PrivateVaultController) {
  try {
    const answered = await fetchReplies(vault);
    setProblem(null);
    return answered;
  } catch (error) {
    setProblem(error);
    throw error;
  }
}

const EVERY = 15 * 60_000;
/**
 * Looks for answers while the app is open. A session on a project's goal that
 * asked goes on with the answer by itself; in a chat the user decides.
 */
export function MailRunner({
  projects,
  today,
  t,
}: {
  projects: Project[];
  today: string;
  t: T;
}) {
  const { controller, assistantKey } = usePrivateVault();
  // Locked or signed out: nothing readable stays in memory.
  useEffect(() => () => edits.clear(), [controller]);
  useEffect(() => {
    if (!controller) return;
    let looked = 0;
    const stop = new AbortController();
    const work = async () => {
      const answered = await lookForReplies(controller);
      if (stop.signal.aborted || !answered.length) return;
      void notify(t('mailNotify'));
      if (!assistantKey) return;
      for (const id of new Set(answered.map(({ chatId }) => chatId))) {
        const project = projects.find(({ routines }) =>
          routines?.some((routine) => routine.id === id),
        );
        const routine = project?.routines?.find((entry) => entry.id === id);
        if (project && routine?.agent && routine.active)
          await continueRoutine({
            vault: controller,
            ...{ project, routine, today },
            assistant: { account: controller.account, key: assistantKey },
            signal: stop.signal,
          });
      }
    };
    const look = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - looked < EVERY - 1_000) return;
      looked = Date.now();
      // One tab is enough.
      const run = navigator.locks
        ? navigator.locks.request(
            `back-on-track:mail-replies:${controller.account}`,
            { ifAvailable: true },
            (lock) => (lock ? work() : undefined),
          )
        : work();
      void run.catch(() => {});
    };
    look();
    const timer = setInterval(look, EVERY);
    document.addEventListener('visibilitychange', look);
    return () => {
      stop.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
    // The projects are only looked up when an answer arrives.
  }, [controller, assistantKey, today]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

async function notify(body: string) {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  )
    return;
  const registration = await navigator.serviceWorker?.getRegistration();
  await registration?.showNotification('Back on Track', {
    body,
    tag: 'mail-reply',
    data: { url: '/#overview' },
    icon: '/icons/icon-192.png',
  });
}

/**
 * The assistant's emails: drafts to allow or refuse, and answers. In a chat
 * all emails of that chat, on the overview what needs the user.
 */
export function Mails({
  chatId,
  onContinue,
  t,
}: {
  chatId?: string;
  /** Goes on in this chat with an answer that arrived. */
  onContinue?: (message: string) => void;
  t: T;
}) {
  const controller = usePrivateVault().controller;
  const all = mailList.useList(controller);
  const address = useMailbox(controller);
  const failure = useProblem();
  if (!controller) return null;
  const waiting = all.some(({ status }) => status === 'sent');
  const shown = all.filter((mail) =>
    chatId
      ? mail.chatId === chatId && mail.status !== 'declined'
      : ['draft', 'sending', 'unsure'].includes(mail.status) ||
        mail.replies.some(({ readAt }) => !readAt),
  );
  const broken = failure !== null && waiting && (!chatId || shown.length > 0);
  if (!shown.length && !broken) return null;
  return (
    <section
      className="panel routine-results mails"
      aria-label={t('mailTitle')}
    >
      <div className="routine-results-head">
        <h2>
          <Mail size={18} /> {t('mailTitle')}
        </h2>
      </div>
      {broken && (
        <p className="routine-error">
          {t('mailNoReplies')} {mailError(failure, t)}
        </p>
      )}
      <ul>
        {shown.map((mail) => (
          <li key={mail.id} aria-label={mail.subject}>
            <Fold
              head={
                <div className="routine-run-head">
                  <strong>{mail.subject}</strong>
                  <small>
                    {[mail.organization || mail.to, mail.place]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </div>
              }
            >
              {mail.status !== 'sent' ? (
                <Draft mail={mail} vault={controller} address={address} t={t} />
              ) : (
                <Sent
                  mail={mail}
                  vault={controller}
                  onContinue={onContinue}
                  t={t}
                />
              )}
            </Fold>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Edit = Pick<AssistantMail, 'to' | 'subject' | 'body'>;
/**
 * What the user changed in drafts, by email. Kept outside the card: it may be
 * built anew at any time, and must never go back to the first text unnoticed.
 * Only in memory, and forgotten when the content is locked.
 */
const edits = new Map<string, Edit>();

function Draft({
  mail,
  vault,
  address,
  t,
}: {
  mail: AssistantMail;
  vault: PrivateVaultController;
  address: string | null | undefined;
  t: T;
}) {
  const [edit, setEdit] = useState<Edit>(
    () =>
      edits.get(mail.id) ?? {
        ...{ to: mail.to, subject: mail.subject, body: mail.body },
      },
  );
  const { to, subject, body } = edit;
  const change = (part: Partial<Edit>) => {
    const next = { ...edit, ...part };
    edits.set(mail.id, next);
    setEdit(next);
  };
  const [working, setBusy] = useState(false);
  const [error, setError] = useState('');
  const stuck = isStuck(mail);
  // Also while another tab sends it.
  const busy = working || (mail.status === 'sending' && !stuck);
  const act = (work: Promise<unknown>) => {
    setBusy(true);
    setError('');
    work
      .catch((failure: unknown) => setError(mailError(failure, t)))
      .finally(() => setBusy(false));
  };
  const settle = (status: 'declined' | 'sent') =>
    act(mailList.save(vault, [{ ...mail, status }]));
  const changed = to.trim() !== mail.to;
  const web = /^https?:\/\//.test(mail.origin);
  return (
    <div className="mail-draft">
      {mail.why && <p>{mail.why}</p>}
      {stuck && <p className="routine-error">{t('mailProblemUnsure')}</p>}
      <label className="field">
        <span>{t('mailTo')}</span>
        <input
          type="email"
          value={to}
          disabled={busy || stuck}
          onChange={(event) => change({ to: event.target.value })}
        />
      </label>
      {!changed && (
        <p className={mail.origin ? 'subtle' : 'routine-error'}>
          {web ? (
            <>
              {t('mailFoundOn')}{' '}
              <a href={mail.origin} target="_blank" rel="noreferrer">
                {new URL(mail.origin).hostname}
              </a>
            </>
          ) : (
            t(
              mail.origin === 'user'
                ? 'mailFromYou'
                : mail.origin === 'reply'
                  ? 'mailFromReply'
                  : 'mailUnknownAddress',
            )
          )}
        </p>
      )}
      <label className="field">
        <span>{t('mailSubject')}</span>
        <input
          value={subject}
          maxLength={200}
          disabled={busy || stuck}
          onChange={(event) => change({ subject: event.target.value })}
        />
      </label>
      <label className="field">
        <span>{t('mailText')}</span>
        <textarea
          rows={12}
          value={body}
          maxLength={6_000}
          disabled={busy || stuck}
          onChange={(event) => change({ body: event.target.value })}
        />
      </label>
      {address === null ? (
        <p>
          {t('mailNoMailbox')} <a href="#settings">{t('mailConnectLink')}</a>
        </p>
      ) : (
        address && (
          <p className="subtle">
            {t('mailFrom').replace('{address}', () => address)}
          </p>
        )
      )}
      {error && (
        <p role="alert" className="routine-error">
          {error}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={
            busy || !address || !to.trim() || !subject.trim() || !body.trim()
          }
          onClick={() => act(sendMail(vault, mail.id, { to, subject, body }))}
        >
          <Send size={15} />{' '}
          {t(busy ? 'mailSending' : stuck ? 'mailAgain' : 'mailAllow')}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => settle(stuck ? 'sent' : 'declined')}
        >
          {t(stuck ? 'mailWasSent' : 'mailDecline')}
        </button>
      </div>
    </div>
  );
}

function Sent({
  mail,
  vault,
  onContinue,
  t,
}: {
  mail: AssistantMail;
  vault: PrivateVaultController;
  onContinue?: (message: string) => void;
  t: T;
}) {
  const [error, setError] = useState('');
  const unread = mail.replies.some(({ readAt }) => !readAt);
  const read = () => {
    const readAt = new Date().toISOString();
    mailList
      .save(vault, [
        {
          ...mail,
          replies: mail.replies.map((reply) => ({
            ...reply,
            readAt: reply.readAt ?? readAt,
          })),
        },
      ])
      .catch((failure: unknown) => setError(errorText(failure)));
  };
  return (
    <>
      <p className="subtle">
        {t('mailSentTo')
          .replace('{address}', () => mail.to)
          .replace('{date}', new Date(mail.sentAt ?? '').toLocaleString())}
        {!mail.replies.length ? ` ${t('mailWaiting')}` : ''}
      </p>
      <details>
        <summary>{t('mailShowText')}</summary>
        <p className="mail-text">{mail.body}</p>
      </details>
      {mail.replies.map((reply) => (
        <article key={reply.id} className="mail-reply">
          <p>
            <strong>{reply.from}</strong>{' '}
            <small>{new Date(reply.at).toLocaleString()}</small>
          </p>
          <p className="mail-text">{reply.text || t('mailNoText')}</p>
          {reply.files.length > 0 && (
            <p className="subtle">
              {t('mailFiles')}: {reply.files.join(', ')}
            </p>
          )}
        </article>
      ))}
      {error && <p className="routine-error">{error}</p>}
      {unread && (
        <div className="button-row">
          {onContinue && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                read();
                onContinue(
                  t('mailContinueText').replace(
                    '{subject}',
                    () => mail.subject,
                  ),
                );
              }}
            >
              {t('mailContinue')}
            </button>
          )}
          <button type="button" className="secondary" onClick={read}>
            {t('mailRead')}
          </button>
        </div>
      )}
    </>
  );
}
