import { COURSE_CONTEXT_LIMIT } from '../../../packages/domain/src/course-learning';
import type { AgentContext } from '../../../packages/domain/src/agent';

type Excerpt = { text: string; scope: 'global' | 'project'; source: number };

export function approvedAgentContext(
  excerpts: Excerpt[],
  memory: {
    global: AgentContext['global']['memory'];
    project: AgentContext['project']['memory'];
  },
): AgentContext {
  const documents = (scope: Excerpt['scope']) =>
    excerpts
      .filter((part) => part.scope === scope)
      .map(({ text }) => text)
      .join('\n\n');
  return {
    global: { documents: documents('global'), memory: memory.global },
    project: { documents: documents('project'), memory: memory.project },
  };
}

export function documentExcerpts(
  text: string,
  source: number,
  scope: Excerpt['scope'],
): Excerpt[] {
  const excerpts: Excerpt[] = [];
  const size = 4_000;
  for (let begin = 0; begin < text.length;) {
    let end = Math.min(begin + size, text.length);
    if (end < text.length) {
      const boundary = Math.max(
        text.lastIndexOf('\n', end),
        text.lastIndexOf(' ', end),
      );
      if (boundary > begin + size / 2) end = boundary;
    }
    const part = text.slice(begin, end).trim();
    if (part)
      excerpts.push({ text: `[Source ${source}]\n${part}`, source, scope });
    begin = end;
  }
  return excerpts;
}

export function packCourseContext(
  excerpts: Excerpt[],
  limit = COURSE_CONTEXT_LIMIT,
) {
  const batches: Excerpt[][] = [];
  let parts: Excerpt[] = [];
  let length = 0;
  for (const excerpt of excerpts) {
    if (length && length + excerpt.text.length + 2 > limit) {
      batches.push(parts);
      parts = [];
      length = 0;
    }
    parts.push(excerpt);
    length += excerpt.text.length + 2;
  }
  if (parts.length) batches.push(parts);
  return batches;
}

/** Characters preselected by matching words; the agent opens the rest. */
export const DOCUMENT_START = 24_000;
/** Everything if it fits, otherwise a small selection to start from. */
export function startingExcerpts(
  excerpts: Excerpt[],
  question: string,
  sourceNames: Map<number, string>,
  limit: number,
) {
  return packCourseContext(excerpts, limit).length <= 1
    ? excerpts
    : contextForQuestion(
        excerpts,
        question,
        sourceNames,
        Math.min(limit, DOCUMENT_START),
      );
}

export function contextForQuestion(
  excerpts: Excerpt[],
  question: string,
  sourceNames: Map<number, string>,
  limit = COURSE_CONTEXT_LIMIT,
) {
  const batches = packCourseContext(excerpts, limit);
  if (batches.length <= 1) return batches[0] ?? [];
  const words = [
    ...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)),
  ].slice(0, 100);
  const ranked = excerpts
    .map((excerpt) => {
      const text = excerpt.text.toLowerCase();
      const title = (sourceNames.get(excerpt.source) ?? '').toLowerCase();
      const score = words.reduce(
        (total, word) =>
          total +
          Number(text.includes(word)) +
          2 * Number(title.includes(word)),
        0,
      );
      return { excerpt, score };
    })
    .sort((a, b) => b.score - a.score);
  return packCourseContext(
    ranked.map(({ excerpt }) => excerpt),
    limit,
  )[0]!;
}
