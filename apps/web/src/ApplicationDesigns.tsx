import { useState } from 'react';
import { Download, ExternalLink } from 'lucide-react';
import { documentFileName } from '../../../packages/domain/src/agent-document';
import type { ApplicationDraft } from '../../../packages/domain/src/applications';
import {
  designUrl,
  type ApplicationDesign,
} from '../../../packages/domain/src/canva';
import { vaultDecode } from '../../../packages/domain/src/vault-crypto';
import { canvaProblem } from './application-runner';
import { canvaOf, designList } from './canva';
import { saveFile } from './native-app';
import type { PrivateVaultController } from './private-vault-controller';
import { fill, type T } from './ui';

/** What was made from the user's Canva designs: every changed text. */
export function ApplicationDesigns({
  vault,
  draft,
  t,
}: {
  vault: PrivateVaultController;
  draft: ApplicationDraft;
  t: T;
}) {
  const designs = designList
    .useList(vault)
    // Those of earlier tries are out of date.
    .filter(
      ({ application, preparedAt }) =>
        application === draft.id && preparedAt >= draft.preparedAt,
    );
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState('');
  const download = async ({ id, design, name }: ApplicationDesign) => {
    setLoading(id);
    setError('');
    try {
      const { data } = await canvaOf(vault)({ do: 'pdf', design });
      await saveFile(
        documentFileName(name, 'pdf'),
        new Blob([vaultDecode(data)], { type: 'application/pdf' }),
      );
    } catch (failure) {
      setError(canvaProblem(failure, t));
    } finally {
      setLoading(null);
    }
  };
  return (
    <>
      {designs.map((made) => (
        <section key={made.id} aria-label={made.name}>
          <strong>{made.name}</strong>
          {made.dropped > 0 && (
            <p>{fill(t('canvaDropped'), { count: made.dropped })}</p>
          )}
          {made.changes.length ? (
            <details open>
              <summary>
                {fill(t('canvaChanges'), { count: made.changes.length })}
              </summary>
              <dl className="application-values">
                {made.changes.map(({ before, after }, index) => (
                  <div key={index}>
                    <dt>
                      <del>{before}</del>
                    </dt>
                    <dd>{after}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : (
            <p>{t('canvaNoChanges')}</p>
          )}
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              disabled={loading !== null}
              onClick={() => void download(made)}
            >
              <Download size={15} />{' '}
              {t(loading === made.id ? 'canvaLoading' : 'canvaPdf')}
            </button>
            <a href={designUrl(made.design)} target="_blank" rel="noreferrer">
              {t('canvaOpen')} <ExternalLink size={13} />
            </a>
          </div>
        </section>
      ))}
      {error && (
        <p role="alert" className="routine-error">
          {error}
        </p>
      )}
    </>
  );
}
