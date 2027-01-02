// In Node, because it opens real sockets; only the HTML needs a browser.
import { createServer, connect as open, type Server } from 'node:net';
import { Duplex } from 'node:stream';
// @ts-expect-error jsdom comes without types
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import {
  answeredMail,
  handleMail,
  headerText,
  type Connect,
} from '../packages/domain/src/mail-client';
import { addressOrigin, readableMail } from '../apps/web/src/mails';
import {
  agentMailSchema,
  assistantMailSchema,
  MAIL,
  mailboxSchema,
  mailForAgent,
  mailRequestSchema,
  mentionsAddress,
  offeredMailSchema,
  type AssistantMail,
} from '../packages/domain/src/mail';
import { agentResultSchema } from '../packages/domain/src/agent';

const mailbox = {
  ...{ address: 'helper@gmail.com', password: 'app pass"word' },
  ...{ name: 'Jörg Müller', provider: 'gmail' as const },
};
const send = {
  ...{ action: 'send' as const, mailbox, to: 'amt@berlin.de' },
  ...{ subject: 'Frage zur Größe', text: 'Guten Tag\n.\nRCPT TO:<x@y.de>' },
  ...{ messageId: '<one@gmail.com>', references: ['<zero@gmail.com>'] },
};

let servers: Server[] = [];
afterEach(() => {
  servers.forEach((server) => server.close());
  servers = [];
});
/** Real sockets to a scripted server; `answer` returns null to hang up. */
async function talk(
  greeting: string,
  answer: (line: string, said: string[]) => string | null,
) {
  const said: string[] = [];
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.write(greeting, 'latin1');
    let pending = '';
    socket.on('data', (data) => {
      pending += data.toString('latin1');
      for (let end; (end = pending.indexOf('\r\n')) >= 0;) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        said.push(line);
        const reply = answer(line, said);
        if (reply === null) return socket.destroy();
        // In two pieces, as networks do.
        socket.write(reply.slice(0, 7), 'latin1');
        socket.write(reply.slice(7), 'latin1');
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { said, port };
}
const to =
  (ports: Record<number, number>, hosts: string[] = []): Connect =>
  async (host, port) => {
    hosts.push(`${host}:${port}`);
    const socket = open(ports[port]!, '127.0.0.1');
    socket.on('error', () => {});
    await new Promise((resolve) => socket.once('connect', resolve));
    return {
      ...(Duplex.toWeb(socket) as unknown as {
        readable: ReadableStream<Uint8Array>;
        writable: WritableStream<Uint8Array>;
      }),
      close: async () => void socket.destroy(),
    };
  };
const smtp =
  (change: (line: string) => string | null | undefined = () => undefined) =>
  (line: string, said: string[]) => {
    const other = change(line);
    if (other !== undefined) return other;
    const data = said.indexOf('DATA');
    if (line === 'DATA') return '354 go\r\n';
    if (data >= 0 && data < said.length - 1)
      return line === '.' ? '250 queued\r\n' : '';
    if (line.startsWith('EHLO')) return '250-hi\r\n250 AUTH PLAIN\r\n';
    return line.startsWith('AUTH') ? '235 ok\r\n' : '250 ok\r\n';
  };

it('sends exactly the text, in a message nobody can break out of', async () => {
  const { said, port } = await talk('220 hello\r\n', smtp());
  const hosts: string[] = [];
  mailRequestSchema.parse(send);
  expect(await handleMail(send, to({ 465: port }, hosts))).toEqual({
    ok: true,
  });
  expect(hosts).toEqual(['smtp.gmail.com:465']);
  const auth = said.find((line) => line.startsWith('AUTH PLAIN '))!;
  expect(Buffer.from(auth.slice(11), 'base64').toString()).toBe(
    '\0helper@gmail.com\0app pass"word',
  );
  expect(said.filter((line) => line.startsWith('RCPT'))).toEqual([
    'RCPT TO:<amt@berlin.de>',
  ]);
  const message = said
    .slice(said.indexOf('DATA') + 1, said.indexOf('.'))
    .join('\r\n');
  const read = await readableMail(new TextEncoder().encode(message));
  expect(read.subject).toBe('Frage zur Größe');
  expect(read.text).toBe('Guten Tag\n.\nRCPT TO:<x@y.de>');
  expect(message).toContain('In-Reply-To: <zero@gmail.com>');
  expect(message).toMatch(/From: =\?utf-8\?B\?.+\?= <helper@gmail\.com>/);
});

it('tells apart what was not sent and what may have been', async () => {
  const outcome = async (change: Parameters<typeof smtp>[0]) => {
    const { port } = await talk('220 hello\r\n', smtp(change));
    return handleMail(send, to({ 465: port }));
  };
  const on = (start: string, reply: string | null) => (line: string) =>
    line.startsWith(start) ? reply : undefined;
  expect(await outcome(on('AUTH', '535 bad login\r\n'))).toEqual({
    ...{ ok: false, problem: 'login', detail: '535 bad login' },
  });
  // Gmail gives the reason first and a link last.
  expect(
    (await outcome(on('AUTH', '534-App password required\r\n534 link\r\n')))
      .detail,
  ).toBe('534-App password required 534 link');
  expect((await outcome(on('RCPT', '550 no\r\n'))).problem).toBe('recipient');
  expect((await outcome(on('MAIL', null))).problem).toBe('connection');
  // The server got everything, but its answer never came.
  expect(
    (await outcome((line) => (line === '.' ? null : undefined))).problem,
  ).toBe('unsure');
  expect(
    (await outcome((line) => (line === '.' ? '554 spam\r\n' : undefined)))
      .problem,
  ).toBe('refused');
});

const header = (id: string, from: string, more = '') =>
  `From: ${from}\r\nMessage-ID: ${id}\r\n${more}\r\n`;
it('fetches only answers to its own emails and changes nothing', async () => {
  const inbox: Record<string, string> = {
    // By its references, folded, from another address.
    1: header(
      '<a@x>',
      'Amt <ticket@help.example>',
      'References: <q@x>\r\n <one@gmail.com>\r\n',
    ),
    // By the office's domain.
    2: header('<b@x>', '"Frau K" <k@berlin.de>'),
    3: header('<c@x>', 'News <news@shop.example>'),
    4: header('<d@x>', 'amt@berlin.de'),
  };
  const body = 'Subject: Re\r\n\r\nJa, gr\xfcn {5}\r\n';
  const { said, port } = await talk('* OK ready\r\n', (line) => {
    const [tag, ...rest] = line.split(' ');
    const command = rest.join(' ');
    if (command.startsWith('UID SEARCH'))
      return `* SEARCH 1 2 3 4\r\n${tag} OK\r\n`;
    if (command.includes('HEADER.FIELDS'))
      return (
        Object.entries(inbox)
          .map(
            ([uid, text]) =>
              `* ${uid} FETCH (UID ${uid} INTERNALDATE "25-Dec-2026 10:00:00 +0100" BODY[HEADER.FIELDS (FROM)] {${text.length}}\r\n${text})\r\n`,
          )
          .join('') + `${tag} OK done\r\n`
      );
    if (command.startsWith('UID FETCH'))
      return `* 1 FETCH (UID 1 BODY[]<0> {${body.length}}\r\n${body})\r\n${tag} OK\r\n`;
    return `${tag} OK\r\n`;
  });
  const result = await handleMail(
    mailRequestSchema.parse({
      ...{ action: 'replies', mailbox, since: '2026-12-25T09:00:00.000Z' },
      waiting: [{ messageId: '<one@gmail.com>', to: 'amt@berlin.de' }],
      known: ['<d@x>'],
    }),
    to({ 993: port }),
  );
  expect(result.replies).toMatchObject([
    { id: '<a@x>', messageId: '<one@gmail.com>', from: 'ticket@help.example' },
    { id: '<b@x>', from: 'k@berlin.de', at: '2026-12-25T09:00:00.000Z' },
  ]);
  expect(atob(result.replies![0]!.raw)).toBe(body);
  expect(said[0]).toBe('B1 LOGIN "helper@gmail.com" "app pass\\"word"');
  expect(said[1]).toBe('B2 EXAMINE INBOX');
  expect(said[2]).toBe('B3 UID SEARCH SINCE 24-Dec-2026');
  // Reading leaves no trace in the mailbox.
  expect(said.join('\n')).not.toMatch(/STORE|BODY\[|SELECT/);
});

it('never takes one private address for another of the same provider', () => {
  const waiting = [{ messageId: '<1@x>', to: 'anna@gmx.de' }];
  const from = (address: string) =>
    answeredMail({ from: address, references: '' }, waiting);
  expect(from('anna@gmx.de')).toBe('<1@x>');
  expect(from('someone@gmx.de')).toBeUndefined();
});

it('accepts no hidden recipients, headers or other servers', () => {
  const offer = { to: 'a@b.de', subject: 'S', body: 'Text' };
  for (const to of ['a@b.de, c@d.de', 'a@b.de\r\nBcc: c@d.de', 'x', '<a@b.de>'])
    expect(offeredMailSchema.safeParse({ ...offer, to }).success).toBe(false);
  expect(
    offeredMailSchema.parse({ ...offer, subject: 'Hi\r\nBcc: c@d.de' }).subject,
  ).toBe('Hi Bcc: c@d.de');
  const parse = (change: object) =>
    mailboxSchema.safeParse({ id: 'mailbox', ...mailbox, ...change }).success;
  expect(parse({})).toBe(true);
  expect(parse({ provider: 'evil.example' })).toBe(false);
  expect(parse({ password: 'a\r\nB2 DELETE INBOX' })).toBe(false);
  expect(headerText('ä'.repeat(100))).not.toMatch(/[^\x20-\x7e\r\n]/);
  // Dropped, while the rest of the answer stays.
  expect(
    agentResultSchema.parse({ answer: 'x', emails: [{ to: 'x' }, offer] })
      .emails,
  ).toHaveLength(1);
});

const mail = (change: Partial<AssistantMail> = {}): AssistantMail =>
  assistantMailSchema.parse({
    ...{ id: crypto.randomUUID(), scope: 'personal', chatId: 'c', place: '' },
    ...{ to: 'amt@berlin.de', organization: 'Amt', subject: 'S', body: 'B' },
    ...{ why: '', origin: '', status: 'sent', messageId: '<1@x>' },
    ...{ createdAt: '2026-12-25T09:00:00.000Z', references: [], replies: [] },
    sentAt: '2026-12-25T09:00:00.000Z',
    ...change,
  });

it('says where an address comes from', () => {
  expect(mentionsAddress('Mail: info (at) amt [dot] de.', 'info@amt.de')).toBe(
    true,
  );
  expect(mentionsAddress('Mail: myinfo@amt.de', 'info@amt.de')).toBe(false);
  expect(mentionsAddress('info@amt.de.evil.example', 'info@amt.de')).toBe(
    false,
  );
  const seen = {
    typed: ['Ask mine@x.de'],
    pages: [{ url: 'https://amt.de/', text: 'info@amt.de' }],
    mails: [mail(), mail({ to: 'draft@x.de', status: 'draft' })],
  };
  expect(addressOrigin('mine@x.de', seen)).toBe('user');
  expect(addressOrigin('INFO@amt.de', seen)).toBe('https://amt.de/');
  expect(addressOrigin('amt@berlin.de', seen)).toBe('reply');
  expect(addressOrigin('draft@x.de', seen)).toBe('');
  expect(addressOrigin('made@up.de', seen)).toBe('');
});

it('shows each chat only its own emails, within limits', () => {
  const project = `project:${crypto.randomUUID()}` as const;
  const reply = {
    ...{ id: '<r>', from: 'k@berlin.de', subject: '', files: [] },
    ...{ at: '2026-12-25T10:00:00.000Z', readAt: null },
    text: 'y'.repeat(MAIL.reply),
  };
  const mails = [
    mail({ scope: project, replies: [reply] }),
    mail({ scope: 'external' }),
    ...Array.from({ length: 60 }, () => mail({ replies: [reply, reply] })),
  ];
  expect(mailForAgent(mails, project, null).messages).toHaveLength(1);
  expect(mailForAgent(mails, 'external', null).messages).toHaveLength(1);
  // Other companies may work for it: neither name nor address.
  const cut = mailForAgent(
    [{ ...mails[0]!, scope: 'external', body: 'Regards, Jörg Müller' }],
    'external',
    mailbox,
  );
  expect(cut).not.toHaveProperty('name');
  expect(cut.messages[0]!.body).toBe('Regards, {name}');
  expect(JSON.stringify(cut)).not.toContain(mailbox.address);
  const all = mailForAgent(mails, 'personal', mailbox);
  agentMailSchema.parse(all);
  expect(JSON.stringify(all)).not.toContain('app pass');
  expect(JSON.stringify(all).length).toBeLessThan(MAIL.context.chars + 500);
});

it('reads HTML answers without their code and quoted text', async () => {
  vi.stubGlobal('DOMParser', new JSDOM().window.DOMParser);
  const raw = [
    'Content-Type: text/html; charset=utf-8',
    '',
    '<head><style>p{}</style></head><p>Yes.</p><script>alert(1)</script><p>Bye</p>',
  ].join('\r\n');
  const { text } = await readableMail(new TextEncoder().encode(raw));
  expect(text).toMatch(/^Yes\.\s+Bye$/);
  const quoted = await readableMail(
    new TextEncoder().encode(
      'Subject: Re\r\n\r\nYes\r\n\r\n> old\r\n> text\r\n',
    ),
  );
  expect(quoted.text).toBe('Yes');
});
