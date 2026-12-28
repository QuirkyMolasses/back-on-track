// Which models a chat may use. What a model works with reaches whoever runs
// it: KIT, or Privatemode, which cannot read it. Models of other companies are
// therefore only for the external agent, whose reach holds nothing of the rest
// of the account (`mayUsePaid`). Within this list the user picks where a
// question starts, and the agent may change the model while it works.
import { z } from 'zod';
import type { AgentScope } from './agent-scope';
import { isPrivatemode, PRIVATEMODE_MODELS } from './ai-connection';
import { modelHost } from './fair-use';

export const mayUsePaid = (scope: AgentScope) => scope === 'external';

/** How long a model thinks before it answers, from short to long. */
export const effortSchema = z.enum(['low', 'medium', 'high']);
export type Effort = z.infer<typeof effortSchema>;
/**
 * The levels a model knows, up to the most the user allows it. GLM has no
 * "medium": https://docs.privatemode.ai/models/overview/ (28 December 2026)
 */
export function effortsOf(model: string, most?: Effort): Effort[] {
  const levels = effortSchema.options;
  return levels
    .slice(0, most ? levels.indexOf(most) + 1 : undefined)
    .filter((level) => level !== 'medium' || !/glm/.test(model));
}

/** Who runs a model and so gets what it is given. */
export const modelBy = (id: string) =>
  isPrivatemode(id) ? 'Privatemode' : (modelHost(id) ?? 'KIT');

export const offeredModelSchema = z.strictObject({
  id: z.string().max(200),
  by: z.string().max(60),
  /** Dollars per million tokens; missing where it costs nothing here. */
  input: z.number().optional(),
  output: z.number().optional(),
  /** How long it may think here. */
  efforts: z.array(effortSchema).optional(),
});
export type OfferedModel = z.infer<typeof offeredModelSchema>;

/** Every model of a place, given what the saved keys open. */
export function offeredModels(
  scope: AgentScope,
  open: {
    /** Those KIT hosts itself. */
    kit: string[];
    privatemode: boolean;
    external: { id: string; input: number; output: number }[];
  },
): OfferedModel[] {
  const named = (id: string) => ({ id, by: modelBy(id) });
  return [
    ...open.kit.map(named),
    ...(open.privatemode ? PRIVATEMODE_MODELS.map(named) : []),
    ...(mayUsePaid(scope)
      ? open.external.map(({ id, input, output }) => ({
          ...named(id),
          ...{ input, output },
        }))
      : []),
  ];
}

/**
 * Those the agent may change to. A question the user started encrypted stays
 * encrypted: from Privatemode it only goes to Privatemode.
 */
export const switchable = (offered: OfferedModel[], start: string | null) =>
  isPrivatemode(start)
    ? offered.filter(({ id }) => isPrivatemode(id))
    : offered;

/** Sent as reference.models. */
export const modelsContextSchema = z.strictObject({
  current: z.string().max(200),
  /** Missing: as long as the model does by itself. */
  effort: effortSchema.optional(),
  available: z.array(offeredModelSchema).max(60),
  /** Dollars this question may still cost. */
  left: z.number().optional(),
});
export type ModelsContext = z.infer<typeof modelsContextSchema>;

export const MODELS_NOTE =
  'reference.models shows the model you run on ("current") and all models you may use here, with who runs them and, where they cost money, dollars per million tokens ("left" is what this question may still cost). "efforts" are the levels a model may think with here, "effort" the one of now. To change it return "model": "id" in a reply that goes on working: from the next step on that model continues with everything found so far. The same way "effort": "level", alone or with "model", changes how long it thinks before each step; you may take any level listed for that model. You may change both as often as it helps. When to do so is up to the user\'s instructions; where they say nothing, judge for yourself.';
