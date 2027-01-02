import { afterEach, expect, it, vi } from 'vitest';
import type { CanvaCall } from '../apps/web/src/canva';
import { documentFromDesign } from '../apps/web/src/canva-documents';
import { canva, canvaCallback } from '../apps/worker/src/canva';
import worker from '../apps/worker/src/index';
import { readAgentReply } from '../packages/domain/src/agent-reply';
import {
  CANVA,
  canvaPage,
  canvaRequestSchema,
  checkEdits,
  designIn,
  misfits,
  textBoxes,
  type CanvaPage,
  type DesignContext,
  type DocumentTemplate,
} from '../packages/domain/src/canva';

afterEach(() => vi.unstubAllGlobals());
const ORIGINAL = 'DAoriginal1';
const COPY = 'DAcopycopy1';
/** As Canva describes a page; 20 letters fit a line of 20 px. */
const raw = (texts: Record<string, string>) => ({
  dimensions: { width: 200, height: 300 },
  isEditable: true,
  elements: [
    { top: 0, left: 0, width: 200, height: 300, type: 'rect' },
    ...Object.entries(texts).map(([id, text], index) => ({
      top: 20 + index * 50,
      left: 10,
      width: 180,
      height: Math.ceil(text.length / 20) * 20,
      type: 'text',
      textRegions: [{ characters: text, formatting: { fontSize: 20 } }],
      locator_id: id,
    })),
  ].map((element, index) => ({ locator_id: `e${index}`, ...element })),
});
const start = { title: 'Student', job: 'Work at Initech', end: 'Kim' };
const template = (use: DocumentTemplate['use']): DocumentTemplate => ({
  ...{ id: crypto.randomUUID(), design: ORIGINAL, name: 'Mine', use },
  ...{ about: 'Only the subtitle.', addedAt: new Date().toISOString() },
});

/** Canva with one design; what is not saved is forgotten. */
function account() {
  const saved: Record<string, Record<string, string>> = {
    [ORIGINAL]: { ...start },
  };
  let draft: Record<string, string> | null = null;
  const calls: { do: string; design?: string }[] = [];
  const call = (async (body: Parameters<CanvaCall>[0]) => {
    calls.push(body);
    switch (body.do) {
      case 'copy':
        saved[COPY] = { ...saved[body.design]! };
        return { design: COPY };
      case 'open':
        draft = { ...saved[body.design]! };
        return { transaction: 't', pages: [canvaPage(raw(draft), 1)] };
      case 'edit':
        for (const { element, find, replace } of body.edits)
          draft![element] = draft![element]!.replace(find, replace);
        return { page: canvaPage(raw(draft!), 1) };
      case 'save':
        saved[COPY] = draft!;
        return { ok: true };
      default:
        draft = null;
        return { ok: true };
    }
  }) as unknown as CanvaCall;
  return { saved, calls, call };
}
const make = (
  use: DocumentTemplate['use'],
  replies: Awaited<
    ReturnType<Parameters<typeof documentFromDesign>[0]['ask']>
  >[],
) => {
  const canva = account();
  const asked: DesignContext[] = [];
  return {
    ...canva,
    asked,
    result: documentFromDesign({
      ...{ canva: canva.call, template: template(use), name: 'Mine Acme' },
      ...{ application: crypto.randomUUID(), files: ['CV'], unfit: 'unfit' },
      ask: async (design) => {
        asked.push(design);
        return replies.shift()!;
      },
    }),
  };
};
const LONG = 'Work at Acme and then at many other places for years';

it('reads the design from a link', () => {
  expect(
    designIn('https://www.canva.com/design/DAHdKiL50Ww/abc/edit?x=1'),
  ).toBe('DAHdKiL50Ww');
  expect(designIn('DAHdKiL50Ww')).toBe('DAHdKiL50Ww');
  expect(designIn('https://www.canva.com/folder/x')).toBeNull();
});

it('changes only words that stand there exactly once', () => {
  const boxes = textBoxes([canvaPage(raw({ a: 'one two one', b: 'x' }), 1)]);
  const { valid, problems, texts } = checkEdits(boxes, [
    { box: 0, find: 'two', replace: '$& three' },
    { box: 0, find: 'one', replace: 'four' },
    { box: 1, find: 'y', replace: 'z' },
    { box: 9, find: 'y', replace: 'z' },
  ]);
  expect(valid).toHaveLength(1);
  expect(texts.get(0)).toBe('one $& three one');
  expect(problems).toHaveLength(3);
  expect(problems[0]).toContain('2 times');
});

it('notices text that runs into what stands below', () => {
  const page = (height: number, top = 125): CanvaPage => ({
    ...{ page: 1, height: 1123 },
    elements: [
      { id: 'a', top, left: 83, width: 410, height, text: 'x', size: 21.9 },
      { id: 'phone', top: 179, left: 98, width: 125, height: 16 },
      { id: 'photo', top: 31, left: 501, width: 210, height: 210 },
    ],
  });
  // Measured on a real CV: 5 px were left above the phone number.
  expect(misfits(page(26), page(49))).toMatchObject([{ element: 'a' }]);
  expect(misfits(page(26), page(40))).toEqual([]);
  // At the end of the page too.
  const end = (height: number) => page(height, 1080);
  expect(misfits(end(26), end(49))).toMatchObject([{ element: 'a' }]);
});

it('changes the copy, never the design itself', async () => {
  const { saved, calls, asked, result } = make('letter', [
    {
      answer: 'For Acme.',
      edits: [{ box: 1, find: 'Initech', replace: 'Acme' }],
    },
  ]);
  expect(await result).toMatchObject({
    remark: 'For Acme.',
    made: {
      ...{ design: COPY, dropped: 0 },
      changes: [{ before: 'Initech', after: 'Acme' }],
    },
  });
  expect(saved[ORIGINAL]).toEqual(start);
  expect(saved[COPY]).toEqual({ ...start, job: 'Work at Acme' });
  expect(
    calls.filter(({ design }) => design === ORIGINAL).map((call) => call.do),
  ).toEqual(['copy']);
  expect(asked[0]).toMatchObject({
    about: 'Only the subtitle.',
    boxes: [{ text: 'Student' }, { text: 'Work at Initech' }, { text: 'Kim' }],
  });
});

it('has texts that do not fit corrected', async () => {
  const { saved, asked, result } = make('letter', [
    { answer: '1', edits: [{ box: 1, find: start.job, replace: LONG }] },
    {
      answer: '2',
      edits: [{ box: 1, find: start.job, replace: 'Work at Acme' }],
    },
  ]);
  expect((await result).made?.changes).toHaveLength(1);
  expect(asked[1]!.problems?.[0]).toContain('too long');
  // Each round begins with the untouched text.
  expect(asked[1]!.boxes).toEqual(asked[0]!.boxes);
  expect(saved[COPY]!.job).toBe('Work at Acme');
});

it('leaves out what never fits in a CV, but sends no half-changed letter', async () => {
  const stubborn = () =>
    Array.from({ length: CANVA.rounds }, () => ({
      answer: '',
      edits: [
        { box: 0, find: 'Student', replace: 'Engineer' },
        { box: 1, find: start.job, replace: LONG },
      ],
    }));
  const cv = make('cv', stubborn());
  expect((await cv.result).made).toMatchObject({
    ...{ dropped: 1, changes: [{ after: 'Engineer' }] },
  });
  expect(cv.saved[COPY]).toEqual({ ...start, title: 'Engineer' });
  const letter = make('letter', stubborn());
  expect(await letter.result).toEqual({ made: null, remark: 'unfit' });
  expect(letter.saved[COPY]).toEqual(start);
});

it('uses no design the assistant leaves out', async () => {
  const { saved, result } = make('other', [
    { answer: '…', leaveOut: 'No place for it.' },
  ]);
  expect(await result).toEqual({ made: null, remark: 'No place for it.' });
  expect(saved[COPY]).toEqual(start);
});

it('takes changes only while there is a design', () => {
  const read = (more: object) =>
    readAgentReply(
      JSON.stringify({ edits: [{ box: 0, find: 'a', replace: 'b' }] }),
      {
        context: {
          global: { documents: '' },
          project: { documents: '' },
          ...more,
        },
      } as never,
    );
  expect(read({ design: {} })?.edits).toHaveLength(1);
  expect(read({})).toBeNull();
});

it('passes on nothing but changes of words', () => {
  const edit = (more: object) =>
    canvaRequestSchema.safeParse({
      ...{ do: 'edit', access: 'a', transaction: 't', page: 1, edits: [] },
      ...more,
    }).success;
  expect(edit({})).toBe(true);
  expect(edit({ operations: [{ type: 'delete_element' }] })).toBe(false);
  expect(canvaRequestSchema.safeParse({ do: 'share' }).success).toBe(false);
});

it('talks to Canva in its own way', async () => {
  const seen: { url: string; body: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body?: string }) => {
      seen.push({ url, body: init.body ?? '' });
      if (url.endsWith('/token'))
        return Response.json({
          ...{ access_token: 'A', refresh_token: 'R', expires_in: 14_400 },
        });
      if (url.startsWith('https://export-download.'))
        return new Response('%PDF-');
      const { id, method, params } = JSON.parse(init.body!);
      const result =
        method === 'initialize'
          ? {}
          : {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    params?.name === 'export-design'
                      ? {
                          job: {
                            urls: ['https://export-download.canva.com/x.pdf'],
                          },
                        }
                      : { document: { page: raw({ a: 'b' }) } },
                  ),
                },
              ],
            };
      return new Response(
        `event: message\ndata: ${JSON.stringify({ id, result })}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }),
  );
  const ask = (body: object) => canva('secret', 'https://app.example', body);
  expect(
    await ask({ do: 'login', code: 'c', verifier: 'v'.repeat(64) }),
  ).toMatchObject({ access: 'A', refresh: 'R' });
  expect(seen[0]!.body).toContain(
    encodeURIComponent('https://app.example/api/canva/callback'),
  );
  expect(await ask({ do: 'pdf', access: 'A', design: COPY })).toEqual({
    data: 'JVBERi0',
  });
  expect(
    await ask({
      ...{ do: 'edit', access: 'A', transaction: 't', page: 1 },
      edits: [{ element: 'a', find: 'a', replace: 'b' }],
    }),
  ).toMatchObject({ page: { elements: [{}, { id: 'a', text: 'b' }] } });
  expect(JSON.parse(seen.at(-1)!.body).params.arguments).toMatchObject({
    finalize: 'keep_open',
    operations: [
      { type: 'find_and_replace_text', locator_id: 'a', find_text: 'a' },
    ],
  });
  await expect(
    canva(undefined, 'https://app.example', {}),
  ).rejects.toMatchObject({ status: 503 });
});

it('serves only the owner, and hands the answer of the sign-in on', async () => {
  const owner = '11111111-1111-4111-8111-111111111111';
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ id: owner })),
  );
  const status = async (user: string) =>
    (
      await worker.fetch(
        new Request('https://app.example/api/canva', {
          method: 'POST',
          headers: {
            authorization: 'Bearer a.b.c',
            'content-type': 'application/json',
          },
          body: '{}',
        }),
        {
          ...{ SUPABASE_URL: 'https://db.example', CANVA_CLIENT_SECRET: 's' },
          ...{ APP_ORIGIN: 'https://app.example' },
          ...{ SUPABASE_SERVICE_ROLE_KEY: 'x', ASSISTANT_USER_ID: user },
        } as Parameters<typeof worker.fetch>[1],
        { waitUntil() {} } as unknown as Parameters<typeof worker.fetch>[2],
      )
    ).status;
  expect(await status('somebody-else')).toBe(403);
  // Let in; this request just asks for nothing.
  expect(await status(owner)).toBe(400);
  const page = canvaCallback();
  const nonce = /nonce-([\w-]+)/.exec(
    page.headers.get('content-security-policy')!,
  )![1];
  expect(await page.text()).toContain(`<script nonce="${nonce}">`);
});
