// Sends an email the user allowed and fetches the answers, over SMTP and
// IMAP. The mailbox password comes with each request from the browser, where
// it is stored encrypted; nothing of a request is stored or logged here.
import {
  MAIL,
  MAIL_PROVIDERS,
  providerOf,
  type Mailbox,
  type MailProblem,
  type MailRequest,
  type MailResult,
} from '../../../packages/domain/src/mail';

type Socket = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close(): Promise<void>;
};
export type Connect = (hostname: string, port: number) => Promise<Socket>;
type Login = Omit<Mailbox, 'id'>;

const connectTls: Connect = async (hostname, port) => {
  const { connect } = await import('cloudflare:sockets');
  return connect(
    { hostname, port },
    { secureTransport: 'on', allowHalfOpen: false },
  );
};

class MailError extends Error {
  constructor(
    public problem: MailProblem,
    detail = '',
  ) {
    super(
      detail
        .replace(/[\p{Cc}]+/gu, ' ')
        .trim()
        .slice(0, 300),
    );
  }
}

const TIMEOUT = 20_000;
/** Lines and counted bytes over a socket, one character per byte. */
class Wire {
  private buffer = '';
  private reader;
  private writer;
  constructor(private socket: Socket) {
    this.reader = socket.readable.getReader();
    this.writer = socket.writable.getWriter();
  }
  private async within<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT);
        }),
      ]);
    } catch (error) {
      throw new MailError(
        'connection',
        error instanceof Error ? error.message : '',
      );
    } finally {
      clearTimeout(timer);
    }
  }
  private async more() {
    const { value, done } = await this.within(this.reader.read());
    if (done) throw new MailError('connection', 'closed');
    for (let at = 0; at < value.length; at += 8_192)
      this.buffer += String.fromCharCode(...value.subarray(at, at + 8_192));
  }
  async line() {
    let end;
    while ((end = this.buffer.indexOf('\r\n')) < 0) {
      if (this.buffer.length > 1_000_000) throw new MailError('refused');
      await this.more();
    }
    const line = this.buffer.slice(0, end);
    this.buffer = this.buffer.slice(end + 2);
    return line;
  }
  async bytes(count: number) {
    if (count > 2 * MAIL.raw) throw new MailError('refused');
    while (this.buffer.length < count) await this.more();
    const bytes = this.buffer.slice(0, count);
    this.buffer = this.buffer.slice(count);
    return bytes;
  }
  write(text: string) {
    return this.within(this.writer.write(new TextEncoder().encode(text)));
  }
  async close() {
    await this.socket.close().catch(() => {});
  }
}

/** Runs the work on a connection that is closed in any case. */
async function using<T>(
  connect: Connect,
  host: string,
  port: number,
  work: (wire: Wire) => Promise<T>,
) {
  let wire: Wire;
  try {
    wire = new Wire(await connect(host, port));
  } catch {
    throw new MailError('connection');
  }
  try {
    return await work(wire);
  } finally {
    await wire.close();
  }
}

/** The header form of text that is not plain ASCII (RFC 2047). */
export function headerText(text: string) {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let part = '';
  for (const char of text) {
    if (new TextEncoder().encode(part + char).length > 45) {
      words.push(part);
      part = '';
    }
    part += char;
  }
  return [...words, part]
    .map((word) => `=?utf-8?B?${base64(word)}?=`)
    .join('\r\n ');
}
const base64 = (text: string) =>
  btoa(
    Array.from(new TextEncoder().encode(text), (byte) =>
      String.fromCharCode(byte),
    ).join(''),
  );

type Send = Extract<MailRequest, { action: 'send' }>;
export function mailMessage(mail: Send, now = new Date()) {
  const { mailbox } = mail;
  const name = /^[\x20-\x7e]*$/.test(mailbox.name)
    ? `"${mailbox.name.replace(/["\\]/g, '\\$&')}"`
    : headerText(mailbox.name);
  return [
    `From: ${name} <${mailbox.address}>`,
    `To: <${mail.to}>`,
    `Subject: ${headerText(mail.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: ${mail.messageId}`,
    ...(mail.references.length
      ? [
          `In-Reply-To: ${mail.references.at(-1)}`,
          `References: ${mail.references.join('\r\n ')}`,
        ]
      : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    // As base64, no line of the text can end the message or add a header.
    ...(base64(mail.text.replace(/\r?\n/g, '\r\n')).match(/.{1,76}/g) ?? []),
    '',
  ].join('\r\n');
}

/** Signs in to the sending server; `mail` is sent, without it nothing is. */
async function smtp(connect: Connect, mailbox: Login, mail?: Send) {
  const host = MAIL_PROVIDERS[mailbox.provider].smtp;
  await using(connect, host, 465, async (wire) => {
    const reply = async () => {
      let line;
      do line = await wire.line();
      while (/^\d{3}-/.test(line));
      return line;
    };
    const say = async (text: string, good: RegExp, problem: MailProblem) => {
      if (text) await wire.write(`${text}\r\n`);
      const line = await reply();
      if (!good.test(line)) throw new MailError(problem, line);
    };
    await say('', /^220/, 'connection');
    await say('EHLO back-on-track', /^250/, 'refused');
    await say(
      `AUTH PLAIN ${base64(`\0${mailbox.address}\0${mailbox.password}`)}`,
      /^235/,
      'login',
    );
    if (mail) {
      await say(`MAIL FROM:<${mailbox.address}>`, /^250/, 'refused');
      await say(`RCPT TO:<${mail.to}>`, /^25/, 'recipient');
      await say('DATA', /^354/, 'refused');
      // From here on a broken connection leaves open whether it was sent.
      try {
        await say(`${mailMessage(mail)}.`, /^250/, 'refused');
      } catch (error) {
        if (error instanceof MailError && error.problem === 'connection')
          throw new MailError('unsure', error.message);
        throw error;
      }
    }
    await wire.write('QUIT\r\n').catch(() => {});
  });
}

type Answer = { text: string; literals: string[] };
const quoted = (text: string) => `"${text.replace(/["\\]/g, '\\$&')}"`;
/** Opens the inbox for reading only: nothing is marked as read or changed. */
function imap<T>(
  connect: Connect,
  mailbox: Login,
  work: (ask: (command: string) => Promise<Answer[]>) => Promise<T>,
) {
  const host = MAIL_PROVIDERS[mailbox.provider].imap;
  return using(connect, host, 993, async (wire) => {
    let count = 0;
    const ask = async (
      command: string,
      problem: MailProblem = 'refused',
    ): Promise<Answer[]> => {
      const tag = `B${++count}`;
      await wire.write(`${tag} ${command}\r\n`);
      const answers: Answer[] = [];
      for (;;) {
        let text = await wire.line();
        const literals: string[] = [];
        for (let size; (size = /\{(\d+)\}$/.exec(text));) {
          literals.push(await wire.bytes(Number(size[1])));
          text = `${text.slice(0, size.index)}{}${await wire.line()}`;
        }
        if (!text.startsWith(`${tag} `)) {
          answers.push({ text, literals });
          continue;
        }
        if (!text.startsWith(`${tag} OK`))
          throw new MailError(problem, text.slice(tag.length + 1));
        return answers;
      }
    };
    if (!/^\* (OK|PREAUTH)/.test(await wire.line()))
      throw new MailError('connection');
    await ask(
      `LOGIN ${quoted(mailbox.address)} ${quoted(mailbox.password)}`,
      'login',
    );
    await ask('EXAMINE INBOX');
    const result = await work(ask);
    await wire.write(`B${++count} LOGOUT\r\n`).catch(() => {});
    return result;
  });
}

const domainOf = (address: string) => address.split('@')[1] ?? '';
/** The email a message answers, by its references or else by its sender. */
export function answeredMail(
  headers: { from: string; references: string },
  waiting: { messageId: string; to: string }[],
) {
  const { from, references } = headers;
  // The newest emails come last.
  const newest = [...waiting].reverse();
  const by = (match: (to: string) => boolean) =>
    newest.find(({ to }) => match(to.toLowerCase()))?.messageId;
  return (
    newest.find(({ messageId }) => references.includes(messageId))?.messageId ??
    by((to) => to === from) ??
    // Offices often answer from a colleague's address or a ticket system,
    // but two people at a mail provider have nothing to do with each other.
    (providerOf(from) ? undefined : by((to) => domainOf(to) === domainOf(from)))
  );
}

function headers(raw: string) {
  const unfolded = raw.replace(/\r\n[ \t]+/g, ' ');
  const field = (name: string) =>
    new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(unfolded)?.[1]?.trim() ?? '';
  const from = field('From');
  return {
    from: (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase(),
    id: /<[^<>\s]+>/.exec(field('Message-ID'))?.[0] ?? '',
    references: `${field('In-Reply-To')} ${field('References')}`,
  };
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
async function replies(
  connect: Connect,
  request: Extract<MailRequest, { action: 'replies' }>,
): Promise<MailResult> {
  const { mailbox, waiting } = request;
  const known = new Set(request.known);
  // The server compares days in its own time zone.
  const since = new Date(Date.parse(request.since) - 86_400_000);
  const day = `${since.getUTCDate()}-${MONTHS[since.getUTCMonth()]}-${since.getUTCFullYear()}`;
  return imap(connect, mailbox, async (ask) => {
    const uids = (await ask(`UID SEARCH SINCE ${day}`))
      .flatMap(({ text }) =>
        text.startsWith('* SEARCH') ? (text.match(/\d+/g) ?? []) : [],
      )
      .slice(-300);
    if (!uids.length) return { ok: true, replies: [], more: false };
    const found = (
      await ask(
        `UID FETCH ${uids.join(',')} (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM MESSAGE-ID IN-REPLY-TO REFERENCES)])`,
      )
    ).flatMap(({ text, literals }) => {
      const uid = /\bUID (\d+)/.exec(text)?.[1];
      const time = /INTERNALDATE "([^"]+)"/.exec(text)?.[1];
      if (!uid || !literals[0]) return [];
      const { from, id, references } = headers(literals[0]);
      const at = new Date((time ?? '').trim().replace(/-(\w{3})-/, ' $1 '));
      const messageId = answeredMail({ from, references }, waiting);
      const own = id || `uid:${uid}`;
      return messageId &&
        from !== mailbox.address.toLowerCase() &&
        own.length <= 998 &&
        !known.has(own)
        ? [
            {
              ...{ uid, messageId, id: own, from: from.slice(0, 300) },
              at: (Number.isNaN(at.getTime()) ? new Date() : at).toISOString(),
            },
          ]
        : [];
    });
    const result: NonNullable<MailResult['replies']> = [];
    for (const { uid, ...entry } of found.slice(0, MAIL.fetched)) {
      const [message] = (
        await ask(`UID FETCH ${uid} (UID BODY.PEEK[]<0.${MAIL.raw}>)`)
      ).filter(({ literals }) => literals.length);
      if (message) result.push({ ...entry, raw: btoa(message.literals[0]!) });
    }
    return { ok: true, replies: result, more: found.length > MAIL.fetched };
  });
}

export async function handleMail(
  request: MailRequest,
  connect: Connect = connectTls,
): Promise<MailResult> {
  try {
    if (request.action === 'replies') return await replies(connect, request);
    if (request.action === 'send')
      await smtp(connect, request.mailbox, request);
    else
      await Promise.all([
        smtp(connect, request.mailbox),
        imap(connect, request.mailbox, async () => {}),
      ]);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof MailError)) throw error;
    return { ok: false, problem: error.problem, detail: error.message };
  }
}
