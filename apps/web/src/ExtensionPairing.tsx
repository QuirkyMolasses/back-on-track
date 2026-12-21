import { useState } from 'react';
import { z } from 'zod';
import { PlugZap } from 'lucide-react';
import {
  PAIR_PARAMETER,
  extensionIdSchema,
  extensionPairResponseSchema,
  type ExtensionPairRequest,
} from '../../../packages/domain/src/extension-pairing';
import { apiRequest } from './push';
import { errorText, type T } from './ui';

/** The extension that opened this page to be connected, if any. */
function extensionToPair() {
  const id = new URLSearchParams(location.search).get(PAIR_PARAMETER);
  return extensionIdSchema.safeParse(id).success ? id : null;
}

/** Removes the request from the address, so a reload does not ask again. */
function forgetRequest() {
  const url = new URL(location.href);
  url.searchParams.delete(PAIR_PARAMETER);
  history.replaceState(history.state, '', url.href);
}

/**
 * Shown when the extension's "Connect" button opened the website: one click
 * creates a connection code and hands it straight to the extension.
 */
export function ExtensionPairing({ t, signedIn }: { t: T; signedIn: boolean }) {
  const [id] = useState(extensionToPair);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [error, setError] = useState('');
  if (!id) return null;

  async function connect(extensionId: string) {
    setState('busy');
    setError('');
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage)
        throw new Error(t('extensionPairNoAnswer'));
      const { token } = z.object({ token: z.string() }).parse(
        await apiRequest('/api/integration/connections', 'POST', {
          extensionId,
          label: t('extensionPairLabel'),
        }),
      );
      const request: ExtensionPairRequest = {
        kind: 'back-on-track/pair',
        version: 1,
        nonce: crypto.randomUUID(),
        token,
      };
      const answer = extensionPairResponseSchema.safeParse(
        await chrome.runtime
          .sendMessage(extensionId, request)
          .catch(() => null),
      );
      if (!answer.success || answer.data.nonce !== request.nonce)
        throw new Error(t('extensionPairNoAnswer'));
      if (!answer.data.ok)
        throw new Error(
          t(
            answer.data.error === 'permission'
              ? 'extensionPairPermission'
              : 'extensionPairRejected',
          ),
        );
      localStorage.setItem('bot:extension-id', extensionId);
      forgetRequest();
      setState('done');
    } catch (e) {
      setError(errorText(e));
      setState('idle');
    }
  }

  return (
    <section className="panel extension-pairing" aria-live="polite">
      <h2>
        <PlugZap size={18} />
        {t('extensionPairTitle')}
      </h2>
      {state === 'done' ? (
        <p>{t('extensionPairDone')}</p>
      ) : signedIn ? (
        <>
          <p>{t('extensionPairText')}</p>
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
          <div className="button-row">
            <button
              className="primary"
              disabled={state === 'busy'}
              onClick={() => void connect(id)}
            >
              {t('extensionPairButton')}
            </button>
          </div>
        </>
      ) : (
        <p>{t('extensionPairSignIn')}</p>
      )}
    </section>
  );
}
