// One limit for everything a request carries. Each part has its own limit;
// when all of them are full together, the least important make room.
import {
  AGENT_LOOP,
  type AgentContext,
} from '../../../packages/domain/src/agent';
import { shorten } from '../../../packages/domain/src/shorten';

export const CONTEXT_BUDGET = { start: 240_000, least: 60_000 } as const;

/** In this order: found by matching words first, the conversation last. */
export function fitContext(context: AgentContext, budget: number) {
  const fitted: AgentContext = structuredClone(context);
  const excess = () => JSON.stringify(fitted).length - budget;
  const cut = (text: string) =>
    text.slice(0, Math.max(0, text.length - excess()));
  /** Takes entries away until it fits; `keep` stay in any case. */
  const thin = (
    list: unknown[] | undefined,
    end: 'first' | 'last',
    keep = 0,
  ) => {
    while (list && list.length > keep && excess() > 0)
      if (end === 'first') list.shift();
      else list.pop();
  };
  const steps = [
    () => {
      if (fitted.library)
        fitted.library.excerpts = cut(fitted.library.excerpts);
    },
    () => thin(fitted.memory?.check.review, 'last'),
    () => thin(fitted.memory?.notes, 'last', 3),
    () => {
      fitted.global.documents = cut(fitted.global.documents);
    },
    () => thin(fitted.library?.researches, 'last'),
    () => thin(fitted.web, 'first', 1),
    () => thin(fitted.links, 'first', 1),
    () => {
      fitted.project.documents = cut(fitted.project.documents);
    },
    () => thin(fitted.addresses, 'last'),
    () => thin(fitted.mail?.messages, 'last', 3),
    () => thin(fitted.contents, 'last'),
    () => thin(fitted.opened, 'first', 1),
    () => thin(fitted.subagents, 'first', 1),
    () => thin(fitted.history, 'first', 1),
    () => thin(fitted.projects, 'last'),
    () => {
      const last = fitted.history?.at(-1);
      if (last)
        last.answer = shorten(
          last.answer,
          Math.max(AGENT_LOOP.answer, last.answer.length - excess()),
        );
    },
  ];
  // Brief, task and the pinned notes always stay.
  for (const step of steps) if (excess() > 0) step();
  // What was cut is no longer there; the agent can open it.
  const cutAway = (['global', 'project'] as const).some(
    (place) => fitted[place].documents.length < context[place].documents.length,
  );
  const libraryCut =
    (fitted.library?.excerpts.length ?? 0) <
    (context.library?.excerpts.length ?? 0);
  for (const entry of fitted.contents ?? [])
    if (entry.id.startsWith('research:') ? libraryCut : cutAway)
      delete entry.shown;
  return fitted;
}
