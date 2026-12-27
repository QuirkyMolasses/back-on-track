import { AndroidApp } from './AndroidApp';
import { ContactReminders } from './ContactReminders';
import { MorningLight } from './MorningLight';
import { inAndroidApp } from './native-app';
import type { T } from './ui';

/** Everything only the phone can do. */
export function MobilePage({ locale, t }: { locale: string; t: T }) {
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">BACK ON TRACK</div>
          <h1>{t('mobile')}</h1>
          <p>{t(inAndroidApp() ? 'mobileHint' : 'mobileElsewhere')}</p>
        </div>
      </div>
      <ContactReminders locale={locale} t={t} />
      <MorningLight locale={locale} t={t} />
      <AndroidApp t={t} />
    </>
  );
}
