/** Cuts between two words and shows it; what fits stays as it is. */
export function shorten(text: string, limit: number) {
  if (text.length <= limit) return text;
  const start = text.slice(0, limit - 1);
  const end = start.search(/\s+\S*$/);
  // Something without spaces, such as an address, is cut where it must be.
  return `${end > limit / 2 ? start.slice(0, end) : start.slice(0, -1)} …`;
}
