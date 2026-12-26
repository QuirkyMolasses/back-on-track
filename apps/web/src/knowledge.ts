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
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import type { Openable } from './agent-desk';
import type { PrivateVaultController } from './private-vault-controller';
import { vaultList } from './vault-list';

const list = (path: string) => ({
  path,
  ...vaultList(path, 'notes', knowledgeNoteSchema, () => null),
});
const shared = list('/api/knowledge');
const external = list('/api/knowledge/external');
/** The external agent keeps its own notes and does not see the others. */
export const knowledgeOf = (scope: AgentScope) =>
  scope === 'external' ? external : shared;
export const deleteNote = (
  vault: PrivateVaultController,
  scope: AgentScope,
  id: string,
) => vault.api(knowledgeOf(scope).path, 'DELETE', { id });

/** The notes as one chat sees them; those it writes are added at once. */
export function noteBox(
  vault: PrivateVaultController,
  stored: KnowledgeNote[],
  scope: AgentScope = 'personal',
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
        saved: knowledgeOf(scope).save(vault, notes),
      };
    },
  };
}
export type NoteBox = ReturnType<typeof noteBox>;
export const readNoteBox = (vault: PrivateVaultController, scope: AgentScope) =>
  knowledgeOf(scope)
    .read(vault)
    .then((notes) => noteBox(vault, notes, scope))
    // Never stops the assistant, and never writes over what it cannot read.
    .catch(() => null);
