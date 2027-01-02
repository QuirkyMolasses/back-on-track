import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import type { Brief } from '../../../packages/domain/src/agent-brief';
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
  opened: 'stepOpened',
  trimmed: 'stepTrimmed',
  noted: 'stepNoted',
  wrote: 'externalLogWrote',
  model: 'stepModel',
  subagents: 'stepSubagents',
  reported: 'stepReported',
  stopped: 'stepStopped',
} as const satisfies Record<Exclude<AgentStep['kind'], 'thought'>, string>;

/** One step in words. */
export const stepText = ({ kind, text }: AgentStep, t: T) =>
  kind === 'thought' ? text : `${t(labels[kind])}${text ? `: ${text}` : ''}`;

/** What the assistant did: open while it works, folded under its answer. */
export function AgentSteps({
  steps = [],
  brief,
  live = false,
  t,
}: {
  steps?: AgentStep[];
  /** Its summary for itself; not part of the chat, but open to look at. */
  brief?: Brief;
  live?: boolean;
  t: T;
}) {
  if (!steps.length && !brief) return null;
  const list = steps.length > 0 && (
    <ol className="agent-steps" aria-label={live ? t('stepsLive') : undefined}>
      {steps.map((step, index) => (
        <li
          key={index}
          className={step.kind === 'thought' ? 'thought' : undefined}
        >
          {stepText(step, t)}
        </li>
      ))}
    </ol>
  );
  if (live) return list;
  if (!list) return brief ? <BriefView brief={brief} t={t} /> : null;
  return (
    <details className="external-details">
      <summary>
        {t('stepsDone').replace('{count}', String(steps.length))}
      </summary>
      {list}
      {brief && <BriefView brief={brief} t={t} />}
    </details>
  );
}

/** The agent's brief in plain words, folded in once more. */
export function BriefView({ brief, t }: { brief: Brief; t: T }) {
  const parts = [
    ['briefGoal', brief.goal ? [brief.goal] : []],
    ['briefKnown', brief.known],
    ['briefNext', brief.next],
    ['briefNow', brief.now.map(({ what }) => what)],
    [
      'briefLater',
      brief.later.map(({ when, what }) => (when ? `${when}: ${what}` : what)),
    ],
    ['briefQuestions', brief.questions],
    [
      'briefDropped',
      brief.dropped.map(({ what, why }) => (why ? `${what}: ${why}` : what)),
    ],
  ] as const;
  return (
    <details className="agent-brief">
      <summary>{t('brief')}</summary>
      <p className="hint">{t('briefHint')}</p>
      <dl>
        {parts
          .filter(([, lines]) => lines.some(Boolean))
          .map(([name, lines]) => (
            <div key={name}>
              <dt>{t(name)}</dt>
              {lines.filter(Boolean).map((line, index) => (
                <dd key={index}>{line}</dd>
              ))}
            </div>
          ))}
      </dl>
    </details>
  );
}
