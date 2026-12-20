import {
  habitRequestSchema,
  habitsSnapshotSchema,
  finalizeHabitFreezes,
  todayInBerlin,
  addDays,
  type PaceHistoryEntry,
} from '../../../packages/domain/src/index';
import { ApiError, result, type Admin } from './env';
import { paceHistoryPage } from './statistics';
export async function habitsSnapshot(db: Admin, userId: string) {
  const today = todayInBerlin(),
    yesterday = addDays(today, -1);
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = habitsSnapshotSchema.parse(
      result(await db.rpc('habits_snapshot_v2', { owner_id: userId })),
    );
    const from = snapshot.habits
      .filter(
        (h) =>
          h.hideWhenBehind &&
          h.freezeCheckedThrough &&
          h.freezeCheckedThrough < yesterday,
      )
      .map((h) => h.freezeCheckedThrough!)
      .sort()[0];
    if (!from) return snapshot;
    const entries: PaceHistoryEntry[] = [];
    let before: string | null = null;
    do {
      const page = await paceHistoryPage(db, userId, before);
      entries.push(...page.entries);
      if (page.entries.some((entry) => entry.date <= from)) break;
      if (page.nextBefore && before && page.nextBefore >= before)
        throw new Error('Invalid history cursor');
      before = page.nextBefore;
    } while (before);
    const finalized = finalizeHabitFreezes(snapshot, entries, today);
    const saved = await db.rpc('record_habit_freezes', {
      owner_id: userId,
      expected_revision: snapshot.revision,
      checked_day: yesterday,
      freezes: finalized.habits
        .filter((h) => h.hideWhenBehind && h.freezeCheckedThrough === yesterday)
        .map((h) => ({ habitId: h.id, days: h.autoFrozenDays ?? [] })),
    });
    if (saved.error?.message.includes('habit_revision_conflict')) continue;
    return habitsSnapshotSchema.parse(result(saved));
  }
  throw new ApiError(
    409,
    'Gewohnheiten werden gerade auf einem anderen Gerät aktualisiert. Bitte erneut versuchen.',
  );
}
export async function changeHabits(db: Admin, userId: string, body: unknown) {
  const request = habitRequestSchema.parse(body);
  // Finalize the preceding days before a rule or program can change.
  await habitsSnapshot(db, userId);
  const response = await db.rpc('apply_habit_action_v2', {
    owner_id: userId,
    request_id: request.requestId,
    action: request.action,
  });
  if (
    response.error &&
    /future_completion|invalid_vacation_range|habit_limit|foreign_habit_id/.test(
      response.error.message,
    )
  )
    throw new ApiError(400, 'Ungültige Gewohnheit oder Datumsauswahl.');
  return habitsSnapshotSchema.parse(result(response));
}
