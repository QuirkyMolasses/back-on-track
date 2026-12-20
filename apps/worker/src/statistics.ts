import { z } from 'zod';
import {
  capturePaceHistory,
  courseSchema,
  dateSchema,
  storedDocumentSchema,
  rawPaceHistoryEntrySchema,
  replayPaceHistoryEntry,
} from '../../../packages/domain/src/index';
import { result, type Admin } from './env';
import { pomodoroSnapshot } from './pomodoro';

export async function statisticsPage(
  db: Admin,
  userId: string,
  before: string | null,
) {
  return {
    ...(before === null ? { study: await pomodoroSnapshot(db, userId) } : {}),
    ...(await paceHistoryPage(db, userId, before, true)),
  };
}

export async function paceHistoryPage(
  db: Admin,
  userId: string,
  before: string | null,
  replay = false,
) {
  const page = z
    .object({
      entries: z.array(
        z.object({
          date: dateSchema,
          capturedAt: z.string().datetime(),
          courses: z.array(courseSchema),
          documents: z.array(storedDocumentSchema),
        }),
      ),
      nextBefore: dateSchema.nullable(),
      baseline: rawPaceHistoryEntrySchema.nullable().optional(),
    })
    .parse(
      result(
        await db.rpc(
          replay ? 'load_pace_history_replay' : 'load_pace_history',
          {
            owner_id: userId,
            before_day: before === null ? null : dateSchema.parse(before),
          },
        ),
      ),
    );
  const ordered = [...page.entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.capturedAt.localeCompare(b.capturedAt),
  );
  const previous = new Map(
    ordered.map((entry, index) => [
      entry.date,
      index ? ordered[index - 1]! : (page.baseline ?? null),
    ]),
  );
  return {
    entries: page.entries.map((entry) => ({
      ...(replay
        ? replayPaceHistoryEntry(entry, previous.get(entry.date) ?? null)
        : capturePaceHistory(
            entry.courses,
            entry.documents,
            new Date(entry.capturedAt),
          )),
      date: entry.date,
    })),
    nextBefore: page.nextBefore,
  };
}
