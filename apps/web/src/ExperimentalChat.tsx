// The chat beside the assistant in which the experimental agent answers the
// same questions. It has no composer: what is asked in the chat is asked here.
import { useEffect, useRef, type ComponentProps } from 'react';
import { RotateCcw, Square, X } from 'lucide-react';
import type { Question } from './ask';
import {
  experimentKey,
  stopTurn,
  useConversation,
  type Conversation,
} from './assistant-runs';
import { ChatTurn, LiveTurn } from './ChatParts';
import { askedOf, keepUp, letGo } from './experimental';
import type { Taken } from './measure';
import { fill, type T } from './ui';

const nothing = () => {};
const took = (
  { ms, requests, input, output, estimated, cost }: Taken,
  t: T,
) => {
  const language = document.documentElement.lang || undefined;
  const number = (value: number, digits = 0) =>
    value.toLocaleString(language, { maximumFractionDigits: digits });
  const text = fill(t('experimentTook'), {
    ...{ input: number(input), output: number(output) },
    ...{ requests: number(requests), time: number(ms / 1_000, 1) },
  });
  return `${estimated ? '≈ ' : ''}${text}${cost ? `, $${number(cost, 4)}` : ''}`;
};

export function ExperimentalChat({
  chatKey,
  main,
  openedAt,
  question,
  ready,
  onSave,
  onClose,
  t,
}: {
  /** The workspace whose chat it stands beside. */
  chatKey: string;
  main: Conversation;
  /** The chat it was opened in. */
  openedAt: string;
  /** What a question of this workspace is asked with. */
  question: Question;
  ready: boolean;
  onSave: (file: File) => void;
  onClose: () => void;
  t: T;
}) {
  const { chatId } = main;
  const key = experimentKey(chatKey, chatId);
  const chat = useConversation(key);
  const { turns, draft } = chat;
  const busy = chat.phase !== 'idle';
  const wanted = useRef(question);
  wanted.current = question;
  useEffect(() => {
    if (ready) keepUp(chatKey, wanted.current, { last: openedAt === chatId });
  }, [chatKey, chatId, openedAt, ready, main, busy]);
  // Out of sight it would only cost.
  useEffect(() => () => letGo(chatKey, chatId), [chatKey, chatId]);

  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const element = log.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [turns, draft, chat.steps]);

  const asked = askedOf(chat);
  const extra: ComponentProps<typeof ChatTurn>['extra'] = (
    place,
    { reply },
    index,
  ) => {
    if (place === 'proposal')
      return (
        <>
          {reply.project && (
            <p>{fill(t('experimentProject'), { name: reply.project.name })}</p>
          )}
          {reply.questions && (
            <>
              <p>{t('experimentAsks')}</p>
              <ul>
                {reply.questions.map(({ id, text }) => (
                  <li key={id}>{text}</li>
                ))}
              </ul>
            </>
          )}
        </>
      );
    const real = main.turns[asked[index] ?? -1]?.reply.took;
    return (
      <dl className="experiment-took">
        {reply.took && (
          <>
            <dt>{t('experiment')}</dt>
            <dd>{took(reply.took, t)}</dd>
          </>
        )}
        {real && (
          <>
            <dt>{t('experimentCurrent')}</dt>
            <dd>{took(real, t)}</dd>
          </>
        )}
      </dl>
    );
  };
  return (
    <aside className="side-chat" aria-label={t('experimentChat')}>
      <header className="course-learn-topbar">
        <h2>{t('experimentChat')}</h2>
        {busy ? (
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => stopTurn(key)}
            aria-label={t('experimentStop')}
            title={t('experimentStop')}
          >
            <Square size={15} fill="currentColor" />
          </button>
        ) : (
          main.turns.length > 0 && (
            <button
              type="button"
              className="course-learn-icon"
              disabled={!ready}
              onClick={() => keepUp(chatKey, question, { again: true })}
              aria-label={t('experimentAgain')}
              title={t('experimentAgain')}
            >
              <RotateCcw size={16} />
            </button>
          )
        )}
        <button
          type="button"
          className="course-learn-icon"
          onClick={onClose}
          aria-label={t('experimentClose')}
          title={t('experimentClose')}
        >
          <X size={18} />
        </button>
      </header>
      <div
        ref={log}
        className="course-learn-log"
        role="log"
        aria-label={t('experimentChat')}
        aria-busy={!!draft?.text}
        onScroll={({ currentTarget: element }) => {
          following.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            80;
        }}
      >
        <div className="course-learn-thread">
          <p className="course-learn-empty">{t('experimentHint')}</p>
          {turns.map((turn, index) => (
            <ChatTurn
              key={index}
              {...{ turn, index, onSave, extra, t }}
              label={t('assistantReply')}
              sourcesLabel={t('learnSources')}
              questions={question.questions}
              answering={false}
              again={false}
              againDisabled
              onAnswer={nothing}
              onAgain={nothing}
            />
          ))}
          <LiveTurn
            {...{ chat, t }}
            label={t('assistantReply')}
            questions={question.questions}
            onAnswer={nothing}
          />
          {busy && !draft?.text && (
            <p className="course-learn-typing" role="status">
              <span aria-hidden="true" />
              {t('assistantWaiting')}
            </p>
          )}
          {chat.error && (
            <p className="alert error course-learn-error" role="alert">
              {chat.error}
            </p>
          )}
        </div>
      </div>
    </aside>
  );
}
