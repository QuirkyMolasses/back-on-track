// How the saved states of experiments lie in the vault.
import { z } from 'zod';
import { EXPERIMENT } from '../../../packages/domain/src/experiment';

export const stateSchema = z.strictObject({
  /** The experiment; its web results have an entry of their own. */
  id: z.string().max(80),
  packed: z.string(),
  savedAt: z.iso.datetime(),
});
/** Two entries an experiment. */
export const stateList = {
  ...{ table: 'experiment_states', field: 'states' },
  ...{ schema: stateSchema, by: 'savedAt', kept: EXPERIMENT.states * 2 },
  deletable: true as const,
};
