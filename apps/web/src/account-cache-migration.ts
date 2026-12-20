import { migrateFitnessReplica } from './fitness-store';
import { habitsStorageKey } from './habits-store';
import { timerStorageKey } from './pomodoro-store';
import { migrateCachedText } from './private-local-cache';
import { migrateWorkspaceReplicas } from './workspace-store';

export async function encryptAccountCaches(account: string, key: CryptoKey) {
  const workspace = `back-on-track:v1:${account}`;
  const habits = habitsStorageKey(account);
  const timer = timerStorageKey(account);
  const migrate = (slot: string, lock = slot) => {
    const run = () => migrateCachedText(account, slot, key);
    return navigator.locks ? navigator.locks.request(lock, run) : run();
  };
  await Promise.all([
    migrate(workspace),
    migrate(`${workspace}:recovery`),
    migrate(habits, `${habits}:store`),
    migrate(timer),
    migrate(`back-on-track:statistics-buffer:v1:${account}`),
    migrateWorkspaceReplicas(account, key),
    navigator.locks
      ? navigator.locks.request(`bot:fitness:${account}:store`, () =>
          migrateFitnessReplica(account, key),
        )
      : migrateFitnessReplica(account, key),
  ]);
}
