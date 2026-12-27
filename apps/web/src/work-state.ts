// Everything the assistant has at hand while it works on a question, kept
// after every step, so that a reload or an outage costs nothing. It stays on
// this device, encrypted with the account's key; the short form for other
// cases is in the vault (pending-work.ts).
import {
  decryptVault,
  encryptVault,
} from '../../../packages/domain/src/vault-crypto';
import type { Ciphertext } from '../../../packages/domain/src/private-vault';
import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import type { LoopState } from './agent-loop';
import { singleStoreDatabase } from './indexed-db';

export type WorkState = {
  /** A state of another form is not used. */
  form: 1;
  question: string;
  loop: LoopState;
  steps: AgentStep[];
  /** For a side chat: what was said in the chat beside it. */
  before?: { question: string; answer: string }[];
};
type Row = { account: string; savedAt: number; content: Ciphertext };
const KEPT = 7 * 86_400_000;

// Its name has it cleared with the rest on signing out (forget-device.ts).
const database = singleStoreDatabase('back-on-track-work', 'states');
async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction('states', mode);
    const request = action(transaction.objectStore('states'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}
const name = (account: string, id: string) => `${account}:${id}`;
const purpose = (account: string, id: string) => `work/${account}/${id}`;

export async function saveWorkState(
  key: CryptoKey,
  account: string,
  id: string,
  state: WorkState,
) {
  const content = await encryptVault(key, purpose(account, id), 1, state);
  const row: Row = { account, savedAt: Date.now(), content };
  await run('readwrite', (store) => store.put(row, name(account, id)));
}
/** null when there is none that can be used; the work then starts anew. */
export async function readWorkState(
  key: CryptoKey,
  account: string,
  id: string,
): Promise<WorkState | null> {
  try {
    const row = (await run('readonly', (store) =>
      store.get(name(account, id)),
    )) as Row | undefined;
    if (!row || Date.now() - row.savedAt > KEPT) return null;
    const state = (await decryptVault(
      key,
      purpose(account, id),
      1,
      row.content,
    )) as WorkState;
    return state.form === 1 ? state : null;
  } catch {
    return null;
  }
}
export const removeWorkState = (account: string, id: string) =>
  run('readwrite', (store) => store.delete(name(account, id)));
/** Old states of work that failed and was never asked again. */
export async function forgetOldStates(account: string) {
  const [names, rows] = await Promise.all([
    run('readonly', (store) => store.getAllKeys()),
    run('readonly', (store) => store.getAll() as IDBRequest<Row[]>),
  ]);
  for (const [index, row] of rows.entries())
    if (row.account === account && Date.now() - row.savedAt > KEPT)
      await run('readwrite', (store) => store.delete(names[index]!));
}
