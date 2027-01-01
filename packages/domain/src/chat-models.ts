// Which models a chat may use. What a model works with reaches whoever runs
// it: KIT, or the service the user entered themselves (of these, Privatemode
// cannot read it). Models of other companies are
// therefore only for the external agent, whose reach holds nothing of the rest
// of the account (`mayUsePaid`). Within this list the user picks where a
// question starts, and the agent may change the model while it works.
import { z } from 'zod';
import type { AgentScope } from './agent-scope';
import { ownModel, serviceOf, type OwnService } from './ai-connection';
import { modelHost } from './fair-use';
import { chatModelsOf } from './own-models';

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

/**
 * Whether KIT passes what this model gets on to another company. KIT's names
 * begin with the host or are aliases that end with it; of a host nobody here
 * knows the worst is assumed. The user's own service is their own choice.
 */
export const isExternal = (id: string) => {
  const host = modelHost(id.toLowerCase());
  return (
    serviceOf(id) === 'kit' && host !== 'KIT' && (!!host || id.includes('.'))
  );
};

/** Who runs a model and so gets what it is given. */
export const modelBy = (id: string) => modelHost(id) ?? 'KIT';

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
    own?: OwnService;
    external: { id: string; input: number; output: number }[];
  },
): OfferedModel[] {
  const named = (id: string) => ({ id, by: modelBy(id) });
  return [
    ...open.kit.map(named),
    ...(mayUsePaid(scope)
      ? open.external.map(({ id, input, output }) => ({
          ...named(id),
          ...{ input, output },
        }))
      : []),
    // Last, as there can be hundreds: see AGENT_MODELS.
    ...(open.own ? chatModelsOf(open.own) : []).map((model) => ({
      ...{ id: ownModel(model), by: open.own!.name },
    })),
  ];
}

/** So many are named to the agent with each step; the user can pick any. */
export const AGENT_MODELS = 60;
/** Sent as reference.models. */
export const modelsContextSchema = z.strictObject({
  current: z.string().max(200),
  /** Missing: as long as the model does by itself. */
  effort: effortSchema.optional(),
  available: z.array(offeredModelSchema).max(AGENT_MODELS),
  /** Dollars this question may still cost. */
  left: z.number().optional(),
});
export type ModelsContext = z.infer<typeof modelsContextSchema>;

export const MODELS_NOTE =
  'reference.models shows the model you run on ("current") and all models you may use here, with who runs them and, where they cost money, dollars per million tokens ("left" is what this question may still cost). "efforts" are the levels a model may think with here, "effort" the one of now. To change it return "model": "id" in a reply that goes on working: from the next step on that model continues with everything found so far. The same way "effort": "level", alone or with "model", changes how long it thinks before each step; you may take any level listed for that model. You may change both as often as it helps. When to do so is up to the user\'s instructions; where they say nothing, judge for yourself.';
