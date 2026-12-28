// Photos as they are seen: in the field to write in and in the messages.
import { createContext, useContext, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { readPhoto } from './photos';
import type { T } from './ui';

/** Whose photos they are and what opens them; set where chats are unlocked. */
export const PhotoAccess = createContext<{
  account: string;
  encryptionKey: CryptoKey;
} | null>(null);

function Photo({ id, t }: { id: string; t: T }) {
  const access = useContext(PhotoAccess);
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    let active = true;
    if (access)
      void readPhoto(access.account, access.encryptionKey, id).then((found) => {
        if (active) setUrl(found);
      });
    return () => {
      active = false;
    };
  }, [access, id]);
  if (url === null) return <small>{t('photoElsewhere')}</small>;
  return url ? <img src={url} alt={t('photo')} /> : null;
}

export function Photos({
  ids,
  onRemove,
  t,
}: {
  ids: string[];
  /** Only while the message is written. */
  onRemove?: (id: string) => void;
  t: T;
}) {
  if (!ids.length) return null;
  return (
    <ul className="chat-photos" aria-label={t('photos')}>
      {ids.map((id) => (
        <li key={id}>
          <Photo id={id} t={t} />
          {onRemove && (
            <button
              type="button"
              className="icon-button"
              onClick={() => onRemove(id)}
              aria-label={t('photoRemove')}
              title={t('photoRemove')}
            >
              <X size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
