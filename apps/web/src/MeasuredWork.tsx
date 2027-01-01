// What an answer took, for the agent and each of its subagents. What the app
// only estimates carries a mark, and what nobody reported is not filled in.
import { plainModel } from '../../../packages/domain/src/ai-connection';
import {
  costOf,
  partSizes,
  summed,
  type Cost,
  type Measured,
  type ModelPrice,
} from '../../../packages/domain/src/measure';
import type { MessageKey } from './i18n';
import { fill, type T } from './ui';

export const seconds = (ms: number, locale: string) =>
  `${(ms / 1_000).toLocaleString(locale, { maximumFractionDigits: 1 })} s`;
export function costText(cost: Cost, locale: string) {
  const amounts = Object.entries(cost.amounts).map(
    ([currency, amount]) =>
      `${currency} ${amount.toLocaleString(locale, {
        ...{ minimumFractionDigits: 2, maximumFractionDigits: 4 },
      })}`,
  );
  // A sum without some of the models would look like all of it.
  if (!amounts.length || cost.unknown.length)
    return amounts.length ? `≥ ${amounts.join(' + ')}` : '–';
  return `${cost.estimated ? '≈ ' : ''}${amounts.join(' + ')}`;
}

export function MeasuredWork({
  measured,
  prices,
  locale,
  t,
}: {
  measured: Measured;
  prices: ModelPrice[];
  locale: string;
  t: T;
}) {
  const number = (value: number) => value.toLocaleString(locale);
  const names = new Map(measured.work.map(({ who, title }) => [who, title]));
  const asked = [...new Set(measured.requests.map(({ who }) => who))];
  const rows = [
    ...asked.map((who) => ({
      who,
      name: who ? names.get(who) || who : t('measureAgent'),
      requests: measured.requests.filter((one) => one.who === who),
    })),
    ...(asked.length > 1
      ? [
          {
            ...{ who: undefined, name: t('measureTotal') },
            requests: measured.requests,
          },
        ]
      : []),
  ];
  const all = summed(measured);
  const cost = costOf(measured.requests, prices);
  const counts: [MessageKey, number][] = [
    ['measureSearches', all.searches],
    ['measureRead', all.read],
    ['measureOpened', all.opened],
    ['measureRetries', all.retries],
    ['measureFailures', all.failures],
  ];
  return (
    <div className="measured">
      <div className="measure-table">
        <table>
          <thead>
            <tr>
              {(
                [
                  'measureWho',
                  'measureModel',
                  'measureSteps',
                  'measureInput',
                  'measureCached',
                  'measureOutput',
                  'measureThinking',
                  'measureCost',
                  'measureTime',
                ] as const
              ).map((key) => (
                <th
                  key={key}
                  scope="col"
                  className={key === 'measureModel' ? 'text' : undefined}
                >
                  {t(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ who, name, requests }) => {
              const { tokens, ms } = summed(measured, who);
              const guess = tokens.estimated ? '≈ ' : '';
              /** Said for some requests only: it is at least that much. */
              const said = (value: number | null, unsaid: number) =>
                value === null
                  ? t('measureUnsaid')
                  : `${unsaid ? '≥ ' : ''}${number(value)}`;
              return (
                <tr key={who ?? 'all'}>
                  <th scope="row">{name}</th>
                  <td className="text">
                    {[
                      ...new Set(
                        requests.map(({ model, effort }) =>
                          [plainModel(model), effort]
                            .filter(Boolean)
                            .join(' · '),
                        ),
                      ),
                    ].join(', ')}
                  </td>
                  <td>{number(tokens.requests)}</td>
                  <td>{guess + number(tokens.input)}</td>
                  <td>{said(tokens.cached, tokens.cacheUnsaid)}</td>
                  <td>{guess + number(tokens.output)}</td>
                  <td>{said(tokens.thinking, tokens.thinkingUnsaid)}</td>
                  <td>{costText(costOf(requests, prices), locale)}</td>
                  <td>
                    {seconds(who === undefined ? measured.ms : ms, locale)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="subtle">
        {counts
          .map(([key, count]) => `${t(key)}: ${number(count)}`)
          .join(' · ')}
        {all.held > 500 &&
          ` · ${t('measureHeld')}: ${seconds(all.held, locale)}`}
      </p>
      {all.tokens.estimated > 0 && (
        <p className="subtle">
          {fill(t('measureEstimated'), {
            count: all.tokens.estimated,
            all: all.tokens.requests,
          })}
        </p>
      )}
      {cost.unknown.length > 0 && (
        <p className="subtle">
          {fill(t('measureNoPrice'), {
            models: cost.unknown.map(plainModel).join(', '),
          })}
        </p>
      )}
      <details>
        <summary>{t('measureParts')}</summary>
        <p className="subtle">{t('measurePartsText')}</p>
        <div className="measure-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{t('measurePart')}</th>
                <th scope="col">{t('measureMean')}</th>
                <th scope="col">{t('measureSteps')}</th>
              </tr>
            </thead>
            <tbody>
              {partSizes(measured.requests).map(({ name, mean, requests }) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{number(mean)}</td>
                  <td>{number(requests)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
