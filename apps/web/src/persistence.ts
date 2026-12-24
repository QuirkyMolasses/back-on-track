import { createClient, navigatorLock } from '@supabase/supabase-js';
import { saveFile } from './native-app';
import {
  workspaceSchema,
  emptyWorkspace,
  type Workspace,
} from '../../../packages/domain/src/index';
export const cloud =
  import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY
    ? createClient(
        import.meta.env.VITE_SUPABASE_URL,
        import.meta.env.VITE_SUPABASE_ANON_KEY,
        {
          // Tabs share the stored session. Serialize refreshes so a rejected
          // duplicate cannot clear it before the successful refresh commits.
          auth: globalThis.navigator?.locks
            ? { lock: navigatorLock, lockAcquireTimeout: 30_000 }
            : undefined,
        },
      )
    : null;
export function loadLocal(key: string): {
  workspace: Workspace;
  error: string | null;
} {
  return parseStoredWorkspace(localStorage.getItem(key), key);
}
export function parseStoredWorkspace(
  text: string | null,
  key: string,
): ReturnType<typeof loadLocal> {
  if (!text) return { workspace: emptyWorkspace(), error: null };
  try {
    return { workspace: workspaceSchema.parse(JSON.parse(text)), error: null };
  } catch {
    return {
      workspace: emptyWorkspace(),
      error: `Lokale Daten ungültig. Original bleibt unter „${key}“ erhalten. Importiere ein gültiges Backup, bevor du weiterarbeitest.`,
    };
  }
}
export function saveLocal(key: string, workspace: Workspace) {
  localStorage.setItem(key, JSON.stringify(workspaceSchema.parse(workspace)));
}
export function downloadJson(value: unknown, name: string) {
  void saveFile(
    name,
    new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
  );
}
