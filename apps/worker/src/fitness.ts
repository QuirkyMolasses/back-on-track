import {
  fitnessTimeZoneSchema,
  fitnessSnapshotSchema,
  fitnessResponseSchema,
  fitnessRequestSchema,
  startFitness,
  fitnessDate,
  advanceFitness,
  applyFitnessRequest,
  FitnessConflict,
  verifyFitnessBalances,
  type FitnessSnapshot,
} from '../../../packages/domain/src/index';
import { ApiError, result, type Admin } from './env';
const hash = async (value: unknown) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify(value)),
      ),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
export async function readFitness(
  db: Admin,
  userId: string,
  timeZone: string,
  now = Date.now(),
): Promise<FitnessSnapshot> {
  fitnessTimeZoneSchema.parse(timeZone);
  for (let i = 0; i < 8; i++) {
    const current = fitnessSnapshotSchema.parse(
      result(await db.rpc('fitness_snapshot', { owner_id: userId })),
    );
    const initial =
      current.state ?? startFitness(fitnessDate(timeZone, now), timeZone);
    const state = advanceFitness(initial, fitnessDate(initial.timeZone, now));
    if (current.state === state) return current;
    const saved = await db.rpc('commit_fitness', {
      owner_id: userId,
      expected_revision: current.revision,
      next_state: state,
    });
    if (saved.error?.message.includes('fitness_revision_conflict')) continue;
    const answer = result(saved) as Record<string, unknown>;
    return fitnessSnapshotSchema.parse(answer);
  }
  throw new ApiError(
    409,
    'Fitness is being updated on another device. Please retry.',
  );
}
export async function changeFitness(
  db: Admin,
  userId: string,
  body: unknown,
  now = Date.now(),
) {
  const request = fitnessRequestSchema.parse(body),
    requestHash = await hash(request.action);
  try {
    const receipt = await db.rpc('fitness_receipt', {
      owner_id: userId,
      request_id: request.requestId,
      request_hash: requestHash,
    });
    if (receipt.error) throw new Error(receipt.error.message);
    if (receipt.data !== null) {
      const prior = fitnessResponseSchema.parse(receipt.data);
      const current = await readFitness(db, userId, prior.state!.timeZone, now);
      return { ...current, outcome: prior.outcome };
    }
    for (let i = 0; i < 8; i++) {
      const current = fitnessSnapshotSchema.parse(
        result(await db.rpc('fitness_snapshot', { owner_id: userId })),
      );
      if (!current.state)
        throw new ApiError(409, 'Open Fitness before recording activity.');
      const changed = applyFitnessRequest(
        current.state,
        request,
        fitnessDate(current.state.timeZone, now),
      );
      if (!verifyFitnessBalances(changed.state))
        throw new Error('Fitness ledger verification failed');
      const response = await db.rpc('commit_fitness', {
        owner_id: userId,
        expected_revision: current.revision,
        next_state: changed.state,
        request_id: request.requestId,
        request_hash: requestHash,
        request_outcome: changed.outcome,
      });
      if (response.error?.message.includes('fitness_revision_conflict'))
        continue;
      return fitnessResponseSchema.parse(result(response));
    }
  } catch (error) {
    if (error instanceof FitnessConflict)
      throw new ApiError(409, error.message);
    if (
      error instanceof Error &&
      error.message.includes('fitness_request_reused')
    )
      throw new ApiError(
        409,
        'Fitness request id was already used with different data.',
      );
    if (error instanceof ApiError) throw error;
    if (
      error instanceof Error &&
      /Activity date|configuration is unavailable/.test(error.message)
    )
      throw new ApiError(400, error.message);
    throw error;
  }
  throw new ApiError(
    409,
    'Fitness is being updated on another device. Please retry.',
  );
}
