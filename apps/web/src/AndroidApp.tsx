import { useEffect, useState } from 'react';
import { Download, RefreshCw, Smartphone } from 'lucide-react';
import {
  APK,
  androidUpdate,
  canUpdateItself,
  inAndroidApp,
  openPhoneSettings,
  updateNow,
  updatesAllowed,
} from './native-app';
import type { T } from './ui';

/** Offers the Android app; inside it, how it keeps itself up to date. */
export function AndroidApp({ t }: { t: T }) {
  const inside = inAndroidApp();
  const update = androidUpdate();
  const itself = canUpdateItself();
  const [allowed, setAllowed] = useState(updatesAllowed);
  useEffect(() => {
    // Back from the phone's settings.
    const check = () => setAllowed(updatesAllowed());
    window.addEventListener('back-on-track:shown', check);
    return () => window.removeEventListener('back-on-track:shown', check);
  }, []);
  return (
    <section className="panel" aria-label={t('androidTitle')}>
      <h2>
        <Smartphone size={20} /> {t('androidTitle')}
      </h2>
      {itself ? (
        <>
          <p>{t(allowed ? 'androidUpdatesOn' : 'androidUpdatesOff')}</p>
          {!allowed && (
            <button
              type="button"
              className="primary"
              onClick={() => openPhoneSettings('install')}
            >
              {t('androidUpdatesAllow')}
            </button>
          )}
          {allowed && update && (
            <button type="button" className="primary" onClick={updateNow}>
              <RefreshCw size={16} /> {t('androidUpdateNow')}
            </button>
          )}
        </>
      ) : (
        <>
          <p>{t(inside ? 'androidUpdate' : 'androidText')}</p>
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
