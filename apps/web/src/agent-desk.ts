// What a chat may reach but was not handed yet: its table of contents, and
// what the agent opened from it (packages/domain/src/agent-brief.ts). Only
// what the chat has access to is ever put on the desk, so nothing else can
// be opened, whatever id the agent asks for.
import {
  briefIds,
  CONTENTS,
  type Brief,
  type Contents,
  type Opened,
} from '../../../packages/domain/src/agent-brief';
import {
  OTHER_MEMORY,
  type AgentContext,
  type OtherMemory,
} from '../../../packages/domain/src/agent';
import { matchScores } from '../../../packages/domain/src/knowledge';

export type Openable = {
  id: string;
  title: string;
  parts: string[];
  /** Numbers of the parts that are in the reference already. */
  shown?: number[];
};
/** A long text in parts that can be opened one by one. */
export const textParts = (text: string) =>
  text.match(/[\s\S]{1,4500}(?:\n|$)|[\s\S]{1,4500}/g) ?? [text];

type Excerpt = { text: string; source: number };

const short = (id: string) => id.slice(0, 8);
const title = (text: string) =>
  text.replace(/\s+/g, ' ').trim().slice(0, CONTENTS.title);

/** Documents by their own ids: source numbers can change between chats. */
export function openableDocuments(
  excerpts: Excerpt[],
  selected: Excerpt[],
  names: Map<number, string>,
  ids: Map<number, string>,
): Openable[] {
  const sent = new Set(selected.map(({ text }) => text));
  return [...names].map(([source, name]) => {
    const parts = excerpts
      .filter((excerpt) => excerpt.source === source)
      .map(({ text }) => text);
    return {
      id: `document:${short(ids.get(source) ?? String(source))}`,
      title: title(name),
      parts,
      shown: parts.flatMap((text, index) =>
        sent.has(text) ? [index + 1] : [],
      ),
    };
  });
}

export function agentDesk(options: {
  things: Openable[];
  /** Memories within reach, the best matching first. */
  memories: OtherMemory[];
  /** Those of them that are handed over from the start. */
  otherMemory: OtherMemory[];
  brief?: Brief;
}) {
  let { things, brief } = options;
  const fixed = things;
  let otherMemory = options.otherMemory;
  let opened: Opened = [];
  const handed = new Set(otherMemory.map(({ id }) => id));
  let wanted = new Set(briefIds(brief));
  let byId = new Map(things.map((thing) => [thing.id, thing]));
  const memories = new Map(
    options.memories.map((memory) => [`memory:${short(memory.id)}`, memory]),
  );

  /** Searches with words nothing contains, in a row. */
  let misses = 0;
  /** Where words stand in everything within reach, best match first. */
  function find(words: string) {
    const places = [
      ...things.flatMap(({ id, title, parts }) =>
        parts.map((text, index) => ({ id: `${id}#${index + 1}`, title, text })),
      ),
      ...[...memories].map(([id, memory]) => ({
        ...{ id, title: memory.place, text: memory.text },
      })),
    ];
    const wanted = words.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
    const scores = matchScores(places, wanted);
    const hits = places
      .map((place, index) => ({ ...place, score: scores[index]! }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, CONTENTS.found);
    misses = hits.length ? 0 : misses + 1;
    return hits.map(({ id, title, text }) => {
      const plain = text.toLowerCase();
      const at = wanted
        .map((word) => plain.indexOf(word))
        .filter((index) => index >= 0);
      const start = Math.max(0, Math.min(...(at.length ? at : [0])) - 100);
      return `${id} (${title.slice(0, 100)}): ${text
        .slice(start, start + 350)
        .replace(/\s+/g, ' ')}`;
    });
  }

  /**
   * Puts things on the desk; returns the titles of what is new there. Parts
   * shown already come `again` only when asked for: they may have been cut.
   */
  function open(ids: string[], again = true) {
    const found: string[] = [];
    for (const wish of ids.slice(0, CONTENTS.open)) {
      if (/^find:/i.test(wish.trim())) {
        const words = wish.trim().slice(5).trim();
        const key = `find:${words}`;
        if (!words || opened.some((entry) => entry.id === key)) continue;
        const hits = find(words);
        // A few other words may be tried, but not without an end.
        if (misses > 3) continue;
        opened = [
          ...opened,
          {
            id: key,
            title: `Found for "${words}"`,
            text: (hits.join('\n\n') || 'Nothing contains these words.').slice(
              0,
              5_000,
            ),
          },
        ];
        found.push(`"${words}" (${hits.length})`);
        continue;
      }
      const [id = '', number] = wish.trim().split('#');
      const memory =
        memories.get(id) ??
        (id.startsWith('memory:')
          ? memories.get(`memory:${short(id.slice(7))}`)
          : undefined);
      if (memory) {
        if (handed.has(memory.id)) continue;
        handed.add(memory.id);
        // First, so that they are the last to make room.
        otherMemory = [memory, ...otherMemory].slice(0, OTHER_MEMORY.entries);
        found.push(title(memory.text).slice(0, 80));
        continue;
      }
      const thing = byId.get(id);
      const part = Number(number ?? 1);
      const text = thing?.parts[part - 1];
      if (!thing || !text || (!again && thing.shown?.includes(part))) continue;
      const key = `${id}#${part}`;
      if (opened.some((entry) => entry.id === key)) continue;
      opened = [
        ...opened,
        { id: key, title: thing.title, text: text.slice(0, 5_000) },
      ];
      found.push(
        thing.parts.length > 1 ? `${thing.title} (${part})` : thing.title,
      );
    }
    // The oldest make room for new ones.
    let room: number = CONTENTS.openedChars;
    opened = opened
      .slice(-CONTENTS.opened)
      .reverse()
      .filter(({ text }) => (room -= text.length) >= 0)
      .reverse();
    return found;
  }

  function contents(): Contents {
    const listed = things.map(({ id, title, parts, shown = [] }) => ({
      id,
      title,
      ...(parts.length > 1 && { parts: parts.length }),
      ...(shown.length && {
        shown:
          shown.length === parts.length
            ? 'all'
            : shown.join(', ').slice(0, 200),
      }),
    }));
    const remembered = [...memories]
      .filter(([, memory]) => !handed.has(memory.id))
      .map(([id, memory]) => ({
        id,
        title: title(`${memory.place}: ${memory.text}`).slice(0, 100),
      }));
    // Neither many researches nor many memories push the others out.
    const research = listed.filter(({ id }) => id.startsWith('research:'));
    const notes = listed.filter(({ id }) => id.startsWith('note:'));
    const chats = listed.filter(({ id }) => id.startsWith('chat:'));
    const entries: Contents = [
      ...listed.filter(({ id }) => !/^(research|note|chat):/.test(id)),
      ...chats.slice(0, CONTENTS.chats),
      ...notes.slice(0, CONTENTS.entries / 4),
      ...remembered.slice(0, CONTENTS.entries / 2),
      ...research,
      ...notes.slice(CONTENTS.entries / 4),
      ...remembered.slice(CONTENTS.entries / 2),
      ...chats.slice(CONTENTS.chats),
    ];
    // What the brief points to must not fall off the end of the list.
    entries.sort((a, b) => Number(wanted.has(b.id)) - Number(wanted.has(a.id)));
    let room: number = CONTENTS.chars;
    return entries
      .filter(({ id, title }) => (room -= id.length + title.length) >= 0)
      .slice(0, CONTENTS.entries);
  }

  return {
    /** What the brief asked for with this message; opened at once. */
    prepared: open(
      (brief?.now ?? []).flatMap(({ ids }) => ids),
      false,
    ),
    open,
    /** Its newest summary, also from the middle of long work. */
    rewrite(next: Brief) {
      brief = next;
      wanted = new Set(briefIds(next));
    },
    /** Things that change while it works, besides those from the start. */
    lay(changing: Openable[]) {
      things = [...fixed, ...changing];
      byId = new Map(things.map((thing) => [thing.id, thing]));
    },
    available: () =>
      things.some(({ parts, shown = [] }) => shown.length < parts.length) ||
      [...memories.values()].some(({ id }) => !handed.has(id)),
    context: (): Pick<
      AgentContext,
      'contents' | 'opened' | 'otherMemory' | 'brief'
    > => ({
      contents: contents(),
      ...(opened.length && { opened }),
      ...(otherMemory.length && { otherMemory }),
      ...(brief && { brief }),
    }),
  };
}
export type AgentDesk = ReturnType<typeof agentDesk>;
