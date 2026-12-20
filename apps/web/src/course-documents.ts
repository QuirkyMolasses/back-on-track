import { COURSE_DOCUMENT_LIMIT } from '../../../packages/domain/src/course-learning';
import type { T } from './ui';

export const courseFileTypes = '.pdf,.docx,.txt,.md,.csv';

async function pdfText(file: File, signal: AbortSignal) {
  const [{ GlobalWorkerOptions, getDocument }, { default: workerUrl }] =
    await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
  GlobalWorkerOptions.workerSrc = workerUrl;
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    disableFontFace: true,
    disableWorkerRendering: true,
    useWasm: false,
  });
  try {
    const pdf = await task.promise;
    const pages = [];
    let length = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) =>
          'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '',
        )
        .join('')
        .trim();
      page.cleanup();
      if (!text) continue;
      const labeled = `[Page ${number}]\n${text}`;
      pages.push(labeled);
      length += labeled.length + 2;
      if (length > COURSE_DOCUMENT_LIMIT) break;
    }
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}

async function docxText(file: File) {
  const { unzipSync } = await import('fflate');
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: ({ name, originalSize }) =>
      name === 'word/document.xml' && originalSize <= 8_000_000,
  });
  const content = archive['word/document.xml'];
  if (!content) throw new Error('DOCX document text is missing or too large.');
  const doc = new DOMParser().parseFromString(
    new TextDecoder().decode(content),
    'application/xml',
  );
  if (doc.querySelector('parsererror'))
    throw new Error('Invalid DOCX document.');
  return Array.from(doc.getElementsByTagNameNS('*', 'p'), (p) =>
    Array.from(
      p.getElementsByTagNameNS('*', 't'),
      (node) => node.textContent,
    ).join(''),
  ).join('\n');
}

export async function extractCourseDocument(
  file: File,
  signal: AbortSignal,
  t: T,
) {
  const extension = file.name.toLowerCase().split('.').pop();
  if (!extension || !courseFileTypes.split(',').includes(`.${extension}`))
    throw new Error(t('learnFileUnsupported'));
  if (file.size > 20 * 1024 * 1024) throw new Error(t('learnFileTooLarge'));
  let text: string;
  try {
    text =
      extension === 'pdf'
        ? await pdfText(file, signal)
        : extension === 'docx'
          ? await docxText(file)
          : await file.text();
  } catch {
    signal.throwIfAborted();
    throw new Error(t('learnFileUnreadable'));
  }
  signal.throwIfAborted();
  text = text.trim();
  if (!text || text.includes('\0')) throw new Error(t('learnFileEmpty'));
  if (text.length > COURSE_DOCUMENT_LIMIT)
    throw new Error(t('learnTextTooLarge'));
  return text;
}
