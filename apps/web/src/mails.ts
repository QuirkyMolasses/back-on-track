// The assistant's emails: proposed by the agent, stored in the encrypted
// vault, sent only by the user's click (sendMail is called from nowhere
// else), and answered into the chat or project that asked.
import { z } from 'zod';
import {
  MAIL,
  assistantMailSchema,
  mailboxSchema,
  mailForAgent,
  SIGNATURE,
  mailResultSchema,
  mentionsAddress,
  type AssistantMail,
  type Mailbox,
  type MailProblem,
  type MailRequest,
  type OfferedMail,
} from '../../../packages/domain/src/mail';
import { accountAccessToken } from './api-transport';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

export const mailList = vaultList(
  '/api/assistant/mails',
  'mails',
  assistantMailSchema,
  ({ status, sentAt, messageId }) =>
    status === 'draft' ? null : { status, sentAt, messageId },
);

const MAILBOX = '/api/assistant/mailbox';
export const MAILBOX_CHANGED = 'back-on-track:mailbox-changed';
export const readMailbox = async (
  vault: PrivateVaultController,
): Promise<Mailbox | null> =>
  z
    .object({ mailbox: mailboxSchema.nullable() })
    .parse(await vault.api(MAILBOX, 'GET')).mailbox;
export async function saveMailbox(
  vault: PrivateVaultController,
  mailbox: Mailbox | null,
) {
  if (mailbox) await vault.api(MAILBOX, 'PUT', mailbox);
  else await vault.api(MAILBOX, 'DELETE');
  window.dispatchEvent(new Event(MAILBOX_CHANGED));
}

export class MailFailure extends Error {
  constructor(
    public problem: MailProblem,
    public detail = '',
  ) {
    super(problem);
  }
}

async function request(vault: PrivateVaultController, body: MailRequest) {
  const token = await accountAccessToken(vault.account);
  let raw: unknown;
  let status = 0;
  try {
    const response = await fetch('/api/assistant/mail', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    });
    status = response.status;
    raw = await response.json();
  } catch {
    // Without an answer nobody knows how far it got.
  }
  const result = mailResultSchema.safeParse(raw);
  // 4xx: the app's own server refused before it contacted any mail server.
  if (!result.success)
    throw new MailFailure(
      body.action === 'send' && !(status >= 400 && status < 500)
        ? 'unsure'
        : 'connection',
    );
  if (!result.data.ok)
    throw new MailFailure(
      result.data.problem ?? 'refused',
      result.data.detail ?? '',
    );
  return result.data;
}
const login = ({ address, password, name, provider }: Mailbox) => ({
  ...{ address, password, name, provider },
});

/** Signs in to the mailbox and saves it when that worked. */
export async function connectMailbox(
  vault: PrivateVaultController,
  mailbox: Mailbox,
) {
  await request(vault, { action: 'check', mailbox: login(mailbox) });
  await saveMailbox(vault, mailbox);
}

/** What a chat is told; null: without it, it works as before. */
export const readMail = (
  vault: PrivateVaultController,
  scope: AssistantMail['scope'],
) =>
  Promise.all([mailList.read(vault), readMailbox(vault)])
    .then(([mails, mailbox]) => mailForAgent(mails, scope, mailbox))
    .catch(() => null);

type Seen = { url?: string; text: string }[];
/** Where the agent has the address from: '' when nobody can tell. */
export function addressOrigin(
  address: string,
  seen: { typed: string[]; pages: Seen; mails: AssistantMail[] },
) {
  if (seen.typed.some((text) => mentionsAddress(text, address))) return 'user';
  if (
    seen.mails.some(({ to, status, replies }) =>
      to.toLowerCase() === address.toLowerCase()
        ? status === 'sent'
        : replies.some(
            ({ from, text }) =>
              mentionsAddress(from, address) || mentionsAddress(text, address),
          ),
    )
  )
    return 'reply';
  return (
    seen.pages.find(({ text }) => mentionsAddress(text, address))?.url ?? ''
  ).slice(0, 2_000);
}

/** Stores what the agent proposed as drafts that wait for the user. */
export async function recordMails(
  vault: PrivateVaultController,
  offers: OfferedMail[],
  from: Pick<AssistantMail, 'scope' | 'chatId' | 'place'>,
  seen: { typed: string[]; pages: Seen },
) {
  if (!offers.length) return 0;
  const mails = await mailList.read(vault);
  const same = (text: string) => text.toLowerCase().replace(/\s+/g, ' ');
  const reachable = mails.filter(
    ({ scope }) => from.scope === 'personal' || scope === from.scope,
  );
  const signed = offers.some(({ body }) => body.includes(SIGNATURE))
    ? (await readMailbox(vault))?.name
    : undefined;
  const drafts = offers
    .map((offer) =>
      signed
        ? { ...offer, body: offer.body.replaceAll(SIGNATURE, () => signed) }
        : offer,
    )
    .slice(0, MAIL.offers)
    .filter(
      (offer) =>
        !reachable.some(
          (mail) =>
            same(mail.to) === same(offer.to) &&
            (same(mail.body) === same(offer.body) ||
              (mail.status === 'draft' &&
                same(mail.subject) === same(offer.subject))),
        ),
    )
    .map(({ after, ...offer }): AssistantMail => {
      const earlier = after
        ? reachable.find(({ id }) => id.startsWith(after.slice(0, 8)))
        : undefined;
      return {
        ...{ id: crypto.randomUUID(), ...offer, ...from },
        place: from.place.slice(0, 300),
        origin: addressOrigin(offer.to, { ...seen, mails: reachable }),
        status: 'draft',
        createdAt: new Date().toISOString(),
        ...{ sentAt: null, messageId: null, replies: [] },
        // The answers belong to the exchange, so offices see it as one.
        references: earlier?.messageId
          ? [
              ...earlier.references,
              earlier.messageId,
              ...earlier.replies
                .map(({ id }) => id)
                .filter((id) => /^<[^<>\s]+>$/.test(id)),
            ].slice(-20)
          : [],
      };
    });
  await mailList.save(vault, drafts);
  return drafts.length;
}

/** After this time without an answer, nobody is sending it any more. */
export const isStuck = ({ status, sentAt }: AssistantMail) =>
  status === 'unsure' ||
  (status === 'sending' && Date.now() - Date.parse(sentAt ?? '') > 120_000);

/**
 * Sends one email: only ever called when the user pressed the button below
 * exactly this text.
 */
export async function sendMail(
  vault: PrivateVaultController,
  id: string,
  edited: Pick<AssistantMail, 'to' | 'subject' | 'body'>,
) {
  const work = async () => {
    const [mailbox, stored] = await Promise.all([
      readMailbox(vault),
      mailList.read(vault),
    ]);
    if (!mailbox) throw new MailFailure('login');
    const mail = stored.find((entry) => entry.id === id);
    // Another tab or device was faster.
    if (!mail || (mail.status !== 'draft' && !isStuck(mail))) return;
    const text = edited.body.trim();
    const sending = assistantMailSchema.parse({
      ...mail,
      to: edited.to.trim(),
      subject: edited.subject.replace(/\s+/g, ' ').trim(),
      body: text,
      status: 'sending',
      sentAt: new Date().toISOString(),
      // The same for a second try, so mail programs see one email.
      messageId:
        mail.messageId ??
        `<${crypto.randomUUID()}@${mailbox.address.split('@')[1]}>`,
    });
    // Stored first: whatever happens now, it is never sent unnoticed.
    await mailList.save(vault, [sending]);
    try {
      await request(vault, {
        action: 'send',
        mailbox: login(mailbox),
        ...{ to: sending.to, subject: sending.subject, text },
        messageId: sending.messageId!,
        references: sending.references,
      });
    } catch (error) {
      const unsure =
        !(error instanceof MailFailure) || error.problem === 'unsure';
      await mailList.save(vault, [
        {
          ...sending,
          ...(unsure || mail.status !== 'draft'
            ? { status: 'unsure' as const }
            : { status: 'draft' as const, sentAt: null, messageId: null }),
        },
      ]);
      throw error;
    }
    await mailList.save(vault, [{ ...sending, status: 'sent' }]);
  };
  return navigator.locks
    ? navigator.locks.request(`back-on-track:mail:${id}`, work)
    : work();
}

/** The readable part of an email; its quoted original stays out. */
export async function readableMail(raw: Uint8Array) {
  const { default: PostalMime } = await import('postal-mime');
  const email = await PostalMime.parse(raw);
  let text = email.text ?? '';
  if (!text.trim() && email.html) {
    // Parsed without running or loading anything in it.
    const page = new DOMParser().parseFromString(
      email.html.replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^>]*>/gi, '\n$&'),
      'text/html',
    );
    page.querySelectorAll('style, script, head').forEach((node) => {
      node.remove();
    });
    text = page.body.textContent ?? '';
  }
  const lines = text.replace(/\r/g, '').split('\n');
  while (lines.length && /^\s*(>.*)?$/.test(lines.at(-1)!)) lines.pop();
  return {
    subject: (email.subject ?? '').slice(0, 300),
    text: lines
      .join('\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAIL.reply),
    files: email.attachments
      .flatMap(({ filename }) => (filename ? [filename.slice(0, 200)] : []))
      .slice(0, 20),
  };
}

/** Fetches answers to the emails sent; returns the emails that got one. */
export async function fetchReplies(vault: PrivateVaultController) {
  const mailbox = await readMailbox(vault);
  if (!mailbox) return [];
  const oldest = new Date(Date.now() - MAIL.days * 86_400_000).toISOString();
  const waitingFor = (mails: AssistantMail[]) =>
    mails
      .filter(
        ({ messageId, sentAt, status }) =>
          messageId && sentAt && sentAt > oldest && status !== 'draft',
      )
      .sort((a, b) => a.sentAt!.localeCompare(b.sentAt!));
  const answered = new Map<string, AssistantMail>();
  for (let round = 0; round < 5; round++) {
    const mails = waitingFor(await mailList.read(vault));
    if (!mails.length) break;
    const { replies = [], more } = await request(vault, {
      action: 'replies',
      mailbox: login(mailbox),
      since: mails[0]!.sentAt!,
      waiting: mails.map(({ messageId, to }) => ({
        ...{ messageId: messageId!, to },
      })),
      known: mails
        .flatMap(({ replies }) => replies.map(({ id }) => id))
        .slice(-2_000),
    });
    const changed = new Map<string, AssistantMail>();
    for (const { messageId, id, from, at, raw } of replies) {
      const mail = mails.find((entry) => entry.messageId === messageId);
      // Older than the email it would answer: something else.
      if (!mail || at < mail.sentAt!.slice(0, 10)) continue;
      const current = changed.get(mail.id) ?? mail;
      const read = await readableMail(
        Uint8Array.from(atob(raw), (char) => char.charCodeAt(0)),
      ).catch(() => ({ subject: '', text: '', files: [] }));
      changed.set(mail.id, {
        ...current,
        // An answer proves that it was sent.
        status: 'sent',
        replies: [
          ...current.replies,
          { id, from, at, readAt: null, ...read },
        ].slice(-MAIL.replies),
      });
    }
    if (!changed.size) break;
    await mailList.save(vault, [...changed.values()]);
    for (const mail of changed.values()) answered.set(mail.id, mail);
    if (!more) break;
  }
  return [...answered.values()];
}
