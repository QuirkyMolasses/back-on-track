import { Fragment, memo, type ReactNode } from 'react';

/**
 * Renders the Markdown the assistant writes: headings, paragraphs, lists
 * (nested, numbered, with checkboxes), quotes, code, tables, rules, and
 * inline emphasis, code and links. It builds React elements only and never
 * inserts HTML, so text from the model cannot run code or load anything;
 * links open only http(s) and mail addresses.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  // Memoized: a chat re-renders on every keystroke and streamed word, but a
  // finished message's text does not change, so it is not parsed again.
  return <div className="markdown">{blocks(text.replace(/\r\n?/g, '\n'))}</div>;
});

/**
 * Markdown that is still being written. Finished blocks are kept as they are;
 * only the last one is parsed again when more text arrives, so a long answer
 * does not get slower the longer it becomes.
 */
export function StreamingMarkdown({ text }: { text: string }) {
  return (
    <div className="markdown-stream">
      {markdownParts(text).map((part, index) => (
        <Markdown key={index} text={part} />
      ))}
    </div>
  );
}

/** Splits text before headings and paragraphs, never inside code or lists. */
export function markdownParts(text: string): string[] {
  const parts: string[] = [];
  let part: string[] = [];
  let size = 0;
  let fence = '';
  let blank = false;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && blank && size > 600 && /^\S/.test(line) && !listItem(line)) {
      parts.push(part.join('\n'));
      part = [];
      size = 0;
    }
    if (mark) {
      if (!fence) fence = mark;
      else if (line.trim().startsWith(fence)) fence = '';
    }
    part.push(line);
    size += line.length + 1;
    blank = !line.trim();
  }
  parts.push(part.join('\n'));
  return parts;
}

type Line = { indent: number; text: string };

function blocks(source: string): ReactNode[] {
  const lines = source.split('\n');
  const out: ReactNode[] = [];
  let index = 0;
  const key = () => out.length;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (fence) {
      const code: string[] = [];
      index += 1;
      while (
        index < lines.length &&
        !lines[index]!.trim().startsWith(fence[1]!)
      )
        code.push(lines[index++]!);
      index += 1;
      out.push(
        <pre key={key()}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const Tag = `h${Math.min(heading[1]!.length + 1, 6)}` as 'h2';
      out.push(<Tag key={key()}>{inline(heading[2]!)}</Tag>);
      index += 1;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push(<hr key={key()} />);
      index += 1;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s{0,3}>/.test(lines[index]!))
        quoted.push(lines[index++]!.replace(/^\s{0,3}>\s?/, ''));
      out.push(
        <blockquote key={key()}>{blocks(quoted.join('\n'))}</blockquote>,
      );
      continue;
    }
    if (
      line.includes('|') &&
      index + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(
        lines[index + 1]!,
      )
    ) {
      const head = cells(line);
      const align = cells(lines[index + 1]!).map((cell) =>
        cell.startsWith(':') && cell.endsWith(':')
          ? 'center'
          : cell.endsWith(':')
            ? 'right'
            : undefined,
      );
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes('|'))
        rows.push(cells(lines[index++]!));
      out.push(
        <div key={key()} className="markdown-table">
          <table>
            <thead>
              <tr>
                {head.map((cell, column) => (
                  <th key={column} style={{ textAlign: align[column] }}>
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, number) => (
                <tr key={number}>
                  {head.map((_, column) => (
                    <td key={column} style={{ textAlign: align[column] }}>
                      {inline(row[column] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (listItem(line)) {
      const items: Line[] = [];
      const base = line.search(/\S/);
      const numbered = (text: string) => /\d/.test(listItem(text)![1]!);
      // A top-level item of the other kind (numbered or not) starts a new list.
      const otherList = (text: string) =>
        !!listItem(text) &&
        text.search(/\S/) <= base + 1 &&
        numbered(text) !== numbered(line);
      while (index < lines.length) {
        const next = lines[index]!;
        if (items.length && otherList(next)) break;
        if (!next.trim()) {
          // A blank line ends the list unless it continues after it.
          const after = lines[index + 1];
          if (
            after === undefined ||
            !(listItem(after) || /^\s{2,}\S/.test(after)) ||
            otherList(after)
          )
            break;
          index += 1;
          continue;
        }
        if (!listItem(next) && !/^\s{2,}\S/.test(next) && items.length) {
          // A plain line right after an item continues that item.
          if (/^\s*(#|>|```|\|)/.test(next)) break;
        }
        items.push({ indent: next.search(/\S/), text: next });
        index += 1;
      }
      out.push(<Fragment key={key()}>{list(items)}</Fragment>);
      continue;
    }
    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index]!.trim() &&
      !/^\s*(`{3,}|~{3,}|#{1,6}\s|>)/.test(lines[index]!) &&
      !listItem(lines[index]!)
    )
      paragraph.push(lines[index++]!.trim());
    if (!paragraph.length) {
      // A line no rule took (never expected): show it as it is.
      paragraph.push(lines[index++]!.trim());
    }
    out.push(
      <p key={key()}>
        {paragraph.map((part, number) => (
          <Fragment key={number}>
            {number > 0 && <br />}
            {inline(part)}
          </Fragment>
        ))}
      </p>,
    );
  }
  return out;
}

function listItem(line: string) {
  return /^\s*([-*+]|\d{1,9}[.)])\s+/.exec(line);
}

/** A list and the lists nested in it, from its lines. */
function list(lines: Line[]): ReactNode {
  const base = lines[0]!.indent;
  const first = listItem(lines[0]!.text)!;
  const ordered = /\d/.test(first[1]!);
  const items: { text: string; children: Line[] }[] = [];
  for (const line of lines) {
    const marker = listItem(line.text);
    if (marker && line.indent <= base + 1)
      items.push({ text: line.text.slice(marker[0].length), children: [] });
    else if (items.length) {
      const last = items.at(-1)!;
      if (marker) last.children.push(line);
      else if (last.children.length) last.children.push(line);
      else last.text += `\n${line.text.trim()}`;
    }
  }
  const Tag = ordered ? 'ol' : 'ul';
  const start = ordered ? Number.parseInt(first[1]!, 10) : undefined;
  return (
    <Tag start={start !== 1 ? start : undefined}>
      {items.map((item, number) => {
        const task = /^\[([ xX])\]\s+/.exec(item.text);
        const text = task ? item.text.slice(task[0].length) : item.text;
        return (
          <li key={number} className={task ? 'task' : undefined}>
            {task && (
              <span className="markdown-check" aria-hidden="true">
                {task[1] === ' ' ? '☐' : '☑'}
              </span>
            )}
            {text.split('\n').map((part, line) => (
              <Fragment key={line}>
                {line > 0 && <br />}
                {inline(part)}
              </Fragment>
            ))}
            {item.children.length > 0 && list(item.children)}
          </li>
        );
      })}
    </Tag>
  );
}

function cells(line: string) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

const INLINE =
  /(\\[\\`*_{}[\]()#+\-.!|~>])|(`+)([\s\S]*?[^`])\2(?!`)|\[([^\]]+)\]\(\s*(\S+?)\s*(?:"[^"]*")?\)|(\*\*|__)(?=\S)([\s\S]*?\S)\6|(\*|_)(?=\S)([\s\S]*?\S)\8(?![\w*])|~~(?=\S)([\s\S]*?\S)~~|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/;

/** Emphasis, code and links inside one block. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = text;
  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) {
      out.push(rest);
      break;
    }
    if (match.index > 0) out.push(rest.slice(0, match.index));
    const key = out.length;
    const [whole, escaped, , code, label, href, , strong, , em, strike, url] =
      match;
    if (escaped) out.push(escaped.slice(1));
    else if (code !== undefined) out.push(<code key={key}>{code.trim()}</code>);
    else if (label !== undefined)
      out.push(
        safeHref(href!) ? (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer">
            {inline(label)}
          </a>
        ) : (
          label
        ),
      );
    else if (strong !== undefined)
      out.push(<strong key={key}>{inline(strong)}</strong>);
    else if (em !== undefined) out.push(<em key={key}>{inline(em)}</em>);
    else if (strike !== undefined) out.push(<s key={key}>{inline(strike)}</s>);
    else if (url)
      out.push(
        <a key={key} href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>,
      );
    else out.push(whole);
    rest = rest.slice(match.index + whole.length);
  }
  return out;
}

function safeHref(href: string) {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(href).protocol);
  } catch {
    return false;
  }
}
