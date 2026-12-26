// What every chat looks like: a finished turn, the one being answered, what
// waits for a decision afterwards, and the field to write in. The pages differ
// in what stands around it.
import { memo, type ReactNode, type RefObject } from 'react';
import { RotateCcw } from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import { AddedMessages } from './AddedMessages';
import {
  AgentProposals,
  MovedMemories,
  type useAgentMemory,
} from './AgentMemoryPanel';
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
import type { T } from './ui';

function UserMessage({ text, t }: { text: string | null; t: T }) {
  return (
    <div className="course-learn-message user">
      <strong className="sr-only">{t('learnYou')}</strong>
      <p>{text}</p>
    </div>
  );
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
  onAnswer: (id: string, answer: string) => void;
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
        {reply.questions?.map(({ id, text }) => (
          <QuestionCard
            key={id}
            text={text}
            stored={questions.find((stored) => stored.id === id)}
            disabled={!answering}
            onAnswer={(answer) => onAnswer(id, answer)}
            t={t}
          />
        ))}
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
  onAnswer: (id: string, answer: string) => void;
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
      {chat.asked.map(({ id, text }) => (
        <QuestionCard
          key={id}
          text={text}
          stored={questions.find((stored) => stored.id === id)}
          disabled={false}
          onAnswer={(answer) => onAnswer(id, answer)}
          t={t}
        />
      ))}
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

/** Moved and proposed memories, to undo, save or dismiss. */
export function MemoryReview({
  conversationKey: key,
  chat,
  memory,
  placeName,
  busy,
  children,
  t,
}: {
  conversationKey: string;
  chat: Conversation;
  memory: ReturnType<typeof useAgentMemory>;
  placeName: (place: string) => string;
  busy: boolean;
  /** Between the two lists. */
  children?: ReactNode;
  t: T;
}) {
  const disabled = busy || memory.saving;
  const drop = (index: number) =>
    updateConversation(key, (current) => ({
      proposals: current.proposals.filter((_, position) => position !== index),
    }));
  return (
    <>
      <MovedMemories
        moves={chat.moves}
        placeName={placeName}
        t={t}
        disabled={disabled}
        onUndo={(move) =>
          void memory.undo(move).then((undone) => {
            if (undone)
              updateConversation(key, (current) => ({
                moves: current.moves.filter(({ id }) => id !== move.id),
              }));
          })
        }
      />
      {children}
      <AgentProposals
        proposals={chat.proposals}
        placeName={placeName}
        t={t}
        disabled={disabled}
        onSave={(index) =>
          void memory.save(chat.proposals[index]!).then((saved) => {
            if (saved) drop(index);
          })
        }
        onDismiss={drop}
      />
    </>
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
