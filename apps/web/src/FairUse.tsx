// How much of KIT's limits is used: all of it in the settings, one line in a
// chat once it gets close.
import { useEffect, useState } from 'react';
import {
  FAIR_USE,
  fairUseShares,
  fullest,
} from '../../../packages/domain/src/fair-use';
import { servicesNow, usesKit } from './ai-services';
import { setSpent } from './model-usage';
import { refreshCredit, useModels } from './chat-models';
import type { T } from './ui';

function useUsage(account: string) {
  const { status } = useModels();
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === 'visible')
        void refreshCredit(account, 60_000);
    };
    look();
    const timer = setInterval(look, 300_000);
    return () => clearInterval(timer);
  }, [account]);
  // Without a key for KIT its limits say nothing.
  return usesKit(servicesNow()) ? status : undefined;
}
const percent = (share: number) => `${Math.round(share * 100)} %`;

export function FairUseWarning({ account, t }: { account: string; t: T }) {
  const usage = useUsage(account)?.usage;
  const most = usage && fullest(usage);
  if (!most || most.share < FAIR_USE.warn) return null;
  return (
    <p className="fair-use-warning" role="status">
      {t(most.share < FAIR_USE.hold ? 'fairUseClose' : 'fairUseHeld')}{' '}
      {t(`fairUse_${most.id}`)}: <strong>{percent(most.share)}</strong>
    </p>
  );
}

export function FairUseSection({ account, t }: { account: string; t: T }) {
  const status = useUsage(account);
  const [typed, setTyped] = useState('');
  if (status === undefined) return null;
  const credit = status?.credit;
  const number = new Intl.NumberFormat(undefined, {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const rows = [
    ...(status?.usage ? fairUseShares(status.usage) : []).map((one) => ({
      ...{ name: t(`fairUse_${one.id}`), share: one.share },
      text: `${number.format(one.used)} / ${number.format(one.limit)}`,
    })),
    ...(credit?.limit
      ? [
          {
            ...{
              name: t('externalCredit'),
              share: credit.spent / credit.limit,
            },
            text: `$${credit.spent.toFixed(2)} / $${credit.limit.toFixed(2)}`,
          },
        ]
      : []),
  ];
  return (
    <section className="fair-use">
      <h3>{t('fairUse')}</h3>
      <p className="subtle">{t('fairUseHint')}</p>
      {rows.map(({ name, share, text }) => (
        <div key={name} className="fair-use-row">
          <span>{name}</span>
          <strong>{text}</strong>
          <progress
            aria-label={name}
            className={share >= FAIR_USE.warn ? 'close' : undefined}
            max={1}
            value={Math.min(1, share)}
          />
        </div>
      ))}
      <form
        className="fair-use-correct"
        onSubmit={(event) => {
          event.preventDefault();
          const spent = Number(typed.replace(',', '.'));
          if (!typed.trim() || !(spent >= 0 && spent <= 1_000)) return;
          void setSpent(account, spent)
            .then(() => setTyped(''))
            .catch(() => {});
        }}
      >
        <label>
          {t('fairUseCorrect')}
          <input
            inputMode="decimal"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder={credit ? credit.spent.toFixed(2) : '0.00'}
          />
        </label>
        <button type="submit" className="secondary" disabled={!typed.trim()}>
          {t('save')}
        </button>
      </form>
      <a
        href="https://my.litellm.scc.kit.edu"
        target="_blank"
        rel="noreferrer noopener"
      >
        {t('fairUseKit')}
      </a>
    </section>
  );
}
