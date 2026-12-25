import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import type { T } from './ui';

const labels = {
  memory: 'stepMemory',
  documents: 'stepDocuments',
  library: 'stepLibrary',
  read: 'externalLogRead',
  search: 'externalLogSearch',
  found: 'stepFound',
  retry: 'stepRetry',
  part: 'stepPart',
} as const satisfies Record<Exclude<AgentStep['kind'], 'thought'>, string>;

/** What the assistant did: open while it works, folded under its answer. */
export function AgentSteps({
  steps = [],
  live = false,
  t,
}: {
  steps?: AgentStep[];
  live?: boolean;
  t: T;
}) {
  if (!steps.length) return null;
  const list = (
    <ol className="agent-steps" aria-label={live ? t('stepsLive') : undefined}>
      {steps.map(({ kind, text }, index) => (
        <li key={index} className={kind === 'thought' ? 'thought' : undefined}>
          {kind === 'thought'
            ? text
            : `${t(labels[kind])}${text ? `: ${text}` : ''}`}
        </li>
      ))}
    </ol>
  );
  if (live) return list;
  return (
    <details className="external-details">
      <summary>
        {t('stepsDone').replace('{count}', String(steps.length))}
      </summary>
      {list}
    </details>
  );
}
