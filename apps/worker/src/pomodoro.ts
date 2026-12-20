import {
  pomodoroCommandSchema,
  pomodoroIntervalsSchema,
  pomodoroSnapshotSchema,
} from '../../../packages/domain/src/index';
import { ApiError, ensure, result, type Admin } from './env';

export async function pomodoroSnapshot(db: Admin, userId: string) {
  return pomodoroSnapshotSchema.parse(
    result(await db.rpc('pomodoro_snapshot_with_effort', { owner_id: userId })),
  );
}
export async function savePomodoro(db: Admin, userId: string, body: unknown) {
  const request = pomodoroCommandSchema.parse(body);
  const response = await db.rpc('save_pomodoro', {
    owner_id: userId,
    expected_revision: request.expectedRevision,
    device_id: request.deviceId,
    request_id: request.requestId,
    new_state: request.state,
    takeover: request.takeover,
  });
  if (response.error?.message.includes('pomodoro_'))
    throw new ApiError(
      409,
      'Der Timer wurde auf einem anderen Gerät geändert.',
    );
  result(response);
  return pomodoroSnapshot(db, userId);
}
export async function saveIntervals(db: Admin, userId: string, body: unknown) {
  const request = pomodoroIntervalsSchema.parse(body);
  const response = await db.rpc('save_study_intervals', {
    owner_id: userId,
    intervals: request.intervals,
  });
  if (
    response.error &&
    /future_interval|interval_start_conflict|invalid_intervals/.test(
      response.error.message,
    )
  )
    throw new ApiError(400, 'Ungültiger Lernzeit-Eintrag.');
  result(response);
  if (request.effort?.length)
    ensure(
      await db.rpc('save_study_effort', {
        owner_id: userId,
        samples: request.effort,
      }),
    );
  return pomodoroSnapshot(db, userId);
}
