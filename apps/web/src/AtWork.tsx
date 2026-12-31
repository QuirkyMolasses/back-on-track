// Who is at work right now: the model that answers and the subagents.
import { plainModel } from '../../../packages/domain/src/ai-connection';
import type { Effort } from '../../../packages/domain/src/chat-models';
import { runBy } from './ai-services';
import type { ModelWork } from './chat-models';
import type { Helper } from './subagents';
import { stepText } from './AgentSteps';
import type { T } from './ui';

const LEVELS = {
  low: 'externalEffortLow',
  medium: 'externalEffortMedium',
  high: 'externalEffortHigh',
} as const;
export const effortText = (level: Effort, t: T) => t(LEVELS[level]);
/** A model by its name, with who runs it and how long it thinks. */
const about = ({ model, effort }: { model: string; effort?: Effort }, t: T) =>
  `(${runBy(model)})${effort ? ` · ${t('externalEffort')}: ${effortText(effort, t)}` : ''}`;
export const shortName = (id: string) =>
  plainModel(id).replace(/^[a-z]+\./, '');

export const ModelNow = ({ work, t }: { work: ModelWork; t: T }) => (
  <span className="model-now">
    <span aria-hidden="true" />
    {t('modelNow')}: <strong>{shortName(work.model)}</strong> {about(work, t)}
  </span>
);

/** How many subagents are at work, and what became of the others. */
export function HelperCount({ helpers, t }: { helpers: Helper[]; t: T }) {
  const count = (state: Helper['state']) =>
    helpers.filter((helper) => helper.state === state).length;
  return (
    <span>
      <strong>
        {t('helpersWorking').replace('{count}', String(count('working')))}
      </strong>
      {(['waiting', 'done', 'failed', 'stopped'] as const)
        .filter(count)
        .map(
          (state) =>
            ` · ${t(`helpers_${state}`).replace('{count}', String(count(state)))}`,
        )}
    </span>
  );
}

export function AtWork({
  work,
  helpers,
  t,
}: {
  work: ModelWork | null;
  helpers: Helper[];
  t: T;
}) {
  if (!work?.model && !helpers.length) return null;
  return (
    <section className="at-work" aria-label={t('atWork')}>
      {work?.model && !helpers.length && <ModelNow work={work} t={t} />}
      {helpers.length > 0 && (
        <>
          <p role="status">
            <HelperCount helpers={helpers} t={t} />
          </p>
          <ul>
            {helpers.map(({ title, state, model, effort, step }, index) => (
              <li key={index} className={state}>
                <strong>{title}</strong>
                <small>
                  {t(`helper_${state}`)}
                  {state !== 'waiting' &&
                    model &&
                    ` · ${shortName(model)} ${about({ model, effort }, t)}`}
                </small>
                {state === 'working' && step && <p>{stepText(step, t)}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
