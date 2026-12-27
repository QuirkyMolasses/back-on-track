import { afterEach, expect, it, vi } from 'vitest';
import { agentDesk } from '../apps/web/src/agent-desk';
import { workInSteps } from '../apps/web/src/agent-loop';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import {
  AGENT_PROMPT,
  agentContextSchema,
  memoryAccess,
  type AgentScope,
} from '../packages/domain/src/agent';
import { stepLog } from '../packages/domain/src/agent-steps';
import type { AssistantChat } from '../packages/domain/src/assistant-chats';
import type { ExternalChat } from '../packages/domain/src/external-agent';
import {
  archivedChat,
  asResearch,
} from '../packages/domain/src/external-archive';
import {
  changeSections,
  documentSections,
  joinSections,
} from '../packages/domain/src/long-document';

afterEach(() => vi.unstubAllGlobals());
const at = '2026-12-26T10:00:00.000Z';
const empty = { documents: '' };
type Asked = Parameters<Parameters<typeof workInSteps>[0]['ask']>[0];

async function run(
  replies: object[],
  extra: Partial<Parameters<typeof workInSteps>[0]> = {},
) {
  const asked: Asked[] = [];
  const outcome = await workInSteps({
    ...{ extensions: [], pages: [], typed: ['Write'], fallback: 'Write' },
    desk: agentDesk({ things: [] }),
    steps: stepLog(),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    pause: async () => {},
    ask: async (found) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      asked.push(structuredClone(found));
      const reply = replies[asked.length - 1] ?? replies.at(-1);
      if (reply instanceof Error) throw reply;
      return reply as never;
    },
    ...extra,
  });
  return { asked, outcome };
}

it('writes a long document section by section until it answers without one', async () => {
  const progress = vi.fn();
  const { asked, outcome } = await run(
    [
      {
        answer: 'I begin.',
        documentTitle: 'Thesis',
        sections: [
          { title: '1 Start', markdown: 'It begins with' },
          { title: '3 End', markdown: 'Done.' },
        ],
      },
      {
        answer: 'More.',
        sections: [
          { title: '1 start', markdown: 'ions.', append: true },
          { title: '2 Middle', markdown: 'Text.', after: '1 Start' },
        ],
      },
      { answer: 'The thesis is ready.' },
    ],
    { progress },
  );
  expect(asked).toHaveLength(3);
  expect(asked[2]!.writing).toMatchObject({
    title: 'Thesis',
    sections: [
      { title: '1 Start', words: 4 },
      { title: '2 Middle' },
      { title: '3 End' },
    ],
  });
  // Every section can be opened again.
  expect(asked[2]!.contents!.map(({ id }) => id)).toContain('section:2');
  expect(outcome.result.document).toEqual({
    title: 'Thesis',
    markdown:
      '# Thesis\n\n## 1 Start\n\nIt begins with ions.\n\n## 2 Middle\n\nText.\n\n## 3 End\n\nDone.',
  });
  // Kept while it grows, for a tab that is closed.
  expect(progress.mock.lastCall![0].writing.sections).toHaveLength(3);
  // The same section again and again brings nothing new: that is the end.
  const same = { answer: 'x', sections: [{ title: 'A', markdown: 'b' }] };
  expect((await run([same])).asked).toHaveLength(2);
});

it('takes a document apart and puts it together unchanged', () => {
  const markdown =
    '# T\n\nIntro\n\n## One\n\nText\n\n### Part\n\nMore\n\n## Two\n\nEnd';
  const sections = documentSections(markdown);
  expect(sections.map(({ title }) => title)).toEqual(['', 'One', 'Two']);
  expect(joinSections('T', sections)).toBe(markdown);
  expect(
    changeSections(sections, [{ title: 'One', markdown: '', remove: true }]),
  ).toHaveLength(2);
});

it('goes on with the free model when the picked one fails', async () => {
  let picked = true;
  const failed = () => {
    const was = picked;
    picked = false;
    return was;
  };
  const { asked, outcome } = await run(
    [new Error('No credit'), { answer: 'Done', model: 'big' }],
    { models: { failed } as never },
  );
  expect(asked).toHaveLength(2);
  expect(outcome.result.answer).toBe('Done');
  // The agent is not told of other models and cannot take one.
  expect(asked[0]).not.toHaveProperty('models');
});

it('refuses models of other companies wherever private memory is in reach', async () => {
  const account = crypto.randomUUID();
  const sent: { model: string; reasoning_effort?: string }[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { hostname, pathname } = new URL(request.url);
      if (hostname === 'auth.example') return Response.json({ id: account });
      if (pathname.endsWith('/models'))
        return Response.json({ data: [{ id: 'alias.complex-gpt' }] });
      const body = (await request.json()) as (typeof sent)[number];
      sent.push(body);
      // As KIT's free model answers to a level it does not know.
      if (body.reasoning_effort === 'medium')
        return Response.json(
          { error: { message: 'reasoning_effort must be low or high' } },
          { status: 400 },
        );
      return Response.json({
        choices: [{ message: { content: '{"answer":"Ok"}' } }],
      });
    },
  );
  const env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    ASSISTANT_USER_ID: account,
    ASSISTANT_AGENT_BASE_URL: 'https://provider.example/v1',
    ASSISTANT_AGENT_API_KEY: 'fixture-key',
    ASSISTANT_AGENT_MODEL: 'local-model',
  } as unknown as Env;
  const course = `course:${crypto.randomUUID()}` as const;
  const ask = async (
    scope: AgentScope | null,
    model: string,
    effort?: string,
  ) =>
    (
      await worker.fetch(
        new Request('https://app.example/api/assistant/agent', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer fixture',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            ...{ kind: 'agent', system: AGENT_PROMPT, instructions: '' },
            ...{ task: 'Go', store: false, max_tokens: 2_000, model },
            ...(effort && { effort }),
            context: {
              ...{ global: empty, project: empty },
              ...(scope && { memoryPlaces: memoryAccess(scope, 'Own', []) }),
            },
          }),
        }),
        env,
        { waitUntil: vi.fn() },
      )
    ).status;
  expect(await ask('personal', 'alias.complex-gpt')).toBe(400);
  expect(await ask(null, 'alias.complex-gpt')).toBe(400);
  expect(await ask('external', 'alias.unknown')).toBe(400);
  expect(sent).toEqual([]);
  expect(await ask('external', 'alias.complex-gpt')).toBe(200);
  expect(await ask(course, 'alias.complex-gpt')).toBe(200);
  expect(await ask(`project:${course.slice(7)}`, 'alias.complex-gpt')).toBe(
    400,
  );
  expect(sent.map(({ model }) => model)).toEqual([
    'alias.complex-gpt',
    'alias.complex-gpt',
  ]);
  // The level goes along, and is left out for a model that does not know it.
  sent.length = 0;
  expect(await ask(course, 'alias.complex-gpt', 'high')).toBe(200);
  expect(await ask(course, 'alias.complex-gpt', 'medium')).toBe(200);
  expect(await ask(course, 'alias.complex-gpt', 'extreme')).toBe(400);
  expect(sent.map((body) => body.reasoning_effort)).toEqual([
    'high',
    'medium',
    undefined,
  ]);
  // It knows no other place, not even by name.
  expect(
    memoryAccess('external', 'Own', [{ scope: 'personal', name: 'Secret' }]),
  ).toEqual({
    ...{ current: 'external', default: 'external' },
    places: [{ id: 'external', name: 'Own' }],
  });
});

it('keeps chats older tabs cannot read where those cannot delete them', async () => {
  const database = new PrivateContentDatabase(crypto.randomUUID(), {
    version: 1,
    tables: {},
  });
  const path = '/api/assistant/chats';
  const chat = (change: Partial<AssistantChat>, markdown = 'x') =>
    ({
      ...{ id: crypto.randomUUID(), scope: 'personal', title: 'T' },
      ...{ created_at: at, updated_at: at },
      turns: [
        {
          ...{ question: 'Q', answer: 'A', sources: [], at },
          document: { title: 'D', markdown },
        },
      ],
      ...change,
    }) as AssistantChat;
  const plain = chat({});
  const external = chat({ scope: 'external' });
  const long = chat({}, 'x'.repeat(60_001));
  for (const one of [plain, external, long])
    await privateContentApi(database, path, 'PUT', one);
  const ids = (table: string) => database.peekRows(table).map(({ id }) => id);
  expect(ids('assistant_chats')).toEqual([plain.id]);
  expect(ids('assistant_chats_newer')).toEqual([long.id, external.id]);
  const all = async () =>
    (
      (await privateContentApi(database, path, 'GET')) as {
        chats: AssistantChat[];
      }
    ).chats;
  expect(await all()).toHaveLength(3);
  // One that grows long moves over and is there once.
  await privateContentApi(database, path, 'PUT', {
    ...plain,
    turns: [
      ...plain.turns,
      {
        ...long.turns[0]!,
        at: '2026-12-26T11:00:00.000Z',
      },
    ],
  });
  expect(ids('assistant_chats')).toEqual([]);
  const moved = (await all()).filter(({ id }) => id === plain.id);
  expect(moved).toHaveLength(1);
  expect(moved[0]!.turns).toHaveLength(2);
  await privateContentApi(database, path, 'DELETE', { id: external.id });
  expect(await all()).toHaveLength(2);
});

it('shows chats from before as ordinary ones and as researches', () => {
  const old: ExternalChat = {
    ...{ id: crypto.randomUUID(), title: 'Batteries' },
    ...{ created_at: at, updated_at: at, notes: ['Cells crack'] },
    turns: [
      {
        ...{ question: 'Write it', answer: 'Ready.', at, done: true },
        ...{ cost: 0, models: [], log: [] },
      },
    ],
    document: {
      title: 'Thesis',
      sections: [{ title: '1 Start', markdown: 'Ions' }],
    },
    sources: [{ title: 'Paper', url: 'https://example.org/p' }],
  };
  const chat = archivedChat(old);
  expect(chat).toMatchObject({
    scope: 'external',
    turns: [
      {
        sources: ['Paper — https://example.org/p'],
        document: {
          title: 'Thesis',
          markdown: '# Thesis\n\n## 1 Start\n\nIons',
        },
      },
    ],
  });
  const research = asResearch(chat);
  expect(research.document).toEqual(old.document);
  expect(research.sources).toEqual(old.sources);
});
