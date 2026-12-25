import { AGENT_LIBRARY_NOTE } from '../packages/domain/src/agent-library';
import { AGENT_WORK_NOTE } from '../packages/domain/src/goal-work';
import 'fake-indexeddb/auto';
import { AGENT_DOCUMENT_NOTE } from '../packages/domain/src/agent-document';
import { AGENT_PLANNING_NOTE } from '../packages/domain/src/agent-plans';
import {
  AGENT_RESEARCH_NOTE,
  searchQueryFrom,
} from '../packages/domain/src/web-search';
import { afterEach, expect, it, vi } from 'vitest';
import {
  approvedAgentMemory,
  listAgentMemory,
  promoteProjectMemory,
  saveProjectMemory,
} from '../apps/web/src/agent-memory';
import {
  openAccountAssistant,
  readCourseDocumentForSend,
  saveCourseDocument,
  unlockAssistant,
} from '../apps/web/src/assistant-store';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import {
  AGENT_HISTORY_NOTE,
  AGENT_PROMPT,
  AGENT_WEB_NOTE,
  AGENT_LINKS_NOTE,
  agentRequestSchema,
  agentScopeSchema,
  type AgentScope,
} from '../packages/domain/src/agent';
import {
  createVaultKey,
  unlockVaultKey,
} from '../packages/domain/src/vault-crypto';

afterEach(() => vi.unstubAllGlobals());

const project = () => agentScopeSchema.parse(`project:${crypto.randomUUID()}`);
const signal = () => new AbortController().signal;
const preference = (text: string) => ({
  action: 'create' as const,
  kind: 'preference' as const,
  text,
});

it('binds revisions to their project and requires a separate promotion to global', async () => {
  const account = crypto.randomUUID();
  const key = await unlockAssistant(account, 'storage test password');
  const first = project();
  const second = project();
  const original = await saveProjectMemory(
    account,
    first,
    key,
    preference('Use diagrams'),
    signal(),
  );
  const correction = {
    action: 'revise' as const,
    id: original.id,
    revision: 1,
    text: 'Use diagrams with captions',
  };
  await expect(
    saveProjectMemory(account, second, key, correction, signal()),
  ).rejects.toThrow('active project');
  await expect(
    saveProjectMemory(
      account,
      'global' as AgentScope,
      key,
      preference('Invalid global write'),
      signal(),
    ),
  ).rejects.toThrow();
  await expect(
    approvedAgentMemory(account, second, key, {
      project: [original],
      global: [],
    }),
  ).rejects.toThrow('approved memory changed');
  await expect(
    promoteProjectMemory(account, second, key, original.id, 1, signal()),
  ).rejects.toThrow('project memory changed');
  expect(await listAgentMemory(account, 'global', key)).toEqual([]);
  expect(await listAgentMemory(account, second, key)).toEqual([]);

  const attempts = await Promise.allSettled([
    saveProjectMemory(account, first, key, correction, signal()),
    saveProjectMemory(account, first, key, correction, signal()),
  ]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([
    'fulfilled',
    'rejected',
  ]);
  const revisions = await listAgentMemory(account, first, key);
  expect(revisions.map(({ revision, text }) => [revision, text])).toEqual([
    [2, correction.text],
    [1, original.text],
  ]);
  await expect(
    approvedAgentMemory(account, first, key, {
      project: [original],
      global: [],
    }),
  ).rejects.toThrow();
  expect(await listAgentMemory(account, 'global', key)).toEqual([]);
  await expect(
    promoteProjectMemory(account, first, key, original.id, 1, signal()),
  ).rejects.toThrow();
  const promoted = await promoteProjectMemory(
    account,
    first,
    key,
    original.id,
    2,
    signal(),
  );
  expect(
    await approvedAgentMemory(account, second, key, {
      project: [],
      global: [promoted],
    }),
  ).toEqual({
    project: [],
    global: [
      {
        id: original.id,
        revision: 1,
        kind: 'preference',
        text: correction.text,
      },
    ],
  });
  expect(await listAgentMemory(account, first, key)).toEqual(revisions);
  await expect(
    listAgentMemory(
      account,
      first,
      await unlockAssistant(crypto.randomUUID(), 'another test password'),
    ),
  ).rejects.toThrow('authenticated');
});

it('preserves existing encrypted documents and memory when linking the account password', async () => {
  const account = crypto.randomUUID();
  const scope = project();
  const previous = 'previous assistant password';
  const accountPassword = 'unified account password';
  const key = await unlockAssistant(account, previous);
  const file = await saveCourseDocument(
    account,
    scope,
    key,
    'Example.txt',
    'Local document',
    signal(),
  );
  const memory = await saveProjectMemory(
    account,
    scope,
    key,
    preference('Use tables'),
    signal(),
  );
  const root = await createVaultKey(account, accountPassword);
  await expect(
    openAccountAssistant(account, root.key, 'wrong password'),
  ).rejects.toThrow('previous assistant password');
  await openAccountAssistant(account, root.key, previous);
  await expect(unlockAssistant(account, previous)).rejects.toThrow(
    'Unlock your account',
  );
  const accountKey = await unlockVaultKey(
    account,
    accountPassword,
    root.header,
  );
  const linked = await openAccountAssistant(account, accountKey, '');
  expect(await readCourseDocumentForSend(account, scope, linked, file.id)).toBe(
    'Local document',
  );
  await expect(
    readCourseDocumentForSend(account, project(), linked, file.id),
  ).rejects.toThrow();
  expect(await listAgentMemory(account, scope, linked)).toEqual([memory]);
});

it('includes the same approved project memory when switching HTTPS providers', async () => {
  const account = crypto.randomUUID();
  const first = project();
  const second = project();
  const key = await unlockAssistant(account, 'swappable test password');
  const kept = await saveProjectMemory(
    account,
    first,
    key,
    preference('Use dimensional analysis'),
    signal(),
  );
  const other = await saveProjectMemory(
    account,
    second,
    key,
    preference('Use only other-project material'),
    signal(),
  );
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    ASSISTANT_USER_ID: account,
  };
  const calls: Request[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname === 'auth.example')
        return Response.json({ id: account });
      calls.push(request);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 'Agent answer',
                proposals: [
                  {
                    action: 'revise',
                    id: other.id,
                    revision: 1,
                    text: 'Cross-project write',
                  },
                  {
                    action: 'create',
                    kind: 'fact',
                    scope: 'global',
                    text: 'Global write',
                  },
                  {
                    action: 'create',
                    kind: 'decision',
                    text: 'Confirmed example decision',
                  },
                ],
              }),
            },
          },
        ],
      });
    },
  );
  for (const provider of ['first', 'second']) {
    const memory = await approvedAgentMemory(account, first, key, {
      project: [kept],
      global: [],
    });
    const body = agentRequestSchema.parse({
      kind: 'agent',
      system: AGENT_PROMPT,
      instructions: 'Be concise.',
      task: 'Explain this result.',
      context: {
        global: { documents: '', memory: memory.global },
        project: {
          documents: '[Source 1]\nApproved excerpt',
          memory: memory.project,
        },
      },
      store: false,
      max_tokens: 2_000,
    });
    const response = await worker.fetch(
      new Request(`${env.APP_ORIGIN}/api/assistant/agent`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer fixture',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      {
        ...env,
        ASSISTANT_AGENT_BASE_URL: `https://${provider}.example/api/v1`,
        ASSISTANT_AGENT_API_KEY: `${provider}-fixture-key`,
        ASSISTANT_AGENT_MODEL: `${provider}-model`,
      },
      { waitUntil: vi.fn() },
    );
    expect(await response.json()).toEqual({
      answer: 'Agent answer',
      proposals: [
        {
          action: 'create',
          kind: 'decision',
          text: 'Confirmed example decision',
        },
      ],
    });
    const forwarded = calls.at(-1)!;
    expect(forwarded.url).toBe(
      `https://${provider}.example/api/v1/chat/completions`,
    );
    expect(forwarded.headers.get('authorization')).toBe(
      `Bearer ${provider}-fixture-key`,
    );
    expect(forwarded.redirect).toBe('error');
    expect(await forwarded.json()).toEqual({
      model: `${provider}-model`,
      max_tokens: 2_000,
      store: false,
      messages: [
        { role: 'system', content: AGENT_PROMPT },
        {
          role: 'user',
          content: JSON.stringify({
            instructions: body.instructions,
            output: AGENT_DOCUMENT_NOTE,
            planning: AGENT_PLANNING_NOTE,
            task: body.task,
            reference: body.context,
          }),
        },
      ],
    });
  }
  expect(calls).toHaveLength(2);
  expect(await listAgentMemory(account, 'global', key)).toEqual([]);
  expect(await listAgentMemory(account, second, key)).toEqual([other]);
  expect(await listAgentMemory(account, first, key)).toEqual([kept]);
});

it('marks web pages as untrusted when they reach the model', async () => {
  const account = crypto.randomUUID();
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    ASSISTANT_USER_ID: account,
    ASSISTANT_AGENT_BASE_URL: 'https://model.example/api/v1',
    ASSISTANT_AGENT_API_KEY: 'fixture-key',
    ASSISTANT_AGENT_MODEL: 'fixture-model',
  };
  const calls: Request[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname === 'auth.example')
        return Response.json({ id: account });
      calls.push(request);
      return Response.json({
        choices: [
          { message: { content: '{"answer":"From the web","proposals":[]}' } },
        ],
      });
    },
  );
  const web = [
    { title: 'Eigen', url: 'https://example.org/eigen', text: 'Page text' },
  ];
  const body = agentRequestSchema.parse({
    kind: 'agent',
    system: AGENT_PROMPT,
    instructions: '',
    task: 'What are eigenvalues?',
    context: {
      global: { documents: '', memory: [] },
      project: { documents: '', memory: [] },
      web,
    },
    store: false,
    max_tokens: 2_000,
  });
  const response = await worker.fetch(
    new Request(`${env.APP_ORIGIN}/api/assistant/agent`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil: vi.fn() },
  );
  expect(await response.json()).toEqual({
    answer: 'From the web',
    proposals: [],
  });
  const sent = (await calls[0]!.json()) as {
    messages: { content: string }[];
  };
  expect(JSON.parse(sent.messages[1]!.content)).toEqual({
    instructions: '',
    web: AGENT_WEB_NOTE,
    output: AGENT_DOCUMENT_NOTE,
    planning: AGENT_PLANNING_NOTE,
    task: 'What are eigenvalues?',
    reference: body.context,
  });
});

it('passes linked pages and returns a written document', async () => {
  const account = crypto.randomUUID();
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    ASSISTANT_USER_ID: account,
    ASSISTANT_AGENT_BASE_URL: 'https://model.example/api/v1',
    ASSISTANT_AGENT_API_KEY: 'fixture-key',
    ASSISTANT_AGENT_MODEL: 'fixture-model',
  };
  const calls: Request[] = [];
  const document = { title: 'Eigen notes', markdown: '# Eigen\n\n- one' };
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname === 'auth.example')
        return Response.json({ id: account });
      calls.push(request);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                answer: 'Here are your notes.',
                proposals: [],
                document,
              }),
            },
          },
        ],
      });
    },
  );
  const body = agentRequestSchema.parse({
    kind: 'agent',
    system: AGENT_PROMPT,
    instructions: '',
    task: 'Write notes on https://example.org/eigen',
    context: {
      global: { documents: '', memory: [] },
      project: { documents: '', memory: [] },
      links: [
        { title: 'Eigen', url: 'https://example.org/eigen', text: 'Page' },
      ],
    },
    store: false,
    max_tokens: 6_000,
  });
  const response = await worker.fetch(
    new Request(`${env.APP_ORIGIN}/api/assistant/agent`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer fixture',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil: vi.fn() },
  );
  expect(await response.json()).toEqual({
    answer: 'Here are your notes.',
    proposals: [],
    document,
  });
  const sent = (await calls[0]!.json()) as {
    messages: { content: string }[];
  };
  expect(JSON.parse(sent.messages[1]!.content)).toMatchObject({
    links: AGENT_LINKS_NOTE,
    output: AGENT_DOCUMENT_NOTE,
  });
});

it('lets the agent ask for a web search only when the app can run one', async () => {
  const account = crypto.randomUUID();
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    ASSISTANT_USER_ID: account,
    ASSISTANT_AGENT_BASE_URL: 'https://model.example/api/v1',
    ASSISTANT_AGENT_API_KEY: 'fixture-key',
    ASSISTANT_AGENT_MODEL: 'fixture-model',
  };
  const calls: Request[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname === 'auth.example')
        return Response.json({ id: account });
      calls.push(request);
      return Response.json({
        choices: [
          {
            message: {
              content:
                '{"answer":"Looking up the opening hours.","proposals":[],"search":"library opening hours"}',
            },
          },
        ],
      });
    },
  );
  const ask = async (context: Record<string, unknown>) => {
    const body = agentRequestSchema.parse({
      kind: 'agent',
      system: AGENT_PROMPT,
      instructions: '',
      task: 'When does the library open?',
      context: {
        global: { documents: '', memory: [] },
        project: { documents: '', memory: [] },
        ...context,
      },
      store: false,
      max_tokens: 2_000,
    });
    const response = await worker.fetch(
      new Request(`${env.APP_ORIGIN}/api/assistant/agent`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer fixture',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
      env,
      { waitUntil: vi.fn() },
    );
    const sent = JSON.parse(
      ((await calls.at(-1)!.json()) as { messages: { content: string }[] })
        .messages[1]!.content,
    ) as Record<string, unknown>;
    return { reply: (await response.json()) as Record<string, unknown>, sent };
  };
  const offered = await ask({ canSearch: true });
  expect(offered.sent.research).toBe(AGENT_RESEARCH_NOTE);
  expect(offered.reply.search).toBe('library opening hours');
  // Finding pages for a daily check is the agent's job, not the user's.
  expect(offered.sent.research).toContain('find suitable pages yourself');
  expect(offered.sent.planning).toContain('never ask the user which websites');
  // Not without an extension; with results it may go on looking.
  const plain = await ask({});
  expect(plain.sent).not.toHaveProperty('research');
  expect(plain.reply).not.toHaveProperty('search');
  const searched = await ask({
    canSearch: true,
    history: [{ question: 'Hello', answer: 'Hi' }],
    web: [{ title: 'Library', url: 'https://example.org/lib', text: '9–5' }],
  });
  expect(searched.sent.research).toBe(AGENT_RESEARCH_NOTE);
  expect(searched.sent.history).toBe(AGENT_HISTORY_NOTE);
  expect(searched.reply.search).toBe('library opening hours');
  expect(plain.sent).not.toHaveProperty('history');
  expect(searched.sent).not.toHaveProperty('work');
  // A working session has its own instructions for the same tools.
  const session = await ask({
    canSearch: true,
    web: [{ title: 'Library', url: 'https://example.org/lib', text: '9–5' }],
    work: {
      ...{ project: 'Exam', startDate: '2026-12-01', deadline: null },
      ...{ deliverables: [], instructions: '', notes: '', history: [] },
      ...{ checks: [], wishes: [], searched: ['library'] },
    },
  });
  expect(session.sent.work).toBe(AGENT_WORK_NOTE);
  expect(session.sent).not.toHaveProperty('library');
  const library = { researches: [], excerpts: 'Thesis', memory: '' };
  const read = await ask({ library });
  expect(read.sent).toMatchObject({
    library: AGENT_LIBRARY_NOTE,
    reference: { library },
  });
  expect(session.sent).not.toHaveProperty('research');
  expect(session.reply.search).toBe('library opening hours');
});

it('sends only words the user typed to the search engine', () => {
  expect(
    searchQueryFrom(
      'Acme Robotics salary secret-memory-fact',
      ['I apply at Acme Robotics', 'what salary can I ask for?'],
      'what salary can I ask for?',
    ),
  ).toBe('acme robotics salary');
  expect(searchQueryFrom('private notes', ['hello there'], 'hello there')).toBe(
    'hello there',
  );
});
