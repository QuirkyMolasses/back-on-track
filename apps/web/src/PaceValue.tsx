import type { T } from './ui';

export function PaceValue({
  days,
  t,
  locale,
  large = false,
}: {
  days: number | null;
  t: T;
  locale: string;
  large?: boolean;
}) {
  if (days === null)
    return <span className="muted">{t('paceUnavailable')}</span>;
  const rounded = Math.round(days * 10) / 10;
  return (
    <span
      className={`pace-value ${rounded < 0 ? 'negative' : 'positive'} ${large ? 'large' : ''}`}
    >
      {rounded === 0 ? (
        t('onTrack')
      ) : (
        <>
          <strong>
            {Math.abs(rounded).toLocaleString(locale, {
              maximumFractionDigits: 1,
            })}
          </strong>{' '}
          {t(rounded > 0 ? 'ahead' : 'behind')}
        </>
      )}
    </span>
  );
}
