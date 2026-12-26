// The assistant's linked notes in the encrypted vault, and what a chat gets of
// them while it works.
import {
  knowledgeFor,
  knowledgeNoteSchema,
  newNotes,
  noteKey,
  noteText,
  rankNotes,
  type KnowledgeNote,
  type OfferedNote,
} from '../../../packages/domain/src/knowledge';
import type { Openable } from './agent-desk';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const PATH = '/api/knowledge';
export const knowledgeList = vaultList(
  PATH,
  'notes',
  knowledgeNoteSchema,
  () => null,
);
export const deleteNote = (vault: PrivateVaultController, id: string) =>
  vault.api(PATH, 'DELETE', { id });

/** The notes as one chat sees them; those it writes are added at once. */
export function noteBox(
  vault: PrivateVaultController,
  stored: KnowledgeNote[],
) {
  const all = new Map(stored.map((note) => [note.id, note]));
  return {
    /** The notes that fit best, and more of them to open. */
    look(about: string) {
      const notes = [...all.values()];
      const ranked = rankNotes(notes, about);
      return {
        context: knowledgeFor(notes, ranked),
        things: ranked.slice(0, 100).map(({ note }): Openable => ({
          id: noteKey(note.id),
          title: note.title,
          parts: [noteText(note, notes)],
        })),
      };
    },
    /** Returns the titles; saving goes on behind the work. */
    save(offered: OfferedNote[], pages: Set<string>) {
      const notes = newNotes(
        offered,
        [...all.values()],
        pages,
        new Date().toISOString(),
      );
      for (const note of notes) all.set(note.id, note);
      return {
        titles: notes.map(({ title }) => title),
        saved: knowledgeList.save(vault, notes),
      };
    },
  };
}
export type NoteBox = ReturnType<typeof noteBox>;
export const readNoteBox = (vault: PrivateVaultController) =>
  knowledgeList
    .read(vault)
    .then((notes) => noteBox(vault, notes))
    // Never stops the assistant, and never writes over what it cannot read.
    .catch(() => null);
