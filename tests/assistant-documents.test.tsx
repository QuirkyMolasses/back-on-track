// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Markdown } from '../apps/web/src/Markdown';
import {
  agentDocumentSchema,
  documentFileName,
} from '../packages/domain/src/agent-document';
import { agentResultSchema } from '../packages/domain/src/agent';
import { linksInText } from '../packages/domain/src/web-links';
import { answerReadLinks } from '../apps/extension/src/web-links';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Markdown', () => {
  it('renders headings, lists, tables, code and links', () => {
    const { container } = render(
      <Markdown
        text={[
          '# Eigenvalues',
          '',
          'A **scalar** with *direction* and `Av = λv`.',
          '',
          '- first',
          '  - nested',
          '- [x] done',
          '',
          '1. one',
          '2. two',
          '',
          '| Matrix | λ |',
          '| --- | ---: |',
          '| A | 2 |',
          '',
          '```',
          'print(1)',
          '```',
          '',
          '> quoted',
          '',
          'See [the page](https://example.org/eigen).',
        ].join('\n')}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Eigenvalues' })).toBeVisible();
    expect(container.querySelector('strong')).toHaveTextContent('scalar');
    expect(container.querySelector('em')).toHaveTextContent('direction');
    expect(container.querySelector('p code')).toHaveTextContent('Av = λv');
    expect(container.querySelector('ul ul li')).toHaveTextContent('nested');
    expect(container.querySelector('li.task')).toHaveTextContent('☑done');
    expect(container.querySelectorAll('ol li')).toHaveLength(2);
    expect(screen.getByRole('table')).toHaveTextContent('Matrixλ');
    expect(screen.getByRole('cell', { name: '2' })).toHaveStyle({
      textAlign: 'right',
    });
    expect(container.querySelector('pre code')).toHaveTextContent('print(1)');
    expect(container.querySelector('blockquote')).toHaveTextContent('quoted');
    expect(screen.getByRole('link', { name: 'the page' })).toHaveAttribute(
      'href',
      'https://example.org/eigen',
    );
  });

  it('shows HTML and unsafe links as plain text', () => {
    const { container } = render(
      <Markdown
        text={
          '<img src=x onerror=alert(1)> [click](javascript:alert(1)) <script>x</script>'
        }
      />,
    );
    expect(container.querySelector('img, script')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container).toHaveTextContent('<img src=x onerror=alert(1)> click');
  });
});

describe('written documents', () => {
  it('keeps a valid document and drops an invalid one', () => {
    const document = { title: 'Notes', markdown: '# Notes' };
    expect(
      agentResultSchema.parse({ answer: 'Done', proposals: [], document })
        .document,
    ).toEqual(document);
    expect(
      agentResultSchema.parse({
        answer: 'Done',
        proposals: [],
        document: { title: '', markdown: 7 },
      }).document,
    ).toBeUndefined();
    expect(agentDocumentSchema.safeParse({ title: 'x' }).success).toBe(false);
  });

  it('names the file after the title without path characters', () => {
    expect(documentFileName('Linear Algebra: Week 3/4')).toBe(
      'Linear Algebra Week 3 4.md',
    );
    expect(documentFileName('../..')).toBe('Document.md');
    expect(documentFileName('  ')).toBe('Document.md');
  });
});

describe('links in a question', () => {
  it('finds public HTTPS links without trailing punctuation', () => {
    expect(
      linksInText(
        'Read https://example.org/a. And (https://example.org/b) and https://example.org/a, http://plain.example, https://192.168.0.1/x, https://example.org/c https://example.org/d',
      ),
    ).toEqual([
      'https://example.org/a',
      'https://example.org/b',
      'https://example.org/c',
    ]);
  });

  it('reads pages as text and files as bytes, and reports failures', async () => {
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(true) },
    });
    const fetch = vi.fn(async (url: string) => {
      const respond = (body: BodyInit, type: string, status = 200) =>
        Object.defineProperty(
          new Response(body, { status, headers: { 'content-type': type } }),
          'url',
          { value: url },
        );
      if (url.endsWith('/page'))
        return respond(
          '<title>Page</title><main><p>Readable text</p></main>',
          'text/html; charset=utf-8',
        );
      if (url.endsWith('/file.pdf'))
        return respond(new Uint8Array([37, 80, 68, 70]), 'application/pdf');
      return respond('missing', 'text/html', 404);
    });
    vi.stubGlobal('fetch', fetch);
    const response = await answerReadLinks({
      kind: 'back-on-track/read-links',
      version: 1,
      nonce: '00000000-0000-4000-8000-000000000011',
      urls: [
        'https://example.org/page',
        'https://example.org/file.pdf',
        'https://example.org/gone',
      ],
    });
    expect(response).toMatchObject({
      ok: true,
      pages: [
        {
          url: 'https://example.org/page',
          title: 'Page',
          text: 'Readable text',
        },
        {
          url: 'https://example.org/file.pdf',
          file: { type: 'pdf', data: btoa('%PDF') },
        },
        { url: 'https://example.org/gone', error: 'The site answered 404.' },
      ],
    });
    for (const [, options] of fetch.mock.calls as unknown as [
      string,
      RequestInit,
    ][])
      expect(options.credentials).toBe('omit');
  });

  it('needs the web permission first', async () => {
    vi.stubGlobal('chrome', {
      permissions: { contains: vi.fn().mockResolvedValue(false) },
    });
    expect(
      await answerReadLinks({
        kind: 'back-on-track/read-links',
        version: 1,
        nonce: '00000000-0000-4000-8000-000000000012',
        urls: ['https://example.org/page'],
      }),
    ).toMatchObject({ ok: false, error: 'permission' });
  });
});
