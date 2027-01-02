// Models of other companies in KIT's KI-Toolbox, which lists them without
// prices. Dollars per million tokens, from
// https://www.scc.kit.edu/en/services/ki-toolbox.php (27 December 2026).
// They only decide what a step may cost at most; what it did cost is reported
// by KIT with every answer. The aliases always point at KIT's current models.
import type { ExternalModel } from './external-agent';

/** Those KIT runs itself, from the same page; free, and offered in every chat. The first one answers where
 * the user says nothing else. */
export const KIT_OWN_MODELS = [
  'alias.complex-local',
  'alias.medium-local',
  'alias.simple-local',
];

export const KIT_EXTERNAL_MODELS: ExternalModel[] = [
  { id: 'alias.simple-claude', input: 0.11, output: 0.55 },
  { id: 'alias.simple-gpt', input: 0.12, output: 0.6 },
  { id: 'alias.medium-gpt', input: 1.2, output: 6 },
  { id: 'google.gemini-4-hydrogen', input: 1.65, output: 8.25 },
  { id: 'alias.medium-claude', input: 2.2, output: 11 },
  { id: 'alias.complex-gpt', input: 2.4, output: 12 },
  { id: 'google.gemini-4-neon', input: 3.3, output: 16.5 },
  { id: 'alias.complex-claude', input: 4.4, output: 22 },
];
