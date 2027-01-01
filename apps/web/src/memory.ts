// The assistant's memory in the encrypted vault, and what a chat gets of it
// while it works (packages/domain/src/memory.ts).
import { useMemo } from 'react';
import {
  changeNotes,
  checkMemory,
  inReach,
  isChange,
  isPinnedFor,
  MEMORY,
  memoryNoteSchema,
  noteKey,
  notesAbout,
  noteTexts,
  pickForReview,
  rankNotes,
  withBeginning,
  type MemoryContext,
  type MemoryElement,
  type MemoryNote,
  type NoteChange,
  type OfferedNote,
} from '../../../packages/domain/src/memory';
import { LEAN_SIZE, LISTED } from '../../../packages/domain/src/context-plan';
import type {
  AgentScope,
  MemoryPlace,
} from '../../../packages/domain/src/agent-scope';
import { textParts, type Openable } from './agent-desk';
import { forgetOldMemory, oldMemoryCopied } from './old-memory';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const PATH = '/api/memory';
export const memoryList = vaultList(
  PATH,
  'notes',
  memoryNoteSchema,
  () => null,
);
/** All notes a workspace reaches, kept current. */
export function useMemoryNotes(
  vault: PrivateVaultController | null,
  scope: AgentScope,
) {
  const stored = memoryList.useList(vault);
  return useMemo(
    () => withBeginning(stored).filter(({ place }) => inReach(scope)(place)),
    [stored, scope],
  );
}
export async function deleteNote(vault: PrivateVaultController, id: string) {
  await vault.api(PATH, 'DELETE', { id });
  await forgetOldMemory(vault.account, id);
}
/** Takes back what an answer changed, unless it was changed again since. */
export async function undoChange(
  vault: PrivateVaultController,
  { before, after }: NoteChange,
) {
  const now = (await memoryList.read(vault)).find(({ id }) => id === after.id);
  // Read the same way, so that the order of the fields does not matter.
  if (JSON.stringify(now) !== JSON.stringify(memoryNoteSchema.parse(after)))
    throw new Error('This note was changed meanwhile.');
  if (before) await memoryList.save(vault, [before]);
  else await deleteNote(vault, after.id);
}

/** Changes of one note after each other are one change. */
export function joinChanges(first: NoteChange[], second: NoteChange[]) {
  const all = new Map(first.map((change) => [change.after.id, change]));
  for (const change of second)
    all.set(change.after.id, {
      before: all.has(change.after.id)
        ? all.get(change.after.id)!.before
        : change.before,
      after: change.after,
    });
  return [...all.values()].filter(isChange);
}

const listed = (note: MemoryNote) => ({
  id: noteKey(note.id),
  title:
    note.status === 'replaced'
      ? `${note.title} (replaced)`.slice(-160)
      : note.title.slice(0, 160),
});
/** The notes as one chat sees them; those it writes are added at once. */
export function noteBox(
  vault: PrivateVaultController,
  stored: MemoryNote[],
  scope: AgentScope = 'personal',
  /** Projects and courses it may write to besides its own. */
  others: MemoryPlace[] = [],
  /** Picks the notes due for a review. */
  random?: () => number,
) {
  const all = new Map(withBeginning(stored).map((note) => [note.id, note]));
  const reach = inReach(scope);
  const inside = () => [...all.values()].filter(({ place }) => reach(place));
  const review = pickForReview(inside(), Date.now(), random).map(
    ({ id }) => id,
  );
  const own: MemoryPlace = scope === 'personal' ? 'global' : scope;
  /** As they were: what it writes meanwhile does not change the choice. */
  const begun = inside();
  const places = [
    ...new Set<MemoryPlace>([own, 'global', scope, ...others]),
  ].filter(reach);
  /** Only the core and a few that fit; everything else can be opened. */
  const lookLean = (
    about: string,
    elements: MemoryElement[],
    form: NonNullable<MemoryContext['form']>,
  ) => {
    const notes = inside();
    const show = noteTexts(notes, elements);
    const entry = (note: MemoryNote) => ({
      id: noteKey(note.id),
      title: note.title,
      text: show(note).slice(0, MEMORY.entry),
    });
    const isMethod = ({ type, pinned }: MemoryNote) =>
      pinned && type === 'method';
    let room: number = LEAN_SIZE.noteChars;
    const pinned = begun
      .filter((note) => isPinnedFor(scope, note) && !isMethod(note))
      .sort(
        (a, b) =>
          Number(b.type === 'core') - Number(a.type === 'core') ||
          a.id.localeCompare(b.id),
      )
      .flatMap(({ id }) => all.get(id) ?? [])
      .map((note) => ({ note, shown: entry(note) }))
      .filter(
        ({ note, shown }) =>
          note.type === 'core' || (room -= shown.text.length) >= 0,
      );
    room = LEAN_SIZE.noteChars;
    const chosen = rankNotes(
      begun.filter(
        (note) =>
          note.status === 'current' &&
          !isMethod(note) &&
          !pinned.some((one) => one.note.id === note.id),
      ),
      about,
    )
      .filter(({ score }) => score > 0)
      .slice(0, LEAN_SIZE.notes)
      .flatMap(({ note }) => all.get(note.id) ?? [])
      .map((note) => ({ note, shown: entry(note) }))
      .filter(({ shown }) => (room -= shown.text.length) >= 0);
    const { errors, warnings } = checkMemory(notes, (id) => all.has(id));
    const repairs = [
      ...[...errors, ...warnings].map((problem) => `- ${problem}`),
      ...review.flatMap((id) => {
        const note = all.get(id);
        return note
          ? [`- Due for a review: ${note.title} (${noteKey(id)})`]
          : [];
      }),
    ];
    const method = notes.find(
      (note) => isPinnedFor(scope, note) && isMethod(note),
    );
    const there = new Set([...pinned, ...chosen].map(({ note }) => note.id));
    const context: MemoryContext = {
      total: begun.length,
      pinned: pinned.map(({ shown }) => shown),
      notes: chosen.map(({ shown }) => shown),
      check: { problems: [], review: [] },
      form,
      ...(form === 'listed' && method && { method: noteKey(method.id) }),
    };
    return {
      context,
      about: notesAbout(notes),
      things: [
        ...notes
          .filter((note) => form === 'listed' || !isMethod(note))
          .map((note): Openable => {
            const text = show(note);
            const parts = textParts(text);
            return {
              ...listed(note),
              parts,
              ...(there.has(note.id) &&
                text.length <= MEMORY.entry && {
                  shown: parts.map((_, index) => index + 1),
                }),
            };
          }),
        ...(form === 'listed' && repairs.length
          ? [
              {
                id: LISTED.check,
                title: 'What the app found to repair or review in the memory',
                parts: textParts(repairs.join('\n')),
                changes: true as const,
              },
            ]
          : []),
      ],
    };
  };
  return {
    /** The notes that fit best, and all of them to open. */
    look(
      about: string,
      elements: MemoryElement[] = [],
      form?: MemoryContext['form'],
    ) {
      if (form) return lookLean(about, elements, form);
      const notes = inside();
      const show = noteTexts(notes, elements);
      const entry = (note: MemoryNote) => ({
        id: noteKey(note.id),
        title: note.title,
        text: show(note).slice(0, MEMORY.entry),
      });
      const room = (limit: number) => {
        let left = limit;
        return ({ text }: { text: string }) => (left -= text.length) >= 0;
      };
      const ranked = rankNotes(
        notes.filter((note) => !isPinnedFor(scope, note)),
        about,
      );
      const { errors, warnings } = checkMemory(notes, (id) => all.has(id));
      const problems = [...errors, ...warnings];
      const more = problems.length - MEMORY.problems + 1;
      const context: MemoryContext = {
        total: ranked.length,
        pinned: notes
          .filter((note) => isPinnedFor(scope, note))
          // The method first: it must not be the one that finds no room.
          .sort(
            (a, b) =>
              Number(b.type === 'method') - Number(a.type === 'method') ||
              a.id.localeCompare(b.id),
          )
          .slice(0, 40)
          .map(entry)
          .filter(room(MEMORY.pinned)),
        notes: ranked
          // Those that fit first; the newest fill the room that is left.
          .filter(({ note }) => note.status === 'current')
          .slice(0, MEMORY.shown)
          .map(({ note }) => entry(note))
          .filter(room(MEMORY.chars)),
        check: {
          // How many there are, so that a cut list does not look like all.
          problems: (more > 1
            ? [
                ...problems.slice(0, MEMORY.problems - 1),
                `And ${more} more like these; they are named once these are repaired.`,
              ]
            : problems
          ).map((problem) => problem.slice(0, 700)),
          review: review.flatMap((id) => all.get(id) ?? []).map(entry),
        },
      };
      return {
        context,
        /** The notes linked to a document, chat or research. */
        about: notesAbout(notes),
        things: ranked.map(({ note }): Openable => ({
          ...listed(note),
          parts: textParts(show(note)),
        })),
      };
    },
    /** What changed; saving goes on behind the work. */
    save(
      offered: OfferedNote[],
      pages: Set<string>,
      elements: MemoryElement[] = [],
      here?: string,
    ) {
      const changes = changeNotes(offered, inside(), {
        ...{ places, pages, elements, here, place: own },
        savedAt: new Date().toISOString(),
      });
      const notes = changes.map(({ after }) => after);
      for (const note of notes) all.set(note.id, note);
      return { changes, saved: memoryList.save(vault, notes) };
    },
  };
}
export type NoteBox = ReturnType<typeof noteBox>;
export const readNoteBox = (
  vault: PrivateVaultController,
  scope: AgentScope,
  others: MemoryPlace[] = [],
  random?: () => number,
) =>
  oldMemoryCopied(vault)
    .then(() => memoryList.read(vault))
    .then((notes) => noteBox(vault, notes, scope, others, random))
    // Never stops the assistant, and never writes over what it cannot read.
    .catch(() => null);
