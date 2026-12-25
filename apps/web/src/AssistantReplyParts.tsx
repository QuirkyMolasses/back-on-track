import { useEffect, useState } from 'react';
import { type T } from './ui';

export function SpokenReply({ audio, t }: { audio: Blob; t: T }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const source = URL.createObjectURL(audio);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [audio]);
  return (
    <div className="assistant-playback">
      <small>{t('assistantVoiceDisclosure')}</small>
      {url && (
        <audio controls src={url} aria-label={t('assistantVoiceDisclosure')} />
      )}
    </div>
  );
}

/**
 * A note that a question was answered without the web. It is kept with the
 * sources so the saved chat remembers it, but shown on its own.
 */
export const isWebNote = (source: string) =>
  /^(Answered without web search|Ohne Websuche beantwortet|Links? (not read|nicht gelesen)):/.test(
    source,
  );

export function SourceLabel({ source }: { source: string }) {
  const page = source.match(/^(.*) — (https:\/\/\S+)$/);
  if (!page) return <>{source}</>;
  return (
    <a href={page[2]} target="_blank" rel="noopener noreferrer">
      {page[1] || page[2]}
    </a>
  );
}

/** How the assistant is built, in a few plain sentences. */
export function AssistantInfo({ t }: { t: T }) {
  const steps = [
    'assistantInfoAsk',
    'assistantInfoContext',
    'assistantInfoLinks',
    'assistantInfoWeb',
    'assistantInfoModel',
    'assistantInfoAnswer',
    'assistantInfoPlans',
  ] as const;
  return (
    <div className="assistant-info">
      <p>{t('assistantInfoIntro')}</p>
      <ol>
        {steps.map((step) => (
          <li key={step}>{t(step)}</li>
        ))}
      </ol>
      <p className="hint">{t('assistantInfoPrivacy')}</p>
    </div>
  );
}
