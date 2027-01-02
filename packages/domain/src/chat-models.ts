// Which models a chat may use. What a model works with reaches whoever runs
// it: a service the user entered themselves (of these, Privatemode cannot read
// it). Models of other companies that KIT passes things on to are
// therefore only for the external agent, whose reach holds nothing of the rest
// of the account (`mayUsePaid`). Within this list the user picks where a
// question starts, and the agent may change the model while it works.
import { z } from 'zod';
import type { AgentScope } from './agent-scope';
import { markedModel, serviceOf, type AiService } from './ai-connection';
import { modelHost, passedOn } from './fair-use';
import { chatModelsOf, isKit } from './own-models';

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
 * begin with the host or are aliases that end with it. Any other service is
 * the user's own choice.
 */
export const isExternal = (id: string) =>
  isKit({ id: serviceOf(id) }) && passedOn(id);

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
  services: AiService[],
  /** What KIT passes on to other companies now. */
  external: { id: string; input: number; output: number }[],
): OfferedModel[] {
  return services.flatMap((service) => [
    ...chatModelsOf(service).map((model) => ({
      id: markedModel(service.id, model),
      by: isKit(service) ? modelBy(model) : service.name,
    })),
    ...(isKit(service) && mayUsePaid(scope)
      ? external.map(({ id, input, output }) => ({
          ...{ id, by: modelBy(id) },
          ...{ input, output },
        }))
      : []),
  ]);
}

/**
 * At most so many, in the same order: services with hundreds of models leave
 * the others their share.
 */
export function shared(models: OfferedModel[], most: number) {
  const turns = new Map<string, number>();
  const turn = new Map(
    models.map(({ id }) => {
      const service = serviceOf(id);
      const next = (turns.get(service) ?? 0) + 1;
      turns.set(service, next);
      return [id, next];
    }),
  );
  const kept = new Set(
    [...models]
      .sort((a, b) => turn.get(a.id)! - turn.get(b.id)!)
      .slice(0, most)
      .map(({ id }) => id),
  );
  return models.filter(({ id }) => kept.has(id));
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
