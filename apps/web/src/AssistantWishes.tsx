import { useState } from 'react';
import { Check, Copy, Wrench } from 'lucide-react';
import {
  GOAL,
  wishTask,
  type Wish,
} from '../../../packages/domain/src/goal-work';
import { Fold } from './Fold';
import { wishList } from './goal-work';
import { usePrivateVault } from './PrivateVault';
import { errorText, type T } from './ui';

/** Abilities the assistant is missing for the projects' goals. */
export function AssistantWishes({ t }: { t: T }) {
  const controller = usePrivateVault().controller;
  const wishes = wishList
    .useList(controller)
    .filter(({ status }) => status === 'open');
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  if (!controller || !wishes.length) return null;
  const decide = (wish: Wish, status: Wish['status']) => {
    setError('');
    wishList
      .save(controller, [
        {
          ...wish,
          status,
          reply: (replies[wish.id] ?? '').trim(),
          decidedAt: new Date().toISOString(),
        },
      ])
      .catch((failure: unknown) => setError(errorText(failure)));
  };
  return (
    <section className="panel routine-results" aria-label={t('wishTitle')}>
      <div className="routine-results-head">
        <h2>
          <Wrench size={18} /> {t('wishTitle')}
        </h2>
      </div>
      {error && <p className="routine-error">{error}</p>}
      <ul>
        {wishes.map((wish) => (
          <li key={wish.id} aria-label={wish.title}>
            <Fold
              head={
                <div className="routine-run-head">
                  <strong>{wish.title}</strong>
                  <small>{wish.project}</small>
                </div>
              }
            >
              {wish.why && <p>{wish.why}</p>}
              {wish.how && (
                <p className="subtle">
                  {t('wishHow')}: {wish.how}
                </p>
              )}
              <input
                aria-label={`${t('wishReply')}: ${wish.title}`}
                placeholder={t('wishReply')}
                maxLength={GOAL.feedback}
                value={replies[wish.id] ?? ''}
                onChange={(event) =>
                  setReplies({ ...replies, [wish.id]: event.target.value })
                }
              />
              <div className="button-row">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    navigator.clipboard.writeText(wishTask(wish)).then(
                      () => setCopied(wish.id),
                      (failure: unknown) => setError(errorText(failure)),
                    );
                  }}
                >
                  <Copy size={15} />{' '}
                  {t(copied === wish.id ? 'wishCopied' : 'wishCopy')}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => decide(wish, 'built')}
                >
                  <Check size={15} /> {t('wishBuilt')}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => decide(wish, 'declined')}
                >
                  {t('wishDeclined')}
                </button>
              </div>
            </Fold>
          </li>
        ))}
      </ul>
    </section>
  );
}
