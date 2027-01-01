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
import type { T } from './ui';
import './experiments.css';

export function ExperimentsPage({ locale, t }: { locale: string; t: T }) {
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
        <Open vault={controller} {...{ locale, t }} />
      ) : (
        <p className="alert info">{t('experimentsLocked')}</p>
      )}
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
