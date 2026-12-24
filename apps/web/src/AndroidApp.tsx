import { Download, Smartphone } from 'lucide-react';
import { APK, androidUpdate, inAndroidApp } from './native-app';
import type { T } from './ui';

/** Offers the Android app; inside it, only a newer version. */
export function AndroidApp({ t }: { t: T }) {
  const inside = inAndroidApp();
  const update = androidUpdate();
  return (
    <section className="panel" aria-label={t('androidTitle')}>
      <h2>
        <Smartphone size={20} /> {t('androidTitle')}
      </h2>
      {inside && !update ? (
        <p>{t('androidCurrent')}</p>
      ) : (
        <>
          <p>{t(update ? 'androidUpdate' : 'androidText')}</p>
          {!inside && (
            <ol>
              <li>{t('androidStepDownload')}</li>
              <li>{t('androidStepInstall')}</li>
              <li>{t('androidStepSignIn')}</li>
            </ol>
          )}
          <a className="primary" href={APK} download={!inside}>
            <Download size={16} /> {t('androidDownload')}
          </a>
        </>
      )}
      <p className="subtle">{t('androidLimits')}</p>
    </section>
  );
}
