/** Text picked from a chat, as it stands in the message: "> " before each line. */
export const quoted = (text: string) =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

/** A message begun with picked text, taken apart again. */
export function unquoted(message: string) {
  const lines = message.split('\n');
  const end = lines.findIndex((line) => !line.startsWith('> '));
  const count = end < 0 ? lines.length : end;
  return {
    quote: lines
      .slice(0, count)
      .map((line) => line.slice(2))
      .join('\n'),
    text: lines.slice(count).join('\n').trim(),
  };
}

/** What the user wrote; lines beginning with "> " are shown as a quote. */
export function Quoted({ text }: { text: string | null }) {
  const parts: { quote: boolean; lines: string[] }[] = [];
  for (const line of (text ?? '').split('\n')) {
    const quote = line.startsWith('> ');
    const last = parts.at(-1);
    if (last?.quote === quote) last.lines.push(quote ? line.slice(2) : line);
    else parts.push({ quote, lines: [quote ? line.slice(2) : line] });
  }
  if (!parts.some(({ quote }) => quote)) return <p>{text}</p>;
  return parts.map(({ quote, lines }, index) => {
    const content = lines.join('\n').trim();
    if (!content) return null;
    return quote ? (
      <blockquote key={index}>{content}</blockquote>
    ) : (
      <p key={index}>{content}</p>
    );
  });
}
