// What every chat looks like: a finished turn, the one being answered, what
// waits for a decision afterwards, and the field to write in. The pages differ
// in what stands around it.
import {
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import type { NoteChange } from '../../../packages/domain/src/memory';
import { undoChange } from './memory';
import type { PrivateVaultController } from './private-vault-controller';
import { RotateCcw } from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import { AddedMessages } from './AddedMessages';
import { AgentSteps } from './AgentSteps';
import { AtWork } from './AtWork';
import {
  updateConversation,
  type Conversation,
  type Turn,
} from './assistant-runs';
import { AssistantDocumentCard } from './AssistantDocument';
import { QuestionCard } from './AssistantPlans';
import { isWebNote, SourceLabel } from './AssistantReplyParts';
import { Markdown, StreamingMarkdown } from './Markdown';
import { Quoted } from './Quoted';
import { PhotoAccess, Photos } from './ChatPhotos';
import { savePhoto } from './photos';
import {
  PHOTOS,
  photosIn,
  withoutPhotos,
  withPhotos,
} from '../../../packages/domain/src/photos';
import { errorText, type T } from './ui';

function UserMessage({ text, t }: { text: string | null; t: T }) {
  return (
    <div className="course-learn-message user">
      <strong className="sr-only">{t('learnYou')}</strong>
      <Photos ids={photosIn(text ?? '')} t={t} />
      <Quoted text={withoutPhotos(text ?? '')} />
    </div>
  );
}

/**
 * What the assistant asked and still wants to know. An answered question
 * leaves: its answer stands in the chat as a message.
 */
function OpenQuestions({
  asked,
  questions,
  disabled,
  onAnswer,
  t,
}: {
  asked: { id: string; text: string }[];
  questions: AssistantQuestion[];
  disabled: boolean;
  onAnswer: (id: string, answer: string | null) => void;
  t: T;
}) {
  const open = new Set(
    questions.filter(({ answer }) => answer === null).map(({ id }) => id),
  );
  return asked
    .filter(({ id }) => open.has(id))
    .map(({ id, text }) => (
      <QuestionCard
        key={id}
        text={text}
        disabled={disabled}
        onAnswer={(answer) => onAnswer(id, answer)}
        onSkip={() => onAnswer(id, null)}
        t={t}
      />
    ));
}

/** A question with its answer and everything that came with it. */
export const ChatTurn = memo(function ChatTurn({
  turn,
  index,
  label,
  sourcesLabel,
  questions,
  answering,
  againDisabled,
  again,
  onSave,
  onAnswer,
  onAgain,
  extra,
  t,
}: {
  turn: Turn;
  index: number;
  /** Who answers, for screen readers. */
  label: string;
  sourcesLabel: string;
  questions: AssistantQuestion[];
  /** Whether its questions can be answered now. */
  answering: boolean;
  againDisabled: boolean;
  /** Whether the question can be sent once more. */
  again: boolean;
  onSave: (file: File) => void;
  /** Null skips the question. */
  onAnswer: (id: string, answer: string | null) => void;
  onAgain: (question: string) => void;
  /** What only some chats show, by place. */
  extra?: (
    place: 'proposal' | 'speech',
    turn: Turn,
    index: number,
  ) => ReactNode;
  t: T;
}) {
  const { question, reply } = turn;
  const sources = reply.sources.filter((source) => !isWebNote(source));
  return (
    <>
      <UserMessage text={question} t={t} />
      <div className="course-learn-message assistant">
        <strong className="sr-only">{label}</strong>
        <div className="assistant-reply">
          <Markdown text={reply.text} />
        </div>
        {reply.document && (
          <AssistantDocumentCard
            document={reply.document}
            onSave={onSave}
            t={t}
          />
        )}
        {extra?.('proposal', turn, index)}
        <OpenQuestions
          asked={reply.questions ?? []}
          {...{ questions, onAnswer, t }}
          disabled={!answering}
        />
        {reply.sources.filter(isWebNote).map((note) => (
          <p key={note} className="assistant-web-note">
            {note}
          </p>
        ))}
        {sources.length > 0 && (
          <details>
            <summary>{sourcesLabel}</summary>
            <ul>
              {sources.map((source) => (
                <li key={source}>
                  <SourceLabel source={source} />
                </li>
              ))}
            </ul>
          </details>
        )}
        <AgentSteps steps={reply.steps} brief={reply.brief} t={t} />
        {extra?.('speech', turn, index)}
        {again && question && (
          <button
            type="button"
            className="text-button assistant-speak"
            disabled={againDisabled}
            title={t('askAgainHint')}
            onClick={() => onAgain(question)}
          >
            <RotateCcw size={15} />
            {t('askAgain')}
          </button>
        )}
      </div>
    </>
  );
});

/** The question being answered: what was added, done, asked and written. */
export function LiveTurn({
  chat,
  label,
  questions,
  onAnswer,
  t,
}: {
  chat: Conversation;
  label: string;
  questions: AssistantQuestion[];
  /** Null skips the question. */
  onAnswer: (id: string, answer: string | null) => void;
  t: T;
}) {
  if (!chat.draft) return null;
  return (
    <>
      <UserMessage text={chat.draft.question} t={t} />
      <AddedMessages added={chat.added} read={chat.addedRead} t={t} />
      {chat.endless && (
        <p className="course-learn-added" role="status">
          {t('untilStopped')}
        </p>
      )}
      <AgentSteps live steps={chat.steps} t={t} />
      <AtWork work={chat.work} helpers={chat.helpers} t={t} />
      {chat.waiting && (
        <p className="alert warning" role="status">
          {t('serviceWaiting')} ({chat.waiting})
        </p>
      )}
      <OpenQuestions
        asked={chat.asked}
        {...{ questions, onAnswer, t }}
        disabled={false}
      />
      {chat.draft.text && (
        <div className="course-learn-message assistant">
          <strong className="sr-only">{label}</strong>
          <div className="assistant-reply">
            <StreamingMarkdown text={chat.draft.text} />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Questions from further up in the chat that still wait for an answer. Those
 * of the last answer are in view anyway.
 */
export function EarlierQuestions({
  turns,
  questions,
  onAnswer,
  t,
}: {
  turns: Turn[];
  questions: AssistantQuestion[];
  /** Null skips the question. */
  onAnswer: (id: string, answer: string | null) => void;
  t: T;
}) {
  const waiting = new Set(
    questions.filter(({ answer }) => answer === null).map(({ id }) => id),
  );
  const asked = turns
    .slice(0, -1)
    .flatMap(({ reply }) => reply.questions ?? [])
    .filter(({ id }) => waiting.has(id));
  if (!asked.length) return null;
  return (
    <details
      className="agent-remembered"
      onToggle={({ currentTarget }) =>
        currentTarget.scrollIntoView({ block: 'nearest' })
      }
    >
      <summary>
        {asked.length === 1
          ? t('agendaQuestion')
          : t('agendaQuestions').replace('{count}', String(asked.length))}
      </summary>
      <OpenQuestions {...{ asked, questions, onAnswer, t }} disabled={false} />
    </details>
  );
}

/** What the last answer changed in the memory, each with an undo. */
export function MemoryReview({
  conversationKey: key,
  chat,
  vault,
  busy,
  t,
}: {
  conversationKey: string;
  chat: Conversation;
  vault: PrivateVaultController | null;
  busy: boolean;
  t: T;
}) {
  const [undoing, setUndoing] = useState(false);
  const [problem, setProblem] = useState('');
  if (!vault || !chat.remembered.length) return null;
  const undo = async (change: NoteChange) => {
    setUndoing(true);
    setProblem('');
    try {
      await undoChange(vault, change);
      updateConversation(key, ({ remembered }) => ({
        remembered: remembered.filter((other) => other !== change),
      }));
    } catch (failure) {
      setProblem(errorText(failure));
    } finally {
      setUndoing(false);
    }
  };
  return (
    <details className="agent-remembered">
      <summary>
        {t('memoryChanged').replace('{count}', String(chat.remembered.length))}
      </summary>
      <ul className="agent-memory-list">
        {chat.remembered.map((change) => (
          <li key={change.after.id}>
            <p>{change.after.title}</p>
            <small>
              {t(change.before ? 'memoryEdited' : 'memoryNew')}
            </small>{' '}
            <button
              type="button"
              className="text-button"
              disabled={busy || undoing}
              aria-label={`${t('memoryUndo')}: ${change.after.title}`}
              onClick={() => void undo(change)}
            >
              {t('memoryUndo')}
            </button>
          </li>
        ))}
      </ul>
      {problem && (
        <p className="alert error" role="alert">
          {problem}
        </p>
      )}
    </details>
  );
}

/**
 * Adds pictures to a message that is being written. They are read one after
 * the other; meanwhile the user can go on writing.
 */
export function usePhotos(
  value: string,
  onChange: (value: string) => void,
  t: T,
) {
  const access = useContext(PhotoAccess);
  const [problem, setProblem] = useState('');
  const [reading, setReading] = useState(0);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  const add = async (files: File[]) => {
    if (!access) return;
    setProblem('');
    for (const file of files) {
      if (photosIn(latest.current).length >= PHOTOS.message) {
        setProblem(t('photoMany').replace('{count}', String(PHOTOS.message)));
        return;
      }
      setReading((count) => count + 1);
      try {
        const id = await savePhoto(access.account, access.encryptionKey, file);
        latest.current = withPhotos(withoutPhotos(latest.current), [
          ...photosIn(latest.current),
          id,
        ]);
        onChange(latest.current);
      } catch {
        setProblem(t('photoFailed'));
      } finally {
        setReading((count) => count - 1);
      }
    }
  };
  return { add, problem, reading: reading > 0 };
}
export const pictures = (files: Iterable<File>) =>
  [...files].filter(({ type }) => type.startsWith('image/'));

/**
 * Grows with its text; Enter sends, Shift+Enter begins a new line. Pasted or
 * dropped pictures become part of the message.
 */
export function MessageField({
  field,
  value,
  onChange,
  placeholder,
  disabled = false,
  attached,
  t,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled?: boolean;
  /** Where photos can also be added in another way than here. */
  attached?: ReturnType<typeof usePhotos>;
  t: T;
}) {
  const here = usePhotos(value, onChange, t);
  const photos = attached ?? here;
  // Sent now, the message would go without the photo that is still read, and
  // the next one would get it.
  useEffect(() => {
    field.current?.setCustomValidity(photos.reading ? t('photoReading') : '');
  }, [field, photos.reading, t]);
  const ids = photosIn(value);
  const text = withoutPhotos(value);
  return (
    <div className="course-learn-input">
      <Photos
        ids={ids}
        onRemove={(id) =>
          onChange(
            withPhotos(
              text,
              ids.filter((other) => other !== id),
            ),
          )
        }
        t={t}
      />
      {photos.reading && <small role="status">{t('photoReading')}</small>}
      {photos.problem && <small role="alert">{photos.problem}</small>}
      <label>
        <span className="sr-only">{t('assistantMessage')}</span>
        <textarea
          ref={field}
          rows={1}
          placeholder={placeholder}
          disabled={disabled}
          value={text}
          onPaste={(event) => {
            const files = pictures(event.clipboardData.files);
            // Text from Word or a table comes with a picture of itself.
            if (!files.length || event.clipboardData.getData('text/plain'))
              return;
            event.preventDefault();
            void photos.add(files);
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files'))
              event.preventDefault();
          }}
          onDrop={(event) => {
            const files = pictures(event.dataTransfer.files);
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            void photos.add(files);
          }}
          onChange={(event) => {
            onChange(withPhotos(event.target.value, ids));
            const { style } = event.currentTarget;
            style.height = 'auto';
            style.height = `${Math.min(event.currentTarget.scrollHeight, 220)}px`;
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </label>
    </div>
  );
}
