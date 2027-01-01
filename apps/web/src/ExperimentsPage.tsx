// For comparing how the assistant works: what its answers take, and what the
// models cost.
import { useEffect } from 'react';
import { refreshCredit, modelsAt, useModels } from './chat-models';
import { MeasuredWork } from './MeasuredWork';
import { useMeasured } from './measure';
import { ModelPrices } from './ModelPrices';
import { priceList } from './prices';
import { usePrivateVault } from './PrivateVault';
import type { PrivateVaultController } from './private-vault-controller';
import { VARIANTS } from '../../../packages/domain/src/experiment';
import type { Project } from '../../../packages/domain/src/index';
import { AssistantAccess } from './AssistantAccess';
import { InUse } from './Decision';
import { ExperimentResults } from './ExperimentResults';
import { ExperimentSetup } from './ExperimentSetup';
import {
  experimentList,
  ratingList,
  runList,
  taskList,
  variantList,
} from './experiments';
import { TestTasks } from './TestTasks';
import { Variants } from './Variants';
import type { Confirm, T } from './ui';
import './experiments.css';

type Shown = {
  projects: Project[];
  courses: { id: string; name: string }[];
  today: string;
  confirm: Confirm;
  locale: string;
  t: T;
};
export function ExperimentsPage({
  onSettings,
  ...shown
}: Shown & { onSettings: () => void }) {
  const { t } = shown;
  const { controller } = usePrivateVault();
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{t('experiments')}</h1>
          <p>{t('experimentsText')}</p>
        </div>
      </div>
      {controller ? (
        <>
          <AssistantAccess {...{ account: controller.account, onSettings, t }}>
            {(_, key) => (
              <Experiments
                {...shown}
                {...{ vault: controller, encryptionKey: key }}
              />
            )}
          </AssistantAccess>
          <Open vault={controller} {...shown} />
        </>
      ) : (
        <p className="alert info">{t('experimentsLocked')}</p>
      )}
    </>
  );
}

function Experiments({
  vault,
  encryptionKey,
  projects,
  courses,
  today,
  confirm,
  locale,
  t,
}: Shown & { vault: PrivateVaultController; encryptionKey: CryptoKey }) {
  const tasks = taskList.useList(vault);
  const experiments = experimentList.useList(vault);
  const runs = runList.useList(vault);
  const ratings = ratingList.useList(vault);
  const prices = priceList.useList(vault);
  const variants = [...VARIANTS, ...variantList.useList(vault)];
  useModels();
  const workspaces = [
    ...projects.map(({ id, name }) => ({ scope: `project:${id}`, name })),
    ...courses.map(({ id, name }) => ({ scope: `course:${id}`, name })),
  ];
  const places = [
    { scope: 'personal', name: t('agentPersonal') },
    ...workspaces,
    { scope: 'external', name: t('externalAgent') },
  ];
  const place = {
    ...{ vault, key: encryptionKey, projects, workspaces, today },
  };
  return (
    <>
      <InUse {...{ vault, t }} places={places} />
      <TestTasks
        {...{ vault, encryptionKey, tasks, confirm, t }}
        places={places}
      />
      <Variants {...{ vault, variants, t }} />
      <ExperimentSetup
        {...{ place, tasks, variants, experiments, runs, prices, locale, t }}
      />
      <ExperimentResults
        {...{ place, places, experiments, runs, ratings, prices }}
        {...{ locale, confirm, t }}
      />
    </>
  );
}

function Open({
  vault,
  locale,
  t,
}: {
  vault: PrivateVaultController;
  locale: string;
  t: T;
}) {
  const prices = priceList.useList(vault);
  const answers = useMeasured(vault.account);
  useModels();
  useEffect(() => void refreshCredit(vault.account, 60_000), [vault]);
  const models = [
    ...modelsAt(vault.account, ['external']).offered.map(({ id }) => id),
    ...answers.flatMap(({ measured }) =>
      measured.requests.map(({ model }) => model),
    ),
  ].filter(Boolean);
  return (
    <>
      <section className="panel" aria-label={t('measureTitle')}>
        <h2>{t('measureTitle')}</h2>
        <p className="subtle">{t('measureText')}</p>
        {!answers.length && <p>{t('measureNone')}</p>}
        {answers.map(({ id, question, place, at, partly, measured }) => (
          <details key={id} className="measured-answer">
            <summary>
              {question.replace(/\s+/g, ' ').slice(0, 120) || t('measureVoice')}{' '}
              <small>
                {place} ·{' '}
                {new Date(at).toLocaleTimeString(locale, {
                  timeStyle: 'short',
                })}
                {partly && ` · ${t('measurePartly')}`}
              </small>
            </summary>
            <MeasuredWork {...{ measured, prices, locale, t }} />
          </details>
        ))}
      </section>
      <ModelPrices {...{ vault, prices, models, t }} />
    </>
  );
}
