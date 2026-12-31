// The model the user picked for a place, and the longest each model may think;
// kept in this browser.
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import {
  plainModel,
  serviceOf,
} from '../../../packages/domain/src/ai-connection';
import { ownService, servicesNow } from './ai-services';
import {
  effortSchema,
  type Effort,
} from '../../../packages/domain/src/chat-models';

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const keep = (key: string, value: string) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Without storage nothing can be picked.
  }
};
const modelKey = (owner: string, scope: AgentScope) =>
  `back-on-track:model:${owner}:${scope}`;
/** What a question starts with in this place; none is the usual one. */
export const pickedModel = (owner: string, scope: AgentScope) =>
  read(modelKey(owner, scope));
export const keepModel = (owner: string, scope: AgentScope, id: string) =>
  keep(modelKey(owner, scope), id);

const mostKey = (owner: string, model: string) =>
  `back-on-track:most-effort:${owner}:${model}`;
/** The longest this model may think, in every chat; undefined: no limit. */
export const mostEffort = (owner: string, model: string): Effort | undefined =>
  effortSchema.safeParse(read(mostKey(owner, model))).data;
export const keepMostEffort = (owner: string, model: string, most: string) =>
  keep(mostKey(owner, model), most);
/**
 * Kept in place of a level: the model is not used, in any chat. For the user's
 * own service this is kept with its key, so it counts on all devices.
 */
export const OFF = 'off';
export const isOff = (owner: string, model: string) =>
  read(mostKey(owner, model)) === OFF ||
  (serviceOf(model) === 'own' &&
    !!ownService(servicesNow())?.off?.includes(plainModel(model)));
