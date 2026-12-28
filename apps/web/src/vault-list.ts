// A list stored in the encrypted vault whose changes show at once: saving
// goes through the vault's sync queue, which can take seconds, so the screen
// uses the changed entries right away and the vault catches up behind it.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { PrivateVaultController } from './private-vault-controller';
import { followVault } from './vault-changes';

export function vaultList<T extends { id: string }>(
  path: string,
  field: string,
  schema: z.ZodType<T>,
  /**
   * The user's decision on an entry (never its content), or null. An entry
   * that is nothing but a decision is noted whole. It is noted
   * on this device until the vault has it, so closing the page right after a
   * click does not lose it.
   */
  decision: (row: T) => Partial<T> | null,
) {
  const noteKey = `back-on-track:unsaved:${path}`;
  const notes = (): Record<string, Partial<T>> => {
    try {
      return JSON.parse(localStorage.getItem(noteKey) ?? '{}');
    } catch {
      return {};
    }
  };
  const note = (change: (all: Record<string, Partial<T>>) => void) => {
    try {
      const all = notes();
      change(all);
      if (Object.keys(all).length)
        localStorage.setItem(noteKey, JSON.stringify(all));
      else localStorage.removeItem(noteKey);
    } catch {
      // Without local storage only this safety net is missing.
    }
  };
  const event = `back-on-track:changed:${path}`;
  const notify = (reload: boolean) =>
    window.dispatchEvent(new CustomEvent(event, { detail: reload }));
  /** Entries changed here in this session, per unlocked vault. */
  let local = new WeakMap<PrivateVaultController, Map<string, T>>();
  const waiting = new Map<PrivateVaultController, Map<string, T>>();
  const saving = new Map<PrivateVaultController, Promise<void>>();
  const parse = (raw: unknown) =>
    z.object({ [field]: z.array(schema) }).parse(raw)[field] as T[];

  /** Forgets the notes of stored entries, unless they changed again. */
  function settled(rows: T[]) {
    note((all) => {
      for (const row of rows)
        if (JSON.stringify(all[row.id]) === JSON.stringify(decision(row)))
          delete all[row.id];
    });
  }

  async function flush(vault: PrivateVaultController) {
    let failure: { error: unknown } | null = null;
    for (;;) {
      const batch = [...(waiting.get(vault)?.values() ?? [])].slice(0, 50);
      if (!batch.length) {
        // In one step with the check, so no change slips in between.
        saving.delete(vault);
        waiting.delete(vault);
        if (failure) throw failure.error;
        return;
      }
      for (const { id } of batch) waiting.get(vault)!.delete(id);
      try {
        await vault.api(path, 'PUT', batch);
        settled(batch);
      } catch (error) {
        // Offline, the vault keeps the change and sends it later. Only a
        // change it does not have is taken back on screen.
        const kept = await vault
          .peek(path)
          .then(parse)
          .catch(() => [] as T[]);
        const stored = new Map(kept.map((row) => [row.id, row]));
        const lost = batch.filter(
          (row) =>
            JSON.stringify(stored.get(row.id)) !==
            JSON.stringify(schema.parse(row)),
        );
        // A refused change is given up; any other is tried again next time.
        const status = (error as { status?: number } | null)?.status;
        if (!lost.length || status === 400 || status === 409) settled(batch);
        if (!lost.length) continue;
        for (const row of lost)
          if (local.get(vault)?.get(row.id) === row)
            local.get(vault)!.delete(row.id);
        notify(true);
        failure = { error };
      }
    }
  }

  /** Shows the entries at once; resolves when they are stored. */
  function save(vault: PrivateVaultController, rows: T[]): Promise<void> {
    if (!rows.length) return Promise.resolve();
    note((all) => {
      for (const row of rows) {
        const decided = decision(row);
        if (decided) all[row.id] = decided;
      }
    });
    const shown = local.get(vault) ?? new Map<string, T>();
    const queue = waiting.get(vault) ?? new Map<string, T>();
    for (const row of rows) {
      shown.set(row.id, row);
      queue.set(row.id, row);
    }
    local.set(vault, shown);
    waiting.set(vault, queue);
    notify(false);
    // Quick clicks after each other are stored together.
    const running = saving.get(vault);
    if (running) return running;
    const run = flush(vault);
    saving.set(vault, run);
    return run;
  }

  /** Saves decisions an earlier page could not store before it closed. */
  function resume(vault: PrivateVaultController, rows: T[]) {
    const all = notes();
    const changes = local.get(vault);
    const stored = new Map(rows.map((row) => [row.id, row]));
    const missed = Object.entries(all)
      .filter(([id]) => !changes?.has(id))
      // An entry the vault never got counts if the note holds all of it.
      .map(([id, noted]) => schema.safeParse({ ...stored.get(id), ...noted }))
      .flatMap(({ data }) => (data ? [data] : []));
    if (missed.length) void save(vault, missed).catch(() => {});
  }

  return {
    read: async (vault: PrivateVaultController) =>
      parse(await vault.api(path, 'GET')),
    save,
    /** All entries, kept current. */
    useList(vault: PrivateVaultController | null) {
      const [rows, setRows] = useState<T[]>([]);
      const [, redraw] = useState(0);
      useEffect(() => {
        if (!vault) {
          // Locked: nothing readable stays in memory.
          local = new WeakMap();
          setRows([]);
          return;
        }
        const { load, stop } = followVault(vault, path, (raw, from) => {
          const stored = parse(raw);
          if (from === 'copy') resume(vault, stored);
          // Everything changed here is stored, so the vault is right.
          if (from === 'news' && !saving.has(vault)) local.delete(vault);
          setRows(stored);
        });
        const changed = (message: Event) => {
          redraw((count) => count + 1);
          if ((message as CustomEvent<boolean>).detail) load();
        };
        window.addEventListener(event, changed);
        return () => {
          stop();
          window.removeEventListener(event, changed);
        };
      }, [vault]);
      if (!vault) return [];
      const changes = local.get(vault);
      if (!changes?.size) return rows;
      const known = new Set(rows.map(({ id }) => id));
      return [
        ...[...changes.values()].filter(({ id }) => !known.has(id)),
        ...rows.map((row) => changes.get(row.id) ?? row),
      ];
    },
  };
}
