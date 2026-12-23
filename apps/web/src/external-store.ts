// The external agent's chats, memory and settings, and the loop that runs
// it. Everything belongs to the unlocked vault, not to a page: a research
// goes on while the user is elsewhere in the app and is saved as it grows.
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL,
  EXTERNAL_PREPROMPT,
  externalChatSchema,
  externalMemorySchema,
  externalSettingsSchema,
  type ExternalChange,
  type ExternalChat,
  type ExternalMemory,
  type ExternalSettings,
  type ExternalStatus,
} from '../../../packages/domain/src/external-agent';
import { chatTitle } from '../../../packages/domain/src/assistant-chats';
import { systemNotification } from './assistant-runs';
import type { PrivateVaultController } from './private-vault-controller';
import {
  ExternalModels,
  LocalModel,
  sendTeamStep,
  teamStatus,
  type SendStep,
} from './teams/external-client';
import { ExternalTeam, type TeamLive } from './teams/external-team';
import { createWebTool } from './teams/web-tool';
import { errorText, type T } from './ui';
import { pairedExtensionIds } from './web-search';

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
  error: string;
};
/** Changes many times a second, so it is kept apart from the rest. */
export type Live = TeamLive | null;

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
  error: '',
});

export class ExternalStore {
  state: State = fresh();
  live: Live = null;
  /** The screen is open; a finished research needs no notification then. */
  watched = false;
  private listeners = new Set<() => void>();
  private controller: AbortController | null = null;
  private latest: Live = null;
  private flushing: ReturnType<typeof setTimeout> | undefined;
  private statusAt = 0;
  /** Counts local changes, so an older read never undoes one. */
  private edits = { memory: 0, settings: 0 };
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
    this.emit();
  }
  private setLive(live: Live) {
    clearTimeout(this.flushing);
    this.flushing = undefined;
    this.live = live;
    this.emit();
  }
  /** Streamed text reaches the screen a few times a second, not per word. */
  private stream(live: NonNullable<Live>) {
    this.latest = live;
    this.flushing ??= setTimeout(() => {
      this.flushing = undefined;
      if (this.controller) {
        this.live = this.latest;
        this.emit();
      }
    }, 120);
  }

  async load() {
    const before = { ...this.edits };
    const show = (raw: unknown) => {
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
      this.set({
        loaded: true,
        chats,
        ...(this.edits.memory === before.memory && { memory: stored.memory }),
        ...(this.edits.settings === before.settings && {
          settings: stored.settings ?? DEFAULT_EXTERNAL_SETTINGS,
        }),
      });
    };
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
  private store(change: ExternalChange) {
    if (change.remember || change.forget) this.edits.memory++;
    if (change.settings) this.edits.settings++;
    if (change.deleteChat) this.deleted.add(change.deleteChat);
    return this.vault.api(PATH, 'PUT', change).catch((error: unknown) => {
      if (this.vault.unlocked) this.set({ error: errorText(error) });
    });
  }

  /** Credit and models; asked again only after `age` milliseconds. */
  async refreshStatus(age = 0) {
    if (Date.now() - this.statusAt < age) return;
    this.statusAt = Date.now();
    try {
      const status = await teamStatus(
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

  /** Answers a question: step after step until the agent is done. */
  async send(question: string, today: string, t: T) {
    if (this.state.running || !question.trim()) return;
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    let chat: ExternalChat = {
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
    this.set({ running: chat.id, error: '' });
    this.unsaved.add(chat.id);
    this.show(chat, true);

    let failure = '';
    try {
      // The settings hold the instructions and limits.
      if (!this.state.loaded) await this.load();
      if (!this.state.loaded) throw new Error(this.state.error);
      const [ids] = await Promise.all([
        pairedExtensionIds(this.vault).catch(() => []),
        this.refreshStatus(60_000),
      ]);
      const { settings, status } = this.state;
      const send: SendStep = (...request) =>
        sendTeamStep(this.vault.account, ...request);
      // The team gets models, the web and the question; never the vault.
      const team = new ExternalTeam({
        local: new LocalModel(send),
        external:
          settings.paidModels && status?.models.length
            ? new ExternalModels({
                send,
                models: status.models,
                // No credit report means no known limit; the service decides.
                maxCost: Math.min(
                  settings.maxCost,
                  status.credit?.remaining ?? Infinity,
                ),
                maxRequests: EXTERNAL.requests,
                onCost: (cost) => this.charge(cost),
              })
            : null,
        web: createWebTool({ ids, t, signal }),
        workers: settings.workers,
        instructions: settings.preprompt ?? EXTERNAL_PREPROMPT,
        status,
        t,
      });
      await team.run({
        chat,
        today,
        signal,
        onChat: (next) => {
          if (this.controller !== controller) return;
          chat = { ...next, updated_at: new Date().toISOString() };
          this.show(chat);
          checkpoint();
        },
        onLive: (live, streaming) => {
          if (this.controller !== controller) return;
          if (streaming) this.stream(live);
          else this.setLive(live);
        },
      });
    } catch (error) {
      if (!signal.aborted) failure = errorText(error);
    }
    // Locked meanwhile: everything was already cleared.
    if (this.controller !== controller) return;
    this.controller = null;
    this.setLive(null);
    this.show(chat);
    this.set({ running: null, ...(failure && { error: failure }) });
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
}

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
