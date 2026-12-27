// What every chat looks like: a finished turn, the one being answered, what
// waits for a decision afterwards, and the field to write in. The pages differ
// in what stands around it.
import { memo, useState, type ReactNode, type RefObject } from 'react';
import type { NoteChange } from '../../../packages/domain/src/memory';
import { undoChange } from './memory';
import type { PrivateVaultController } from './private-vault-controller';
import { RotateCcw } from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import { AddedMessages } from './AddedMessages';
import { AgentSteps } from './AgentSteps';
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
import { errorText, type T } from './ui';

function UserMessage({ text, t }: { text: string | null; t: T }) {
  return (
    <div className="course-learn-message user">
      <strong className="sr-only">{t('learnYou')}</strong>
      <Quoted text={text} />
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

/** Grows with its text; Enter sends, Shift+Enter begins a new line. */
export function MessageField({
  field,
  value,
  onChange,
  placeholder,
  disabled = false,
  t,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  disabled?: boolean;
  t: T;
}) {
  return (
    <label className="course-learn-input">
      <span className="sr-only">{t('assistantMessage')}</span>
      <textarea
        ref={field}
        rows={1}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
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
  );
}
