import { z } from 'zod';
import {
  capturePaceHistory,
  paceHistoryEntrySchema,
  type Workspace,
} from '../../../packages/domain/src/index';

const storageKey = 'back-on-track:statistics:local:v1';
export function readLocalPaceHistory() {
  return z
    .array(paceHistoryEntrySchema)
    .parse(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
}
export function recordLocalPaceHistory(workspace: Workspace, now = new Date()) {
  const entries = readLocalPaceHistory();
  if (!workspace.courses.length && !entries.length) return;
  const entry = capturePaceHistory(workspace.courses, undefined, now, true);
  localStorage.setItem(
    storageKey,
    JSON.stringify(
      [
        ...entries.filter((previous) => previous.date !== entry.date),
        entry,
      ].sort((a, b) => a.date.localeCompare(b.date)),
    ),
  );
}
