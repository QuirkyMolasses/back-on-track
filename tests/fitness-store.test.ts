// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import {
  appendFitnessRequest,
  fitnessStorageKey,
  readFitnessReplica,
  receiveFitness,
  visibleFitness,
  writeFitnessReplica,
  type FitnessReplica,
} from '../apps/web/src/fitness-store';
import {
  applyFitnessRequest,
  startFitness,
  type FitnessRequest,
} from '../packages/domain/src/index';

const now = Date.parse('2026-11-26T12:00:00Z');
const fixture = (): FitnessReplica => ({
  snapshot: { revision: 1, state: startFitness('2026-11-26', 'Europe/Berlin') },
  pending: [],
});
const aerobic = (minutes: number, previous = 0): FitnessRequest => ({
  requestId: crypto.randomUUID(),
  action: { type: 'aerobic', date: '2026-11-26', minutes, previous },
});

it('persists offline requests and sound preferences separately for each account and local mode', async () => {
  const first = appendFitnessRequest(
    fixture(),
    aerobic(23.5),
    true,
    now,
  ).replica;
  await writeFitnessReplica(fitnessStorageKey('first-account'), first);
  const local = appendFitnessRequest(
    fixture(),
    {
      requestId: crypto.randomUUID(),
      action: { type: 'settings', fields: { sound: false } },
    },
    false,
    now,
  ).replica;
  await writeFitnessReplica(fitnessStorageKey(), local);
  const reopened = (await readFitnessReplica('first-account'))!;
  expect(reopened.pending).toEqual(first.pending);
  expect(visibleFitness(reopened, now)!.activities[0]!.aerobicMinutes).toBe(
    23.5,
  );
  expect(reopened.snapshot.state!.activities).toEqual([]);
  expect((await readFitnessReplica('local'))!.snapshot.state!.sound).toBe(
    false,
  );
  expect(await readFitnessReplica('second-account')).toBeNull();
});

it('acknowledges exactly one durable edit, retains later edits, and refuses a stale server snapshot', () => {
  const initial = fixture(),
    first = aerobic(20),
    second = aerobic(30, 20);
  const queued = appendFitnessRequest(
    appendFitnessRequest(initial, first, true, now).replica,
    second,
    true,
    now,
  ).replica;
  const saved = {
    revision: 2,
    state: applyFitnessRequest(initial.snapshot.state!, first, '2026-11-26')
      .state,
  };
  const merged = receiveFitness(queued, saved, first.requestId);
  expect(merged.pending.map((r) => r.requestId)).toEqual([second.requestId]);
  expect(visibleFitness(merged, now)!.activities[0]!.aerobicMinutes).toBe(30);
  expect(receiveFitness(merged, initial.snapshot).snapshot).toEqual(saved);
});

it('does not report success if the durable write fails or replace the last saved ledger', async () => {
  const key = 'quota-account',
    initial = fixture();
  await writeFitnessReplica(key, initial);
  const put = vi
    .spyOn(IDBObjectStore.prototype, 'put')
    .mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
  await expect(
    writeFitnessReplica(
      key,
      appendFitnessRequest(initial, aerobic(50), true, now).replica,
    ),
  ).rejects.toThrow('Storage full');
  put.mockRestore();
  expect(await readFitnessReplica(key)).toEqual(initial);
});

it('retains a committed ledger even if the optional cross-tab notification is blocked', async () => {
  const notification = vi
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
  const next = appendFitnessRequest(fixture(), aerobic(5), false, now).replica;
  await expect(
    writeFitnessReplica('notification-blocked', next),
  ).resolves.toBeUndefined();
  notification.mockRestore();
  expect(await readFitnessReplica('notification-blocked')).toEqual(next);
});
