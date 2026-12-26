import type { AgentScope } from '../../../packages/domain/src/agent-scope';

/** Documents of a course are stored under its bare id. */
export const documentPlace = (scope: AgentScope) =>
  scope.startsWith('course:') ? scope.slice('course:'.length) : scope;
