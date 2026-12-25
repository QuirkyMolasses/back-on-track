import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { documentLines, documentPdf } from '../apps/web/src/document-pdf';

const load = async (url: string) => {
  const bytes = await readFile(
    join(process.cwd(), url.slice(url.indexOf('/node_modules/'))),
  );
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
};
async function textOf(pdf: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const file = await getDocument({ data: pdf.slice() }).promise;
  const pages = [];
  for (let number = 1; number <= file.numPages; number++) {
    const { items } = await (await file.getPage(number)).getTextContent();
    pages.push(items.map((item) => ('str' in item ? item.str : '')).join(''));
  }
  return pages;
}

it('writes a CV as a PDF whose text can be read, in every alphabet it needs', async () => {
  const markdown = `# Yavuz Çağan

[me@example.org](mailto:me@example.org) · [GitHub](https://github.com/example)

---

## Erfahrung

**Werkstudent, Größe & Söhne** (2024 – heute)

- Schnittstellen in *TypeScript* gebaut
- İstanbul, Łódź, €5.000
  - nested

| Sprache | Niveau |
| --- | --- |
| Deutsch | C1 |

${'Ein langer Satz, der umbrochen werden muss. '.repeat(12)}`;
  const pdf = await documentPdf({ title: 'Lebenslauf', markdown }, load);
  if (process.env.PDF_OUT)
    await (
      await import('node:fs/promises')
    ).writeFile(process.env.PDF_OUT, pdf);
  const [page, ...more] = await textOf(pdf);
  expect(more).toEqual([]);
  for (const part of [
    'Yavuz Çağan',
    'me@example.org',
    'GitHub (https://github.com/example)',
    'Werkstudent, Größe & Söhne (2024 – heute)',
    'in TypeScript gebaut',
    'İstanbul, Łódź, €5.000',
    'Deutsch  ·  C1',
  ])
    expect(page!.replace(/\s+/g, ' ')).toContain(part.replace(/\s+/g, ' '));
  expect(page).not.toMatch(/\*\*|##|---|mailto/);
  // The whole font is in it: with the library's subsets the text could still
  // be read by programs, but most letters were not drawn.
  expect(pdf.length).toBeGreaterThan(400_000);
  // Small enough for the upload limits of application portals.
  expect(pdf.length).toBeLessThan(1_500_000);
});

it('goes on on a new page and breaks words that are too long', async () => {
  const pdf = await documentPdf(
    {
      title: 'Long',
      markdown: `${'x'.repeat(300)}\n\n${'- A point\n'.repeat(90)}The end`,
    },
    load,
  );
  const pages = await textOf(pdf);
  expect(pages.length).toBeGreaterThan(1);
  expect(pages[0]!.replace(/\s/g, '')).toContain('x'.repeat(300));
  expect(pages.at(-1)).toContain('The end');
  expect(documentLines('')).toEqual([]);
});
