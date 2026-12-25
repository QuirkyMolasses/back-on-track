// Turns a document the assistant wrote into a PDF with real text, which
// application portals can read. The fonts are loaded only when needed.
import type { PDFFont, PDFPage } from 'pdf-lib';
import type { AgentDocument } from '../../../packages/domain/src/agent-document';
import regularUrl from '@expo-google-fonts/noto-sans/400Regular/NotoSans_400Regular.ttf?url';
import boldUrl from '@expo-google-fonts/noto-sans/700Bold/NotoSans_700Bold.ttf?url';

const PAGE = { width: 595.28, height: 841.89, margin: 54 } as const;

type Line = {
  text: string;
  size: number;
  bold?: boolean;
  indent?: number;
  bullet?: string;
  before: number;
  rule?: boolean;
};

const plain = (text: string) =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(
      /\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g,
      (_, label: string, url: string) => {
        const address = url.replace(/^mailto:|^tel:/, '');
        return label === address || /^(mailto|tel):/.test(url)
          ? label
          : `${label} (${address})`;
      },
    )
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<(https?:[^>]+|[^>\s]+@[^>\s]+)>/g, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\\([\\`*_{}[\]()#+.!|-])/g, '$1');

/** The lines of a Markdown text; what a letter or CV does not need is text. */
export function documentLines(markdown: string): Line[] {
  const lines: Line[] = [];
  let gap = 0;
  for (const raw of markdown.replace(/\r/g, '').split('\n')) {
    const text = raw.trimEnd();
    if (!text.trim()) {
      gap = 6;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(text);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(text);
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(text))
      lines.push({ text: '', size: 4, before: 4, rule: true });
    else if (/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(text)) continue;
    else if (heading) {
      const level = heading[1]!.length;
      lines.push({
        text: plain(heading[2]!),
        size: level === 1 ? 19 : level === 2 ? 13 : 11,
        bold: true,
        before: lines.length ? (level === 1 ? 14 : level === 2 ? 12 : 8) : 0,
      });
    } else if (item)
      lines.push({
        text: plain(item[3]!),
        size: 10.5,
        bullet: /\d/.test(item[2]!) ? item[2]! : '•',
        indent: 14 + Math.min(3, Math.floor(item[1]!.length / 2)) * 14,
        before: gap ? 4 : 2,
      });
    else
      lines.push({
        text: plain(
          /^\s*\|.*\|\s*$/.test(text)
            ? text
                .trim()
                .slice(1, -1)
                .split('|')
                .map((cell) => cell.trim())
                .filter(Boolean)
                .join('  ·  ')
            : text.replace(/^>\s?/, '').trim(),
        ),
        size: 10.5,
        before: gap || 2,
      });
    gap = 0;
  }
  return lines;
}

/** Words with their weight; ** and __ switch it. */
function words(text: string, bold: boolean) {
  let strong = false;
  return text
    .replace(/(^|\s)[*_]([^*_\s][^*_]*)[*_](?=\s|[.,;:!?)]|$)/g, '$1$2')
    .split(/(\*\*|__)/)
    .flatMap((part) => {
      if (part === '**' || part === '__') {
        strong = !strong;
        return [];
      }
      return part
        .split(/(\s+)/)
        .filter(Boolean)
        .map((word) => ({
          word: /^\s+$/.test(word) ? ' ' : word,
          bold: bold || strong,
        }));
    });
}

export async function documentPdf(
  document: AgentDocument,
  load = async (url: string) => (await fetch(url)).arrayBuffer(),
) {
  const [{ PDFDocument, rgb }, { default: fontkit }, regularData, boldData] =
    await Promise.all([
      import('pdf-lib'),
      import('@pdf-lib/fontkit'),
      load(regularUrl),
      load(boldUrl),
    ]);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(document.title);
  // Whole fonts: the subsets this library makes lack most letters on screen.
  const regular = await pdf.embedFont(regularData);
  const heavy = await pdf.embedFont(boldData);
  const font = (bold: boolean): PDFFont => (bold ? heavy : regular);
  const ink = rgb(0.12, 0.12, 0.12);
  let page: PDFPage = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - PAGE.margin;
  const room = (height: number) => {
    if (y - height >= PAGE.margin) return;
    page = pdf.addPage([PAGE.width, PAGE.height]);
    y = PAGE.height - PAGE.margin;
  };
  for (const line of documentLines(document.markdown)) {
    const { size, indent = 0 } = line;
    const height = size * 1.38;
    y -= line.before;
    // A heading is not left alone at the end of a page.
    room(line.bold ? height * 3 : height);
    if (line.rule) {
      page.drawLine({
        start: { x: PAGE.margin, y },
        end: { x: PAGE.width - PAGE.margin, y },
        thickness: 0.6,
        color: rgb(0.7, 0.7, 0.7),
      });
      y -= 4;
      continue;
    }
    const left = PAGE.margin + indent;
    const right = PAGE.width - PAGE.margin;
    if (line.bullet)
      page.drawText(line.bullet, {
        ...{ x: left - 12, y: y - size, size, font: regular, color: ink },
      });
    let x = left;
    for (const { word, bold } of words(line.text, Boolean(line.bold))) {
      let rest = word;
      while (rest) {
        const width = font(bold).widthOfTextAtSize(rest, size);
        if (x > left && x + width > right) {
          x = left;
          y -= height;
          room(height);
          if (rest === ' ') break;
          continue;
        }
        // A word wider than the page, such as a long address, is broken.
        let part = rest;
        while (
          part.length > 1 &&
          x + font(bold).widthOfTextAtSize(part, size) > right
        )
          part = part.slice(0, -1);
        page.drawText(part, {
          x,
          y: y - size,
          size,
          font: font(bold),
          color: ink,
        });
        x += font(bold).widthOfTextAtSize(part, size);
        rest = rest.slice(part.length);
      }
    }
    y -= height;
  }
  return pdf.save();
}
