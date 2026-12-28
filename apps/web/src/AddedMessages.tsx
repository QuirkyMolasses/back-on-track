import { QUESTION_LIMIT } from '../../../packages/domain/src/agent';
import { photosIn, withoutPhotos } from '../../../packages/domain/src/photos';
import { Photos } from './ChatPhotos';
import { Quoted } from './Quoted';
import type { T } from './ui';

/** Joins what comes back to the composer with what is being typed there. */
export const backToComposer = (asked: string) => (typed: string) =>
  [asked, typed].filter((text) => text.trim()).join('\n\n');

/** What the user added to the question that is being answered. */
export function AddedMessages({
  added,
  read,
  t,
}: {
  added: string[];
  read: number;
  t: T;
}) {
  return (
    <>
      {added.map((text, index) => (
        <div key={index} className="course-learn-message user">
          <strong className="sr-only">{t('learnYou')}</strong>
          <Photos ids={photosIn(text)} t={t} />
          <Quoted text={withoutPhotos(text)} />
        </div>
      ))}
      {added.length > read && <AddedWaiting t={t} />}
    </>
  );
}

export const AddedWaiting = ({ t }: { t: T }) => (
  <p className="course-learn-added" role="status">
    {t('addedWaiting')}
  </p>
);

export const tooLong = (text: string) => text.trim().length > QUESTION_LIMIT;

export const tooLongText = (text: string, t: T) =>
  t('messageTooLong')
    .replace('{count}', text.trim().length.toLocaleString())
    .replace('{limit}', QUESTION_LIMIT.toLocaleString());

/** Says so instead of cutting off the end of a pasted text. */
export const TooLong = ({ text, t }: { text: string; t: T }) =>
  tooLong(text) ? (
    <p className="alert error course-learn-error" role="alert">
      {tooLongText(text, t)}
    </p>
  ) : null;
