// The one way the assistant works, in every chat and in goal sessions: it is
// asked, may search the web, open pages or things from its table of contents,
// and is asked again with what was found, until it answers. What differs between chats is only the memory
// they may reach (memoryAccess in packages/domain/src/agent.ts).
import type { StepLog } from '../../../packages/domain/src/agent-steps';
import {
  AGENT_LOOP,
  type AgentContext,
} from '../../../packages/domain/src/agent';
import {
  searchQueryFrom,
  type WebSource,
} from '../../../packages/domain/src/web-search';
import {
  linksInText,
  WEB_LINKS,
  type LinkedPage,
  type PageLink,
} from '../../../packages/domain/src/web-links';
import type { AgentDesk } from './agent-desk';
import { searchWithExtension, WebSearchProblem } from './web-search';
import type { runAgent } from './assistant-api';

/** What the user adds to a question while it is being answered. */
export type Additions = {
  /** Everything added so far; it counts as read from now on. */
  take: () => string[];
  /** Ends the adding; false if something has not been read yet. */
  close: () => boolean;
};
type Reply = Awaited<ReturnType<typeof runAgent>>;
type Found = Pick<
  AgentContext,
  | 'web'
  | 'links'
  | 'addresses'
  | 'canSearch'
  | 'searchProblem'
  | 'canOpen'
  | 'contents'
  | 'opened'
  | 'otherMemory'
  | 'brief'
  | 'added'
  | 'unsent'
>;
type Pages = {
  pages: (LinkedPage & { links?: PageLink[] })[];
  failed: { url: string; reason: string }[];
};

/** Told to the model, so it does not claim to have no search at all. */
const PROBLEMS = {
  extension:
    'The app cannot search on this device: it has no connected browser extension and is not the current Android app. With either of them it can.',
  permission:
    'The browser extension is not allowed to read websites yet; the user can allow it in the extension.',
  failed: 'The web could not be read this time.',
} as const;

/** The newest pages that fit; older ones make room. */
function newest<P extends { text: string }>(pages: P[], room: number) {
  const kept: P[] = [];
  for (const page of [...pages].reverse()) {
    room -= page.text.length;
    if (room < 0 && kept.length) break;
    kept.unshift(page);
  }
  return kept;
}

export async function workInSteps(options: {
  extensions: string[];
  /** Pages the user linked to, already read. */
  pages: (LinkedPage & { links?: PageLink[] })[];
  /** What the user wrote; only these words reach the search engine. */
  typed: string[];
  additions?: Additions;
  /** Searched when none of the agent's words are the user's. */
  fallback: string;
  /** What this chat may open besides the web. */
  desk: AgentDesk;
  steps: StepLog;
  signal: AbortSignal;
  read: (urls: string[]) => Promise<Pages>;
  phase?: (phase: 'searching' | 'reading' | 'sending') => void;
  ask: (found: Found) => Promise<Reply>;
}) {
  const { extensions, desk, steps, signal, phase } = options;
  let added: string[] = [];
  let unsent = '';
  let typed = options.typed;
  const web: WebSource[] = [];
  const links = [...options.pages];
  const searched: string[] = [];
  const opened = new Set(links.map(({ url }) => url));
  let failure: WebSearchProblem | null = null;
  let problem = extensions.length ? '' : PROBLEMS.extension;
  let able = extensions.length > 0;
  let opens = true;
  /** Nothing new came of the last reply. */
  let stuck = false;
  let limit: number = AGENT_LOOP.rounds;
  if (desk.prepared.length) steps.add('opened', desk.prepared.join(', '));
  /** Only addresses from the user or from pages: none the agent made up. */
  const addresses = () => {
    const known = new Map<string, string>();
    for (const url of typed.flatMap((text) => linksInText(text)))
      known.set(url, '');
    for (const { url, title } of web) known.set(url, title);
    for (const page of links)
      for (const { url, text } of page.links ?? [])
        if (!known.has(url)) known.set(url, text);
    for (const url of opened) known.delete(url);
    return known;
  };
  const failed = (error: unknown) => {
    signal.throwIfAborted();
    if (!(error instanceof WebSearchProblem)) throw error;
    failure = error;
    problem = PROBLEMS[error.reason];
    // Missing or not allowed: no use in trying again.
    if (error.reason !== 'failed') able = false;
  };
  for (let round = 1; ; round++) {
    const now = options.additions?.take() ?? [];
    if (now.length > added.length) {
      added = now;
      typed = [...options.typed, ...added];
      // Like a new question, it may need searches and pages of its own.
      stuck = false;
      opens = true;
      limit = round - 1 + AGENT_LOOP.rounds;
    }
    const shownLinks = newest(links, AGENT_LOOP.pages).slice(-AGENT_LOOP.links);
    const shownWeb = newest(web, AGENT_LOOP.pages).slice(-AGENT_LOOP.web);
    const list = [...addresses()].slice(0, AGENT_LOOP.addresses);
    const canGoOn = able && !stuck && round < limit;
    const canOpen = opens && round < limit && desk.available();
    const result = await options.ask({
      ...desk.context(),
      ...(added.length && { added }),
      ...(unsent && { unsent }),
      ...(canOpen && { canOpen: true as const }),
      ...(shownWeb.length && { web: shownWeb }),
      ...(shownLinks.length && {
        links: shownLinks.map(({ title, url, text }) => ({ title, url, text })),
      }),
      ...(canGoOn && { canSearch: true as const }),
      ...(canGoOn &&
        list.length && {
          addresses: list.map(([url, text]) => ({ url, text })),
        }),
      ...(problem && { searchProblem: problem.slice(0, 500) }),
    });
    signal.throwIfAborted();
    const wanted = (result.read ?? []).filter((url) => addresses().has(url));
    const online = canGoOn && (result.search || result.read?.length);
    if (!online && !(canOpen && result.open?.length)) {
      // Something was added while this answer was written: once more.
      if (options.additions && !options.additions.close()) {
        unsent = result.answer.slice(0, 24_000);
        phase?.('sending');
        continue;
      }
      return {
        result,
        web,
        links,
        failure: failure as WebSearchProblem | null,
        added,
      };
    }
    if (canOpen && result.open?.length) {
      const found = desk.open(result.open);
      if (found.length) steps.add('opened', found.join(', '));
      // Nothing there that it does not have already.
      else opens = false;
    }
    if (!online) continue;
    problem = '';
    let progressed = false;
    if (result.search) {
      const query = searchQueryFrom(result.search, typed, options.fallback);
      // The same words again would find the same pages.
      if (searched.includes(query))
        problem = `The app already searched for "${query}"; only words the user wrote can be searched.`;
      else {
        searched.push(query);
        progressed = true;
        phase?.('searching');
        steps.add('search', query);
        try {
          const pages = await searchWithExtension(extensions, query, signal);
          const fresh = pages.filter(
            ({ url }) => !web.some((page) => page.url === url),
          );
          web.push(...fresh);
          steps.add(
            'found',
            pages.map(({ title, url }) => title || url).join(', ') || '–',
          );
          if (!pages.length)
            problem = `The app searched the web for "${query}". It found no pages.`;
        } catch (error) {
          failed(error);
          steps.add('found', '–');
        }
      }
    }
    if (wanted.length && able) {
      progressed = true;
      phase?.('reading');
      const urls = wanted.slice(0, WEB_LINKS.count);
      urls.forEach((url) => opened.add(url));
      try {
        const { pages, failed: unread } = await options.read(urls);
        links.push(...pages);
        for (const page of pages) {
          opened.add(page.url);
          steps.add('read', page.title || page.url);
        }
        if (unread.length)
          problem = `Not readable: ${unread
            .map(({ url, reason }) => `${url} (${reason})`)
            .join(', ')}`;
      } catch (error) {
        failed(error);
      }
    } else if (result.read?.length && !wanted.length)
      problem ||=
        'These addresses were already read or are not in reference.addresses.';
    // Nothing new came of it: the next reply has to be the answer.
    if (!progressed) stuck = true;
    phase?.('sending');
  }
}
