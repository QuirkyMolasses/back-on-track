// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PrivateVaultController } from '../apps/web/src/private-vault-controller';
import { vaultList } from '../apps/web/src/vault-list';

afterEach(() => {
  cleanup();
  localStorage.clear();
});
type Row = { id: string; read: boolean };
const schema = z.strictObject({ id: z.string(), read: z.boolean() });

function setup() {
  const stored = new Map<string, Row>(
    ['a', 'b', 'c'].map((id) => [id, { id, read: false }]),
  );
  const puts: { rows: Row[]; finish: (error?: Error) => void }[] = [];
  const vault = {
    revision: 1,
    listeners: new Set<() => void>(),
    peek: async () => ({ rows: [...stored.values()] }),
    api: vi.fn((_path: string, method: string, body?: Row[]) =>
      method === 'GET'
        ? Promise.resolve({ rows: [...stored.values()] })
        : new Promise((resolve, reject) =>
            puts.push({
              rows: body!,
              finish: (error) => {
                if (error) return reject(error);
                for (const row of body!) stored.set(row.id, row);
                resolve({ ok: true });
              },
            }),
          ),
    ),
  } as unknown as PrivateVaultController;
  const list = vaultList<Row>('/rows', 'rows', schema, ({ read }) =>
    read ? { read } : null,
  );
  const View = () => (
    <p>
      {list
        .useList(vault)
        .filter(({ read }) => !read)
        .map(({ id }) => id)
        .join(' ') || 'none'}
    </p>
  );
  return { list, vault, puts, stored, View };
}

it('shows a change at once and stores quick clicks together', async () => {
  const { list, vault, puts, stored, View } = setup();
  render(<View />);
  await screen.findByText('a b c');
  let saved: Promise<unknown> = Promise.resolve();
  act(() => {
    void list.save(vault, [{ id: 'a', read: true }]);
  });
  // The vault has not answered yet; the entry is already gone.
  expect(screen.getByText('b c')).toBeInTheDocument();
  act(() => {
    void list.save(vault, [{ id: 'b', read: true }]);
    saved = list.save(vault, [{ id: 'c', read: true }]);
  });
  expect(screen.getByText('none')).toBeInTheDocument();
  expect(puts).toHaveLength(1);
  puts[0]!.finish();
  await vi.waitFor(() => expect(puts).toHaveLength(2));
  expect(puts[1]!.rows.map(({ id }) => id)).toEqual(['b', 'c']);
  puts[1]!.finish();
  await saved;
  expect([...stored.values()].every(({ read }) => read)).toBe(true);
});

it('brings an entry back when it could not be stored, and still stores later ones', async () => {
  const { list, vault, puts, View } = setup();
  render(<View />);
  await screen.findByText('a b c');
  let saved: Promise<unknown> = Promise.resolve();
  act(() => {
    saved = list.save(vault, [{ id: 'a', read: true }]);
    void list.save(vault, [{ id: 'b', read: true }]).catch(() => {});
  });
  const failed = expect(saved).rejects.toThrow('refused');
  puts[0]!.finish(new Error('refused'));
  await vi.waitFor(() => expect(puts).toHaveLength(2));
  puts[1]!.finish();
  await failed;
  await screen.findByText('a c');
});

it('stores a decision whose page was closed before the vault had it', async () => {
  const first = setup();
  void first.list.save(first.vault, [{ id: 'a', read: true }]);
  expect(first.puts).toHaveLength(1);
  // The page closes here; a new page starts with the old stored entries.
  const { vault, puts, stored, View } = setup();
  render(<View />);
  await screen.findByText('b c');
  await vi.waitFor(() => expect(puts).toHaveLength(1));
  expect(puts[0]!.rows).toEqual([{ id: 'a', read: true }]);
  puts[0]!.finish();
  await vi.waitFor(() => expect(localStorage).toHaveLength(0));
  expect(stored.get('a')).toEqual({ id: 'a', read: true });
  expect(vault).toBeDefined();
});

it('shows what another device saved while the page stays open', async () => {
  const { list, vault, puts, stored, View } = setup();
  render(<View />);
  await screen.findByText('a b c');
  const received = () =>
    act(async () => {
      (vault as { revision: number }).revision++;
      for (const listener of vault.listeners) listener();
      await Promise.resolve();
    });
  stored.set('d', { id: 'd', read: false });
  await received();
  await screen.findByText('a b c d');
  // A decision made here and stored does not hide a later one from elsewhere.
  let saved: Promise<unknown> = Promise.resolve();
  act(() => {
    saved = list.save(vault, [{ id: 'a', read: true }]);
  });
  // While it is being stored, older content does not bring the entry back.
  await received();
  await screen.findByText('b c d');
  puts[0]!.finish();
  await act(() => saved);
  stored.set('a', { id: 'a', read: false });
  await received();
  await screen.findByText('a b c d');
  cleanup();
  expect(vault.listeners.size).toBe(0);
});
