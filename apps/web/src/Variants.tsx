// Ways of putting a request together, part by part.
import { useState } from 'react';
import {
  CONTEXT_PARTS,
  CURRENT,
  type ContextPlan,
} from '../../../packages/domain/src/context-plan';
import {
  isBuiltIn,
  variantSchema,
  type Variant,
} from '../../../packages/domain/src/experiment';
import { forgetVariant, variantList } from './experiments';
import type { MessageKey } from './i18n';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, Field, type T } from './ui';

const LABELS: Record<(typeof CONTEXT_PARTS)[number], MessageKey> = {
  summary: 'partSummary',
  memory: 'partMemory',
  excerpts: 'partExcerpts',
  order: 'partOrder',
  subagents: 'partSubagents',
};

export function Variants({
  vault,
  variants,
  t,
}: {
  vault: PrivateVaultController;
  variants: Variant[];
  t: T;
}) {
  const [name, setName] = useState('');
  const [plan, setPlan] = useState<ContextPlan>(CURRENT);
  const [error, setError] = useState('');
  const fail = (failure: unknown) => setError(errorText(failure));
  return (
    <section className="panel" aria-label={t('variantsTitle')}>
      <h2>{t('variantsTitle')}</h2>
      <p className="subtle">{t('variantsText')}</p>
      <ul className="plain-list">
        {variants.map((variant) => (
          <li key={variant.id}>
            <span>
              {variant.name}{' '}
              <small>
                {CONTEXT_PARTS.filter((part) => variant.plan[part])
                  .map((part) => t(LABELS[part]))
                  .join(' · ') || t('variantAsNow')}
              </small>
            </span>
            {!isBuiltIn(variant.id) && (
              <button
                type="button"
                className="text-button"
                aria-label={`${t('delete')}: ${variant.name}`}
                onClick={() =>
                  void forgetVariant(vault, variant.id).catch(fail)
                }
              >
                {t('delete')}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        aria-label={t('variantNew')}
        onSubmit={(event) => {
          event.preventDefault();
          const variant = variantSchema.safeParse({
            ...{ id: crypto.randomUUID(), name, plan },
            updatedAt: new Date().toISOString(),
          });
          if (
            !variant.success ||
            variants.some((one) => one.name === variant.data.name)
          )
            return setError(t('variantInvalid'));
          setError('');
          setName('');
          variantList.save(vault, [variant.data]).catch(fail);
        }}
      >
        <Field label={t('variantNew')}>
          <input
            maxLength={60}
            value={name}
            placeholder={t('variantName')}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <fieldset className="choices">
          <legend>{t('variantParts')}</legend>
          {CONTEXT_PARTS.map((part) => (
            <label key={part}>
              <input
                type="checkbox"
                checked={plan[part]}
                onChange={(event) =>
                  setPlan({ ...plan, [part]: event.target.checked })
                }
              />
              {t(LABELS[part])}
            </label>
          ))}
        </fieldset>
        <div className="button-row">
          <button type="submit" className="secondary">
            {t('variantSave')}
          </button>
        </div>
      </form>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
