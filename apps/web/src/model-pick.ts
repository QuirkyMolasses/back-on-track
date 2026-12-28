// The model and effort the user picked for a place, kept in this browser.
import type { AgentScope } from '../../../packages/domain/src/agent-scope';

export type Pick = 'model' | 'effort';
const pickKey = (what: Pick, owner: string, scope: AgentScope) =>
  `back-on-track:${what}:${owner}:${scope}`;
/**
 * What was picked for this place in this browser. No model is the free one, no
 * effort what the model does by itself.
 */
export function picked(what: Pick, owner: string, scope: AgentScope) {
  try {
    return localStorage.getItem(pickKey(what, owner, scope));
  } catch {
    return null;
  }
}
export function keepPick(
  what: Pick,
  owner: string,
  scope: AgentScope,
  value: string,
) {
  try {
    if (value) localStorage.setItem(pickKey(what, owner, scope), value);
    else localStorage.removeItem(pickKey(what, owner, scope));
  } catch {
    // Without storage nothing can be picked.
  }
}
