// A second chat beside the one on screen, about text picked in it. It is a
// chat like every other: its own turns, its own answer that goes on when it is
// closed, and its place in the history. It only starts out knowing the
// conversation it was opened from.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Maximize2,
  MessageCircleQuestion,
  Square,
  X,
} from 'lucide-react';
import type { AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import { backToComposer, TooLong, tooLong } from './AddedMessages';
import { ask } from './ask';
import {
  leaveSide,
  sideKey,
  stopTurn,
  updateConversation,
  useConversation,
  type Conversation,
} from './assistant-runs';
import { answerCard, submitMessage } from './chat-actions';
import {
  ChatTurn,
  EarlierQuestions,
  LiveTurn,
  MemoryReview,
  MessageField,
} from './ChatParts';
import { Mails } from './Mails';
import { ChatReminders } from './Reminders';
import { quoted, unquoted } from './Quoted';
import type { T } from './ui';

/** Offers to ask about what is marked in a chat, next to the marked text. */
function AskAbout({
  log,
  onAsk,
  t,
}: {
  log: RefObject<HTMLElement | null>;
  onAsk: (text: string) => void;
  t: T;
}) {
  const [marked, setMarked] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!text || !selection?.rangeCount) return setMarked(null);
      const range = selection.getRangeAt(0);
      if (!log.current?.contains(range.commonAncestorContainer))
        return setMarked(null);
      const place = range.getBoundingClientRect();
      // Below it: above is where a phone shows its own menu, and below that
      // are the handles.
      const gap = window.matchMedia?.('(pointer: coarse)').matches ? 32 : 8;
      const area = log.current.getBoundingClientRect();
      setMarked({
        text,
        x: Math.min(
          Math.max(place.left + place.width / 2, 100),
          window.innerWidth - 100,
        ),
        y: Math.min(Math.max(place.bottom + gap, area.top), area.bottom - 44),
      });
    };
    // Once the marking rests; a tap on the button may clear it first.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(look, 250);
    };
    document.addEventListener('selectionchange', later);
    document.addEventListener('scroll', later, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', later);
      document.removeEventListener('scroll', later, true);
    };
  }, [log]);
  if (!marked) return null;
  return createPortal(
    <button
      type="button"
      className="ask-about"
      style={{ left: marked.x, top: marked.y }}
      // Keeps the text marked until the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onAsk(marked.text);
        setMarked(null);
        window.getSelection()?.removeAllRanges();
      }}
    >
      <MessageCircleQuestion size={16} /> {t('sideAsk')}
    </button>,
    document.body,
  );
}

type Shared = {
  /** The workspace whose chat it stands beside. */
  chatKey: string;
  main: Conversation;
  /** What a question of this workspace is asked with. */
  asking: Omit<Parameters<typeof ask>[1], 'question' | 'questions' | 'before'>;
  questions: AssistantQuestion[];
  /** Whether the documents are ready to be sent along. */
  ready: boolean;
  onSave: (file: File) => void;
  t: T;
};

/** Belongs into every chat, after its `log`. */
export function SideChat({
  log,
  ...shared
}: Shared & { log: RefObject<HTMLElement | null> }) {
  const { chatId } = shared.main;
  const [opened, setOpened] = useState<{ chatId: string; quote: string }>();
  const open = opened?.chatId === chatId;
  // It goes with the chat it was opened from.
  useEffect(() => {
    if (!open) setOpened(undefined);
  }, [open]);
  const about = useCallback(
    (quote: string) => setOpened({ chatId, quote }),
    [chatId],
  );
  return (
    <>
      <AskAbout log={log} onAsk={about} t={shared.t} />
      {open && (
        <Panel
          {...shared}
          quote={opened.quote}
          onQuote={about}
          onClose={() => setOpened(undefined)}
        />
      )}
    </>
  );
}

function Panel({
  chatKey,
  main,
  asking,
  questions,
  ready,
  onSave,
  quote,
  onQuote,
  onClose,
  t,
}: Shared & {
  quote: string;
  onQuote: (text: string) => void;
  onClose: () => void;
}) {
  const key = sideKey(chatKey);
  const chat = useConversation(key);
  const { turns, draft } = chat;
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const busy = chat.phase !== 'idle';
  const message = quote ? `${quoted(quote)}\n\n${text}` : text;

  // Closed: what it still answers goes on like in any chat not on screen.
  useEffect(() => () => leaveSide(chatKey), [chatKey]);
  useEffect(() => input.current?.focus(), [quote]);
  useEffect(() => {
    if (!text && input.current) input.current.style.height = '';
  }, [text]);
  const following = useRef(true);
  useEffect(() => {
    following.current = true;
  }, [draft?.question]);
  useEffect(() => {
    const element = log.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [turns, draft, chat.steps, chat.added, chat.asked, chat.phase]);

  const back = (asked: string) => {
    const { quote: about, text: typed } = unquoted(asked);
    if (about) onQuote(about);
    setText(backToComposer(about ? typed : asked));
  };
  // A failed question comes back to be sent again.
  useEffect(() => {
    if (!chat.failed) return;
    const { question } = chat.failed;
    updateConversation(key, { failed: null });
    if (question) back(question);
  }, [chat.failed, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const empty = () => {
    following.current = true;
    setText('');
    onQuote('');
  };
  const send = (question: string, known = questions) => {
    if (busy || !ready) return;
    setProblem('');
    ask(key, {
      ...asking,
      question,
      questions: known,
      before: main.turns.map(({ question, reply }) => ({
        question,
        answer: reply.text,
      })),
    });
  };
  const submit = () => {
    if (!text.trim()) return;
    submitMessage({
      ...{ key, chat, text: message, t, problem: setProblem },
      send: () => {
        if (!ready) return;
        send(message);
        empty();
      },
      added: empty,
    });
  };
  const reply = (id: string, answer: string | null) =>
    answerCard({
      ...{ key, chat, vault: asking.vault, questions, id, answer, t },
      ...{ send, problem: setProblem },
    });
  const toMain = () => leaveSide(chatKey, true);
  const extra: ComponentProps<typeof ChatTurn>['extra'] = (place, turn) =>
    place === 'proposal' &&
    turn.reply.project && (
      <button type="button" className="secondary" onClick={toMain}>
        {t('sideProject')}
      </button>
    );
  return (
    <aside className="side-chat" aria-label={t('sideChat')}>
      <header className="course-learn-topbar">
        <h2>{t('sideChat')}</h2>
        {turns.length > 0 && (
          <button
            type="button"
            className="course-learn-icon"
            onClick={toMain}
            aria-label={t('sideToMain')}
            title={t('sideToMain')}
          >
            <Maximize2 size={16} />
          </button>
        )}
        <button
          type="button"
          className="course-learn-icon"
          onClick={onClose}
          aria-label={t('sideClose')}
          title={t('sideClose')}
        >
          <X size={18} />
        </button>
      </header>
      <div
        ref={log}
        className="course-learn-log"
        role="log"
        aria-label={t('sideChat')}
        aria-busy={!!draft?.text}
        onScroll={({ currentTarget: element }) => {
          following.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            80;
        }}
      >
        <div className="course-learn-thread">
          {!turns.length && !draft && (
            <p className="course-learn-empty">{t('sideHint')}</p>
          )}
          {turns.map((turn, index) => (
            <ChatTurn
              key={index}
              turn={turn}
              index={index}
              label={t('assistantReply')}
              sourcesLabel={t('learnSources')}
              questions={questions}
              answering
              again
              againDisabled={busy}
              onSave={onSave}
              onAnswer={reply}
              onAgain={(asked) => send(asked)}
              extra={extra}
              t={t}
            />
          ))}
          <LiveTurn
            chat={chat}
            label={t('assistantReply')}
            questions={questions}
            onAnswer={reply}
            t={t}
          />
          {busy && !draft?.text && (
            <p className="course-learn-typing" role="status">
              <span aria-hidden="true" />
              {t('assistantWaiting')}
            </p>
          )}
          {!busy && (
            <>
              <Mails
                chatId={chat.chatId}
                onContinue={(message) => send(message)}
                t={t}
              />
              <ChatReminders chatId={chat.chatId} today={asking.today} t={t} />
            </>
          )}
          <EarlierQuestions {...{ turns, questions, t }} onAnswer={reply} />
          <MemoryReview
            conversationKey={key}
            chat={chat}
            vault={asking.vault}
            busy={busy}
            t={t}
          />
        </div>
      </div>
      <div className="course-learn-bottom">
        {(problem || chat.error) && (
          <p className="alert error course-learn-error" role="alert">
            {problem || chat.error}
          </p>
        )}
        <TooLong text={message} t={t} />
        {quote && (
          <div className="side-quote">
            <blockquote>{quote}</blockquote>
            <button
              type="button"
              className="icon-button"
              onClick={() => onQuote('')}
              aria-label={t('sideQuoteRemove')}
              title={t('sideQuoteRemove')}
            >
              <X size={14} />
            </button>
          </div>
        )}
        <form
          className="course-learn-composer"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <MessageField
            field={input}
            value={text}
            onChange={setText}
            placeholder={t(quote ? 'sideQuestion' : 'sideNext')}
            t={t}
          />
          {busy && (
            <button
              type="button"
              className="course-learn-send"
              aria-label={t('learnStop')}
              title={t('learnStop')}
              onClick={() => {
                const asked = stopTurn(key);
                if (asked) back(asked);
              }}
            >
              <Square size={14} fill="currentColor" />
            </button>
          )}
          {(!busy || chat.canAdd) && (
            <button
              type="submit"
              className="course-learn-send"
              disabled={!text.trim() || tooLong(message) || (!busy && !ready)}
              aria-label={t(busy ? 'addedSend' : 'assistantSend')}
              title={t(busy ? 'addedSend' : 'assistantSend')}
            >
              <ArrowUp size={18} />
            </button>
          )}
        </form>
      </div>
      <AskAbout log={log} onAsk={onQuote} t={t} />
    </aside>
  );
}
