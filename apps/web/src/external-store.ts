// The external agent's chats, memory and settings, and the loop that runs
// it. Everything belongs to the unlocked vault, not to a page: a research
// goes on while the user is elsewhere in the app and is saved as it grows.
import { answering, keepAwake } from './native-app';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  applyToChat,
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL,
  EXTERNAL_PREPROMPT,
  EXTERNAL_PROTOCOL,
  externalChatSchema,
  externalMemorySchema,
  externalPrompt,
  externalSettingsSchema,
  readExternalReply,
  type ExternalAction,
  type ExternalChange,
  type ExternalChat,
  type ExternalMemory,
  type ExternalModel,
  type ExternalSettings,
  type ExternalStatus,
  type ExternalTurn,
} from '../../../packages/domain/src/external-agent';
import { withAdded } from '../../../packages/domain/src/agent';
import { chatTitle } from '../../../packages/domain/src/assistant-chats';
import { linksInText } from '../../../packages/domain/src/web-links';
import {
  externalStatus,
  ExternalError,
  runExternalStep,
} from './assistant-api';
import { systemNotification } from './assistant-runs';
import type { PrivateVaultController } from './private-vault-controller';
import { readMail, recordMails } from './mails';
import { readPages } from './read-links';
import { onVaultContent } from './vault-changes';
import { errorText, type T } from './ui';
import {
  webReaders,
  searchWithExtension,
  WebSearchProblem,
} from './web-search';

const PATH = '/api/external';
const storedSchema = z.object({
  chats: z.array(externalChatSchema),
  memory: z.array(externalMemorySchema),
  settings: externalSettingsSchema.nullable(),
});

type State = {
  loaded: boolean;
  chats: ExternalChat[];
  memory: ExternalMemory[];
  settings: ExternalSettings;
  /** The chat on screen; one without turns is not stored yet. */
  current: ExternalChat;
  status: ExternalStatus | null;
  /** The chat being worked on. */
  running: string | null;
  /** The user added something the agent has not been given yet. */
  unread: boolean;
  error: string;
};
/** Changes many times a second, so it is kept apart from the rest. */
export type Live = {
  step: number;
  model: string | null;
  phase: 'thinking' | 'writing' | 'searching' | 'reading' | 'waiting';
  detail: string;
  text: string;
} | null;

function emptyChat(): ExternalChat {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    title: '',
    created_at: now,
    updated_at: now,
    turns: [],
    notes: [],
    document: { title: '', sections: [] },
    sources: [],
  };
}
const fresh = (): State => ({
  loaded: false,
  chats: [],
  memory: [],
  settings: DEFAULT_EXTERNAL_SETTINGS,
  current: emptyChat(),
  status: null,
  running: null,
  unread: false,
  error: '',
});

export class ExternalStore {
  state: State = fresh();
  live: Live = null;
  /** The screen is open; a finished research needs no notification then. */
  watched = false;
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  /** Adds to the task being worked on; false if it does not fit. */
  private adding: ((text: string) => boolean) | null = null;
  private flushing: ReturnType<typeof setTimeout> | undefined;
  private statusAt = 0;
  /** Counts local changes, so an older read never undoes one. */
  private edits = { memory: 0, settings: 0 };
  /** Changes on their way into the vault; a read may not know them yet. */
  private pending = { memory: 0, settings: 0 };
  private deleted = new Set<string>();
  private unsaved = new Set<string>();

  constructor(readonly vault: PrivateVaultController) {
    // Locking the account stops the work and forgets everything readable.
    vault.listeners.add(() => {
      if (vault.unlocked || (!this.state.loaded && !this.state.running)) return;
      this.controller?.abort();
      this.controller = null;
      this.state = fresh();
      this.setLive(null);
    });
    // What another device saved appears without opening the page again.
    onVaultContent(vault, () => this.follow());
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private emit() {
    for (const listener of this.listeners) listener();
  }
  private set(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    if ('running' in change)
      keepAwake('external', change.running ? answering : null);
    this.emit();
  }
  private setLive(live: Live) {
    clearTimeout(this.flushing);
    this.flushing = undefined;
    this.live = live;
    this.emit();
  }
  /** Streamed text reaches the screen a few times a second, not per word. */
  private stream(live: () => NonNullable<Live>) {
    this.flushing ??= setTimeout(() => {
      this.flushing = undefined;
      if (this.controller) {
        this.live = live();
        this.emit();
      }
    }, 120);
  }

  /** Shows what this device's copy says now. */
  private follow() {
    if (!this.state.loaded) return;
    const show = this.reader();
    this.vault
      .peek(PATH)
      .then((raw) => {
        if (this.state.loaded) show(raw);
      })
      .catch(() => {});
  }

  /** Shows what a read that begins now returns. */
  private reader() {
    const before = { ...this.edits };
    const complete = {
      memory: !this.pending.memory,
      settings: !this.pending.settings,
    };
    return (raw: unknown) => {
      const stored = storedSchema.parse(raw);
      // What changed here since the read began is newer than the read.
      const local = new Map(this.state.chats.map((chat) => [chat.id, chat]));
      const chats = stored.chats
        .filter(({ id }) => !this.deleted.has(id))
        .map((chat) => {
          const own = local.get(chat.id);
          return own && own.updated_at >= chat.updated_at ? own : chat;
        });
      // Chats begun here that the read does not know yet.
      for (const chat of this.state.chats)
        if (
          this.unsaved.has(chat.id) &&
          !chats.some(({ id }) => id === chat.id)
        )
          chats.unshift(chat);
      const { current, running } = this.state;
      const newer = chats.find(
        ({ id, updated_at }) =>
          id === current.id && updated_at > current.updated_at,
      );
      this.set({
        loaded: true,
        chats,
        ...(newer && running !== current.id && { current: newer }),
        ...(complete.memory &&
          this.edits.memory === before.memory && { memory: stored.memory }),
        ...(complete.settings &&
          this.edits.settings === before.settings && {
            settings: stored.settings ?? DEFAULT_EXTERNAL_SETTINGS,
          }),
      });
    };
  }

  async load() {
    const show = this.reader();
    let synced = false;
    const copy = this.vault
      .peek(PATH)
      .then((raw) => {
        if (!synced) show(raw);
      })
      .catch(() => {});
    try {
      const raw = await this.vault.api(PATH, 'GET');
      synced = true;
      show(raw);
    } catch (error) {
      await copy;
      if (!this.state.loaded) this.set({ error: errorText(error) });
    }
  }
  private async store(change: ExternalChange) {
    const parts = [
      ...(change.remember || change.forget ? (['memory'] as const) : []),
      ...(change.settings ? (['settings'] as const) : []),
    ];
    for (const part of parts) {
      this.edits[part]++;
      this.pending[part]++;
    }
    if (change.deleteChat) this.deleted.add(change.deleteChat);
    try {
      await this.vault.api(PATH, 'PUT', change);
    } catch (error) {
      if (this.vault.unlocked) this.set({ error: errorText(error) });
    } finally {
      for (const part of parts) this.pending[part]--;
      // Reads were skipped meanwhile; they may have brought other news.
      if (parts.length) this.follow();
    }
  }

  /** Credit and models; asked again only after `age` milliseconds. */
  async refreshStatus(age = 0) {
    if (Date.now() - this.statusAt < age) return;
    this.statusAt = Date.now();
    try {
      const status = await externalStatus(
        this.vault.account,
        new AbortController().signal,
      );
      this.set({ status });
    } catch {
      // The last known credit stays; the next refresh tries again.
      this.statusAt = 0;
    }
  }

  newChat() {
    this.set({ current: emptyChat(), error: '' });
  }
  openChat(id: string) {
    const chat = this.state.chats.find((item) => item.id === id);
    if (chat) this.set({ current: chat, error: '' });
  }
  deleteChat(id: string) {
    if (this.state.running === id) this.stop();
    this.mark(id, false);
    this.set({
      chats: this.state.chats.filter((chat) => chat.id !== id),
      ...(this.state.current.id === id && { current: emptyChat() }),
    });
    void this.store({ deleteChat: id });
  }
  forget(id: string | null) {
    const forget =
      id === null ? this.state.memory.map((entry) => entry.id) : [id];
    this.set({
      memory: this.state.memory.filter((entry) => !forget.includes(entry.id)),
    });
    void this.store({ forget });
  }
  saveSettings(change: Partial<ExternalSettings>) {
    const settings = externalSettingsSchema.parse({
      ...this.state.settings,
      ...change,
    });
    this.set({ settings });
    void this.store({ settings });
  }
  stop() {
    this.controller?.abort();
  }

  /** Puts a changed chat on screen and into the list. */
  private show(chat: ExternalChat, added = false) {
    // Deleted while it was being worked on: it stays deleted.
    if (!added && !this.state.chats.some(({ id }) => id === chat.id)) return;
    this.set({
      chats: [chat, ...this.state.chats.filter(({ id }) => id !== chat.id)],
      ...(this.state.current.id === chat.id && { current: chat }),
    });
  }

  /**
   * Notes on this device that a chat is being worked on. The note stays when
   * the tab is closed or the account locked, and the work goes on afterwards.
   */
  private mark(id: string, working: boolean) {
    const key = `${this.markPrefix}${id}`;
    try {
      if (working) localStorage.setItem(key, '1');
      else localStorage.removeItem(key);
    } catch {
      // Without storage an interrupted task waits for Continue.
    }
  }
  private get markPrefix() {
    return `back-on-track:external-working:${this.vault.account}:`;
  }
  private marked() {
    try {
      return Object.keys(localStorage)
        .filter((key) => key.startsWith(this.markPrefix))
        .map((key) => key.slice(this.markPrefix.length));
    } catch {
      return [];
    }
  }
  private lock(id: string, options: LockOptions, work: () => Promise<void>) {
    return navigator.locks
      ? navigator.locks.request(`${this.markPrefix}${id}`, options, work)
      : work();
  }

  private resuming = new Set<string>();
  /**
   * Goes on with what was interrupted on this device. A chat another tab is
   * working on is taken over only once that tab is gone.
   */
  resume(today: string, t: T) {
    if (!this.vault.unlocked) return;
    for (const id of this.marked()) {
      if (this.resuming.has(id) || this.state.running === id) continue;
      this.resuming.add(id);
      void this.lock(id, {}, async () => {
        const waiting = () => this.vault.unlocked && this.marked().includes(id);
        if (!waiting()) return;
        await this.load();
        // Another chat is at work here; its end looks for this one again.
        if (!this.state.loaded || this.state.running || !waiting()) return;
        const chat = this.state.chats.find((item) => item.id === id);
        if (chat?.turns.at(-1)?.done !== false) return this.mark(id, false);
        // The page then opens with the task instead of an empty chat.
        if (!this.state.current.turns.length) this.set({ current: chat });
        await this.run(chat, today, t, true);
      })
        .catch(() => {})
        .finally(() => this.resuming.delete(id));
    }
  }

  /** Goes on with the unfinished task of the chat on screen. */
  async continue(today: string, t: T) {
    const chat = this.state.current;
    if (this.state.running || chat.turns.at(-1)?.done !== false) return;
    await this.lock(chat.id, { ifAvailable: true }, () =>
      this.run(chat, today, t, true),
    );
    this.resume(today, t);
  }

  /** Answers a question: step after step until the agent is done. */
  async send(question: string, today: string, t: T) {
    if (this.state.running || !question.trim()) return;
    const chat: ExternalChat = {
      ...this.state.current,
      title: this.state.current.title || chatTitle(question),
      updated_at: new Date().toISOString(),
      turns: [
        ...this.state.current.turns,
        {
          question: question.trim().slice(0, EXTERNAL.question),
          answer: '',
          at: new Date().toISOString(),
          done: false,
          cost: 0,
          models: [],
          log: [],
        },
      ].slice(-EXTERNAL.turns),
    };
    await this.lock(chat.id, { ifAvailable: true }, () =>
      this.run(chat, today, t),
    );
    this.resume(today, t);
  }

  /**
   * Adds a message to the task of the chat on screen while it is being
   * worked on. The agent gets it with its next step.
   */
  add(text: string): 'added' | 'closed' | 'full' {
    const message = text.trim();
    if (
      !this.adding ||
      !message ||
      this.state.running !== this.state.current.id
    )
      return 'closed';
    return this.adding(message) ? 'added' : 'full';
  }

  /** Works on the last turn of a chat until it is finished. */
  private async run(
    begun: ExternalChat,
    today: string,
    t: T,
    continued = false,
  ) {
    if (this.state.running) return;
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    let chat = begun;
    const turn = (change: Partial<ExternalTurn>) => {
      chat = {
        ...chat,
        updated_at: new Date().toISOString(),
        turns: [
          ...chat.turns.slice(0, -1),
          { ...chat.turns.at(-1)!, ...change },
        ],
      };
    };
    const log = (...lines: string[]) =>
      turn({
        log: [
          ...chat.turns.at(-1)!.log,
          ...lines.map((line) => line.replace(/\s+/g, ' ').slice(0, 300)),
        ].slice(-300),
      });
    let saving: Promise<unknown> | null = null;
    let savedAt = 0;
    /** Keeps the work safe while it grows, without saving every step. */
    const checkpoint = () => {
      if (saving || Date.now() - savedAt < 45_000) return;
      saving = this.store({ chat }).finally(() => {
        saving = null;
        savedAt = Date.now();
      });
    };
    // Before a phone or browser may end the page, the newest state is saved.
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      savedAt = 0;
      checkpoint();
    };
    document.addEventListener('visibilitychange', hidden);
    /** Added in this run, and how many of them the agent was given. */
    const added: string[] = [];
    let read = 0;
    const adding = (text: string) => {
      const question = withAdded(chat.turns.at(-1)!.question, [text]);
      if (question.length > EXTERNAL.question) return false;
      // Part of the task from now on, so it also survives a closed tab.
      turn({ question });
      added.push(text);
      this.set({ unread: true });
      this.show(chat);
      savedAt = 0;
      checkpoint();
      return true;
    };
    this.adding = adding;
    this.set({ running: chat.id, unread: false, error: '' });
    this.unsaved.add(chat.id);
    this.show(chat, true);
    this.mark(chat.id, true);

    let failure = '';
    try {
      // Without the stored memory the agent would work as if it had none.
      if (!this.state.loaded) await this.load();
      if (!this.state.loaded) throw new Error(this.state.error);
      // From here on the task survives a closed tab.
      checkpoint();
      const [ids, mail] = await Promise.all([
        webReaders(this.vault).catch(() => []),
        readMail(this.vault, 'external'),
        this.refreshStatus(60_000),
      ]);
      let web = ids.length > 0;
      let model: string | null = null;
      let paid = this.state.settings.paidModels;
      let results: string[] = continued
        ? [
            'You were interrupted and the results of your last steps are gone. Your notes and the document are complete: go on from there, and open or read again what you need.',
          ]
        : [];
      /** Pages of this run that name an address, for its emails. */
      const mailPages: { url: string; text: string }[] = [];
      let retries = 0;
      let stalled = 0;
      /** Told that only <done/> ends the task. */
      let reminded = false;
      let shortened = false;
      /** Pages the agent may open: nothing it made up, nothing smuggled in. */
      const seen = new Set([
        ...chat.sources.map(({ url }) => url),
        ...chat.turns.flatMap((item) => addresses(item.question)),
      ]);
      for (let step = 1; step <= EXTERNAL.steps; step++) {
        signal.throwIfAborted();
        const { settings, status, memory } = this.state;
        const given = added.length;
        const news = added.slice(read);
        if (news.length) {
          for (const url of news.flatMap(addresses)) seen.add(url);
          stalled = 0;
          reminded = false;
          this.set({ unread: false });
        }
        const spent = chat.turns.at(-1)!.cost;
        const credit = status?.credit;
        // No credit report means no known limit; the service decides then.
        const allowed =
          paid &&
          spent < settings.maxCost &&
          (credit?.remaining === null ||
            credit?.remaining === undefined ||
            credit.remaining > 0);
        const models = allowed ? (status?.models ?? []) : [];
        if (model && !models.some(({ id }) => id === model)) model = null;
        const progress: NonNullable<Live> = {
          step,
          model,
          phase: 'thinking',
          detail: '',
          text: '',
        };
        this.setLive(progress);
        const build = () =>
          externalPrompt({
            chat,
            memory,
            status,
            models,
            model,
            spent,
            maxCost: settings.maxCost,
            web,
            step,
            stalled,
            today,
            results,
            added: news,
            mail,
          });
        const system = `${settings.preprompt ?? EXTERNAL_PREPROMPT}\n\n${EXTERNAL_PROTOCOL}`;
        let prompt = build();
        const price = models.find(({ id }) => id === model);
        if (
          price &&
          spent + highestCost(price, system.length + prompt.length) >
            Math.min(settings.maxCost, credit?.remaining ?? Infinity)
        ) {
          log(`${model}: ${t('externalLogTooExpensive')}`);
          results = [
            ...results.slice(-1),
            `A step with ${model} could cost more than is left for this task. The local model continues.`,
          ];
          model = null;
          prompt = build();
          this.setLive({ ...progress, model });
        }
        /** Waits longer each time; the task itself goes on. */
        const again = async (reason: string) => {
          if (retries++ >= EXTERNAL.retries) return false;
          this.setLive({ ...progress, phase: 'waiting', detail: reason });
          await pause(Math.min(retries * 5_000, 60_000), signal);
          step--;
          return true;
        };
        let reply;
        try {
          reply = await runExternalStep(
            this.vault.account,
            {
              kind: 'external',
              system,
              prompt,
              ...(model && { model }),
              store: false,
            },
            signal,
            (text) =>
              this.stream(() => {
                const partial = readExternalReply(text);
                return {
                  ...progress,
                  phase: partial.writing ? 'writing' : 'thinking',
                  detail: partial.writing ?? '',
                  text: partial.text,
                };
              }),
          );
        } catch (error) {
          signal.throwIfAborted();
          const status = error instanceof ExternalError ? error.status : 0;
          if (model) {
            // Without credit, or when a paid model fails, the free one goes on.
            log(`${model}: ${errorText(error)}`);
            if (status === 402) {
              paid = false;
              void this.refreshStatus();
            }
            model = null;
            continue;
          }
          if (
            (!status || status >= 500 || status === 408 || status === 429) &&
            (await again(errorText(error)))
          )
            continue;
          // Too long for the model: the results are what can be left out.
          if ((status === 400 || status === 413) && !shortened) {
            shortened = true;
            results = [
              'The results of your last steps were too long and were left out. Read less at once.',
            ];
            continue;
          }
          throw error;
        }
        const { text, actions } = readExternalReply(reply.text);
        // The service names the cost only for some models.
        const cost = !model
          ? 0
          : (reply.usage?.cost ??
            ((reply.usage?.input ?? (system.length + prompt.length) / 3) *
              (price?.input ?? 0) +
              (reply.usage?.output ?? reply.text.length / 3) *
                (price?.output ?? 0)) /
              1_000_000);
        if (!text && !actions.length) {
          turn({ cost: spent + cost });
          if (cost > 0) this.charge(cost);
          if (model) {
            model = null;
            continue;
          }
          if (await again(t('externalNoReply'))) continue;
          throw new Error(t('externalEmptyReply'));
        }
        retries = 0;
        shortened = false;
        read = given;
        const before = chat;
        chat = applyToChat(chat, actions);
        const used = model ?? status?.local ?? 'local';
        turn({
          cost: spent + cost,
          models: [...new Set([...chat.turns.at(-1)!.models, used])].slice(-20),
          ...(text && { answer: text.slice(0, EXTERNAL.answer) }),
        });
        if (cost > 0) this.charge(cost);
        this.remember(actions);
        const work = await this.perform(actions, {
          chat: () => chat,
          ids,
          web,
          seen,
          signal,
          t,
          progress: (change) => this.setLive({ ...progress, text, ...change }),
        });
        web = work.web;
        for (const [, url, text] of work.results
          .join('\n')
          .matchAll(/<page url="([^"]*)">([\s\S]*?)<\/page>/g))
          if (/@|[[({]\s*(?:at|ät)\s*[\])}]/i.test(text!))
            mailPages.push({ url: url!, text: text! });
        log(...work.log);
        const known = new Set(chat.sources.map(({ url }) => url));
        if (work.sources.some(({ url }) => !known.has(url))) {
          chat = {
            ...chat,
            sources: [
              ...chat.sources,
              ...work.sources.filter(({ url }) => !known.has(url)),
            ].slice(-EXTERNAL.sources),
          };
        }
        const offers = actions.flatMap((action) =>
          action.type === 'email' ? [action.mail] : [],
        );
        if (offers.length) {
          const waiting = await recordMails(
            this.vault,
            offers,
            { scope: 'external', chatId: chat.id, place: t('externalAgent') },
            {
              typed: chat.turns.map(({ question }) => question),
              pages: mailPages,
            },
          );
          log(`${t('mailTitle')}: ${offers.map(({ to }) => to).join(', ')}`);
          work.results.push(
            waiting
              ? 'Your email waits for the yes of the user. Go on with the rest, do not wait for it.'
              : 'You proposed this email before; it was not added again.',
          );
        }
        for (const action of actions)
          if (action.type === 'model')
            if (action.id === 'local' || action.id === status?.local)
              model = null;
            else if (models.some(({ id }) => id === action.id)) {
              model = action.id;
              log(`→ ${model}`);
            } else
              work.results.push(
                `The model "${action.id}" cannot be used now; continuing locally.`,
              );
        if (reply.cut)
          work.results.push(
            'Your last reply was cut off. Everything before the cut was kept; continue exactly there.',
          );
        results = [...results.slice(-1), work.results.join('\n\n')];
        const ending: boolean =
          !reply.cut &&
          (actions.some(({ type }) => type === 'done') ||
            (!actions.length && reminded));
        // The user added something while the last reply was written.
        const finished = ending && added.length === read;
        if (ending && !finished)
          results.push(
            `The task is not finished: the user added something while you wrote your last reply. Work it in, then give the complete final answer again. Your final answer was:\n${text}`,
          );
        // Models announce their next step and forget to take it.
        reminded = !reply.cut && !actions.length && !ending;
        if (reminded)
          results.push(
            'Your last reply had no tag, so nothing happened. If anything is left to do, do it now with tags. If the task is finished, or you must wait for the user, reply only with <done/>; your last text is then the final answer.',
          );
        const changed =
          chat.notes !== before.notes ||
          chat.sources !== before.sources ||
          JSON.stringify(chat.document) !== JSON.stringify(before.document);
        stalled = changed ? 0 : stalled + 1;
        if (finished) turn({ done: true });
        this.show(chat);
        if (finished) break;
        // Told to finish and still going round in circles.
        if (stalled >= 2 * EXTERNAL.stalled)
          throw new Error(t('externalStalled'));
        checkpoint();
      }
    } catch (error) {
      if (!signal.aborted) failure = errorText(error);
    } finally {
      document.removeEventListener('visibilitychange', hidden);
      if (this.adding === adding) this.adding = null;
    }
    // Locked meanwhile: everything was already cleared.
    if (this.controller !== controller) return;
    this.controller = null;
    this.mark(chat.id, false);
    turn({});
    this.setLive(null);
    this.show(chat);
    this.set({
      running: null,
      unread: false,
      ...(failure && { error: failure }),
    });
    if (this.state.chats.some(({ id }) => id === chat.id)) {
      await saving;
      await this.store({ chat });
      this.unsaved.delete(chat.id);
    }
    if (chat.turns.at(-1)!.cost > 0)
      // The service books costs with a delay.
      setTimeout(() => void this.refreshStatus(), 60_000);
    if (
      !signal.aborted &&
      (!this.watched || document.visibilityState !== 'visible')
    )
      void systemNotification(!failure);
  }

  /** Shows a cost at once; the service reports it a little later. */
  private charge(cost: number) {
    const { status } = this.state;
    if (!status?.credit) return;
    const { credit } = status;
    this.set({
      status: {
        ...status,
        credit: {
          ...credit,
          spent: credit.spent + cost,
          remaining:
            credit.remaining === null
              ? null
              : Math.max(0, credit.remaining - cost),
        },
      },
    });
  }

  private remember(actions: ExternalAction[]) {
    const before = this.state.memory;
    let memory = before;
    for (const action of actions) {
      if (action.type === 'forget')
        memory = memory.filter(({ id }) => id !== action.id);
      if (
        action.type === 'remember' &&
        !memory.some(
          ({ text }) => text.toLowerCase() === action.text.toLowerCase(),
        )
      )
        memory = [
          ...memory,
          {
            id: crypto.randomUUID().slice(0, 8),
            text: action.text.slice(0, EXTERNAL.memory),
            savedAt: new Date().toISOString(),
          },
        ].slice(-EXTERNAL.memories);
    }
    const remember = memory.filter((entry) => !before.includes(entry));
    const forget = before
      .filter((entry) => !memory.includes(entry))
      .map(({ id }) => id);
    if (!remember.length && !forget.length) return;
    this.set({ memory });
    void this.store({ remember, forget });
  }

  /** Carries out what the agent asked for and collects the results. */
  private async perform(
    actions: ExternalAction[],
    run: {
      chat: () => ExternalChat;
      ids: string[];
      web: boolean;
      seen: Set<string>;
      signal: AbortSignal;
      t: T;
      progress: (change: Partial<NonNullable<Live>>) => void;
    },
  ) {
    const { ids, seen, signal, t } = run;
    let { web } = run;
    const results: string[] = [];
    const log: string[] = [];
    const sources: { title: string; url: string }[] = [];
    const texts = (type: 'search' | 'read') => [
      ...new Set(
        actions.flatMap((action) =>
          action.type === type ? [action.text.trim()] : [],
        ),
      ),
    ];
    const page = (title: string, url: string, text: string) =>
      `<page url="${url}">\n${title}\n${text}\n</page>`;
    const problem = (error: unknown) => {
      signal.throwIfAborted();
      // One page or search that fails never ends the task.
      if (!(error instanceof WebSearchProblem)) return errorText(error);
      if (error.reason === 'failed') return error.detail || 'failed';
      // Missing or not allowed: no use in trying again in this run.
      web = false;
      return t(
        error.reason === 'extension'
          ? 'assistantWebNoExtension'
          : 'assistantWebNoPermission',
      );
    };
    for (const query of texts('search').slice(0, 3)) {
      if (!web) break;
      run.progress({ phase: 'searching', detail: query });
      try {
        const found = await searchWithExtension(ids, query, signal);
        log.push(`${t('externalLogSearch')}: ${query}`);
        for (const { title, url, text } of found) {
          seen.add(url);
          for (const link of addresses(text)) seen.add(link);
          sources.push({ title, url });
        }
        results.push(
          `Search "${query}":\n${found.map(({ title, url, text }) => page(title, url, text)).join('\n')}`,
        );
      } catch (error) {
        const reason = problem(error);
        log.push(`${t('externalLogSearch')}: ${query} – ${reason}`);
        results.push(`Search "${query}" failed: ${reason}`);
      }
    }
    const wanted = texts('read').slice(0, 3);
    const urls = wanted.filter((url) => seen.has(url));
    for (const url of wanted)
      if (!seen.has(url))
        results.push(
          `${url} was not opened: it is not in any result, note or message. Search for it first.`,
        );
    if (web && urls.length) {
      run.progress({
        phase: 'reading',
        detail: urls.map((url) => new URL(url).hostname).join(', '),
      });
      try {
        const { pages, failed } = await readPages(
          ids,
          urls,
          signal,
          t,
          true,
        ).catch((error: unknown) => {
          // Extensions before 1.18 do not know about links.
          if (
            !(error instanceof WebSearchProblem) ||
            error.reason !== 'extension'
          )
            throw error;
          return readPages(ids, urls, signal, t);
        });
        for (const { title, url, text, links = [] } of pages) {
          log.push(`${t('externalLogRead')}: ${title || url}`);
          sources.push({ title, url });
          const next = links.slice(0, 40);
          for (const link of next) seen.add(link.url);
          for (const link of addresses(text)) seen.add(link);
          results.push(
            page(
              title,
              url,
              text +
                (next.length
                  ? `\nLinks: ${next.map((link) => `${link.text.slice(0, 80)} <${link.url}>`).join('; ')}`
                  : ''),
            ),
          );
        }
        for (const { url, reason } of failed) {
          log.push(`${t('externalLogRead')}: ${url} – ${reason}`);
          results.push(`${url} could not be read: ${reason}`);
        }
      } catch (error) {
        const reason = problem(error);
        log.push(`${t('externalLogRead')}: ${reason}`);
        results.push(`Reading failed: ${reason}`);
      }
    }
    for (const action of actions) {
      if (action.type === 'section' || action.type === 'append')
        log.push(`${t('externalLogWrote')}: ${action.title}`);
      if (action.type === 'open') {
        const section = run
          .chat()
          .document.sections.find(
            ({ title }) => title.toLowerCase() === action.title.toLowerCase(),
          );
        results.push(
          section
            ? `Section "${section.title}":\n${section.markdown}`
            : `There is no section "${action.title}".`,
        );
      }
    }
    // Every result keeps a fair share when they are too long together.
    const share = Math.floor(EXTERNAL.results / Math.max(1, results.length));
    return {
      web,
      log,
      sources: sources.map(({ title, url }) => ({
        title: title.slice(0, 300),
        url,
      })),
      results: results.map((text) =>
        text.length > share ? `${text.slice(0, share)}\n[… shortened]` : text,
      ),
    };
  }
}

/** What a step costs at most: about three characters are one token. */
const highestCost = (price: ExternalModel, characters: number) =>
  ((characters / 3) * price.input + EXTERNAL.maxTokens * price.output) /
  1_000_000;

/** All public addresses in a text (linksInText stops at three). */
function addresses(text: string) {
  return (text.match(/https:\/\/[^\s<>"'`]+/gi) ?? []).flatMap((url) =>
    linksInText(url),
  );
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

const stores = new WeakMap<PrivateVaultController, ExternalStore>();
export function externalStore(vault: PrivateVaultController) {
  let store = stores.get(vault);
  if (!store) stores.set(vault, (store = new ExternalStore(vault)));
  return store;
}
export const useExternalState = (store: ExternalStore) =>
  useSyncExternalStore(store.subscribe, () => store.state);
export const useExternalLive = (store: ExternalStore) =>
  useSyncExternalStore(store.subscribe, () => store.live);
