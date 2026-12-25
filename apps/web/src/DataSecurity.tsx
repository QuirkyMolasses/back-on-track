import { ShieldCheck, ShieldAlert } from 'lucide-react';
import { dataSecurityTexts } from './data-security-texts';
import { DeleteAccount } from './DeleteAccount';
import { usePrivateVault } from './PrivateVault';
import type { T } from './ui';

/** How the app protects data, in plain words, and how to delete it all. */
export function DataSecurity({
  email,
  locale,
  t,
}: {
  /** Of the signed-in account. */
  email: string | null;
  locale: 'de' | 'en';
  t: T;
}) {
  const encrypted = usePrivateVault().controller !== null;
  const { sections, advice } = dataSecurityTexts[locale];
  const Shield = encrypted ? ShieldCheck : ShieldAlert;
  return (
    <section className="panel data-security" aria-label={t('securityTitle')}>
      <h2>{t('securityTitle')}</h2>
      {email && (
        <p className={`data-security-state ${encrypted ? '' : 'negative'}`}>
          <Shield size={18} aria-hidden="true" />
          {t(encrypted ? 'securityEncrypted' : 'securityNotEncrypted')}
        </p>
      )}
      {[...sections, advice].map(({ title, points }) => (
        <details key={title}>
          <summary>{title}</summary>
          <ul>
            {points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </details>
      ))}
      {email && <DeleteAccount email={email} t={t} />}
    </section>
  );
}
