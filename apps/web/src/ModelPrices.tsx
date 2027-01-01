import { useState } from 'react';
import { plainModel } from '../../../packages/domain/src/ai-connection';
import {
  CURRENCIES,
  modelPriceSchema,
  type ModelPrice,
} from '../../../packages/domain/src/measure';
import { deletePrice, priceList } from './prices';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, Field, type T } from './ui';

/** What each model costs: entered by the user, never guessed by the app. */
export function ModelPrices({
  vault,
  prices,
  models,
  t,
}: {
  vault: PrivateVaultController;
  prices: ModelPrice[];
  /** Models that can be picked, by the names the app uses. */
  models: string[];
  t: T;
}) {
  const [edited, setEdited] = useState<ModelPrice | null>(null);
  const [error, setError] = useState('');
  const act = (work: Promise<unknown>) => {
    setError('');
    work.catch((failure: unknown) => setError(errorText(failure)));
  };
  const number = (text: FormDataEntryValue | null) =>
    String(text ?? '').trim()
      ? Number(String(text).replace(',', '.'))
      : undefined;
  return (
    <section className="panel" aria-label={t('pricesTitle')}>
      <h2>{t('pricesTitle')}</h2>
      <p className="subtle">{t('pricesText')}</p>
      {prices.length > 0 && (
        <div className="measure-table">
          <table>
            <thead>
              <tr>
                <th scope="col">{t('measureModel')}</th>
                <th scope="col">{t('measureInput')}</th>
                <th scope="col">{t('measureCached')}</th>
                <th scope="col">{t('measureOutput')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {prices.map((price) => (
                <tr key={price.id}>
                  <th scope="row">{plainModel(price.id)}</th>
                  {[price.input, price.cached, price.output].map(
                    (amount, index) => (
                      <td key={index}>
                        {amount === undefined
                          ? '–'
                          : `${price.currency} ${amount}`}
                      </td>
                    ),
                  )}
                  <td>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setEdited(price)}
                    >
                      {t('edit')}
                    </button>{' '}
                    <button
                      type="button"
                      className="text-button"
                      aria-label={`${t('delete')}: ${plainModel(price.id)}`}
                      onClick={() => act(deletePrice(vault, price.id))}
                    >
                      {t('delete')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form
        key={edited?.id ?? prices.length}
        aria-label={t('pricesTitle')}
        onSubmit={(event) => {
          event.preventDefault();
          const entered = new FormData(event.currentTarget);
          const cached = number(entered.get('cached'));
          const price = modelPriceSchema.safeParse({
            id: entered.get('id'),
            currency: entered.get('currency'),
            input: number(entered.get('input')),
            ...(cached !== undefined && { cached }),
            output: number(entered.get('output')),
            updatedAt: new Date().toISOString(),
          });
          if (!price.success) return setError(t('pricesInvalid'));
          setEdited(null);
          act(priceList.save(vault, [price.data]));
        }}
      >
        <div className="form-grid">
          <Field label={t('measureModel')}>
            <select
              aria-label={t('measureModel')}
              name="id"
              defaultValue={edited?.id}
            >
              {[...new Set([...(edited ? [edited.id] : []), ...models])].map(
                (id) => (
                  <option key={id} value={id}>
                    {plainModel(id)}
                  </option>
                ),
              )}
            </select>
          </Field>
          <Field label={t('pricesCurrency')}>
            <select
              aria-label={t('pricesCurrency')}
              name="currency"
              defaultValue={edited?.currency ?? '€'}
            >
              {CURRENCIES.map((currency) => (
                <option key={currency}>{currency}</option>
              ))}
            </select>
          </Field>
          {(
            [
              ['input', 'measureInput'],
              ['cached', 'pricesCached'],
              ['output', 'measureOutput'],
            ] as const
          ).map(([name, label]) => (
            <Field key={name} label={t(label)}>
              <input
                name={name}
                inputMode="decimal"
                autoComplete="off"
                defaultValue={edited?.[name] ?? ''}
              />
            </Field>
          ))}
        </div>
        <div className="button-row">
          <button type="submit" className="secondary">
            {t('pricesSave')}
          </button>
        </div>
        {error && (
          <p className="alert error" role="alert">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
