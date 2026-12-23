// Web search and reading for the external team, through the paired browser
// extension. Shared by a team: a page two workers want is loaded once, and
// only addresses the team has really seen can be opened.
import { linksInText } from '../../../../packages/domain/src/web-links';
import { readPages, type ReadPage } from '../read-links';
import type { T } from '../ui';
import { searchWithExtension, WebSearchProblem } from '../web-search';
import { runPool } from './pool';

export type WebSource = { title: string; url: string };
export type WebWork = {
  results: string[];
  log: string[];
  sources: WebSource[];
};
export type WebTool = {
  /** false: missing or not allowed; no use in trying again. */
  readonly available: boolean;
  /** Makes the addresses in a text of the user readable. */
  allow: (text: string) => void;
  run: (
    searches: string[],
    reads: string[],
    signal: AbortSignal,
    onPhase?: (phase: 'searching' | 'reading', detail: string) => void,
  ) => Promise<WebWork>;
};

/** Requests to the extension at the same time, for the whole team. */
const PARALLEL = 3;
const TIMEOUT = 150_000;

export function createWebTool(options: {
  ids: string[];
  t: T;
  /** Ends with the whole task, not with one worker. */
  signal: AbortSignal;
  search?: typeof searchWithExtension;
  read?: typeof readPages;
}): WebTool {
  const { ids, t, signal: whole } = options;
  const search = options.search ?? searchWithExtension;
  const read = options.read ?? readPages;
  let problem = ids.length ? '' : t('assistantWebNoExtension');
  const seen = new Set<string>();
  const allow = (text: string) => {
    for (const url of addresses(text)) seen.add(url);
  };
  const slot = limit(PARALLEL);
  const known = new Map<string, Promise<unknown>>();
  /** Runs once per key; a failure may be tried again. */
  const once = <R>(key: string, run: () => Promise<R>): Promise<R> => {
    const running = known.get(key) as Promise<R> | undefined;
    if (running) return running;
    const started = slot(() => {
      whole.throwIfAborted();
      if (problem) throw new Error(problem);
      return run();
    });
    known.set(key, started);
    started.catch(() => known.delete(key));
    return started;
  };
  const reason = (error: unknown) => {
    if (!(error instanceof WebSearchProblem))
      return error instanceof Error ? error.message : 'failed';
    if (error.reason === 'failed') return error.detail || 'failed';
    return (problem = t(
      error.reason === 'extension'
        ? 'assistantWebNoExtension'
        : 'assistantWebNoPermission',
    ));
  };

  const readOne = async (url: string) => {
    const { pages, failed } = await read(ids, [url], whole, t, true).catch(
      (error: unknown) => {
        // Extensions before 1.18 do not know about links.
        if (
          !(error instanceof WebSearchProblem) ||
          error.reason !== 'extension'
        )
          throw error;
        return read(ids, [url], whole, t);
      },
    );
    const page = pages[0];
    if (!page) throw new Error(failed[0]?.reason ?? 'failed');
    return page;
  };
  const page = ({ title, url, text }: ReadPage) =>
    `<page url="${url}">\n${title}\n${text}\n</page>`;

  return {
    get available() {
      return !problem;
    },
    allow,
    async run(searches, reads, signal, onPhase) {
      const log: string[] = [];
      const sources: WebSource[] = [];
      const queries = unique(searches).slice(0, 3);
      const wanted = unique(reads).slice(0, 3);
      const urls = wanted.filter((url) => seen.has(url));
      const results = wanted
        .filter((url) => !seen.has(url))
        .map(
          (url) =>
            `${url} was not opened: it is not in any result, note or message. Search for it first.`,
        );
      if (problem && (queries.length || urls.length))
        return { results: [...results, `The web: ${problem}`], log, sources };
      if (queries.length) onPhase?.('searching', queries.join(' · '));
      else if (urls.length)
        onPhase?.(
          'reading',
          urls.map((url) => new URL(url).hostname).join(', '),
        );
      const jobs = [
        ...queries.map((query) => ({ query, url: null })),
        ...urls.map((url) => ({ query: null, url })),
      ];
      const done = await runPool({
        tasks: jobs,
        workers: jobs.length,
        timeout: TIMEOUT,
        signal,
        run: async ({ query, url }) => {
          if (url !== null)
            return [await once(`read ${url}`, () => readOne(url))];
          return once(`search ${query.toLowerCase()}`, () =>
            search(ids, query, whole),
          );
        },
      });
      done.forEach((result, index) => {
        const { query, url } = jobs[index]!;
        const name = t(
          query === null ? 'externalLogRead' : 'externalLogSearch',
        );
        if (!result.ok) {
          const why = reason(result.error);
          log.push(`${name}: ${query ?? url} – ${why}`);
          results.push(
            query === null
              ? `${url} could not be read: ${why}`
              : `Search "${query}" failed: ${why}`,
          );
          return;
        }
        const pages: ReadPage[] = result.value;
        for (const found of pages) {
          seen.add(found.url);
          allow(found.text);
          for (const link of found.links ?? []) seen.add(link.url);
          sources.push({ title: found.title.slice(0, 300), url: found.url });
        }
        log.push(`${name}: ${query ?? (pages[0]!.title || url)}`);
        results.push(
          query === null
            ? page({
                ...pages[0]!,
                text:
                  pages[0]!.text +
                  (pages[0]!.links?.length
                    ? `\nLinks: ${pages[0]!.links
                        .slice(0, 40)
                        .map(({ text, url }) => `${text.slice(0, 80)} <${url}>`)
                        .join('; ')}`
                    : ''),
              })
            : `Search "${query}":\n${pages.map(page).join('\n')}`,
        );
      });
      return { results, log, sources };
    },
  };
}

const unique = (texts: string[]) => [
  ...new Set(texts.map((text) => text.trim()).filter(Boolean)),
];

/** All public addresses in a text (linksInText stops at three). */
function addresses(text: string) {
  return (text.match(/https:\/\/[^\s<>"'`]+/gi) ?? []).flatMap((url) =>
    linksInText(url),
  );
}

function limit(most: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <R>(run: () => Promise<R>): Promise<R> => {
    if (running >= most)
      // The one that ends hands its place on, so nobody slips in between.
      await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
