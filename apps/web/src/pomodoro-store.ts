import { pageHidden } from './page-sync';
import {
  canFollowStudyTime,
  followStudyTime,
  holdMessages,
  keepAwake,
} from './native-app';
import { readCachedText, writeCachedText } from './private-local-cache';
import { privateLocalKey, privateSessionFor } from './private-session';
import { z } from 'zod';
import {
  freshPomodoro,
  pomodoroStateSchema,
  pomodoroSnapshotSchema,
  studyIntervalSchema,
  changePomodoro,
  samplePomodoro,
  mergeStudyIntervals,
  unionStudyIntervals,
  studyEffortSampleSchema,
  completedWorkMeasurement,
  overtimeTime,
  todayInBerlin,
  type TimerCommand,
  type PomodoroSnapshot,
  type Workspace,
  type StudyEffortSample,
} from '../../../packages/domain/src/index';
import { apiRequest, ApiResponseError } from './push';

const requestSchema = z.object({
  requestId: z.string().uuid(),
  expectedRevision: z.number(),
  deviceId: z.string().uuid(),
  takeover: z.boolean(),
  state: pomodoroStateSchema,
  mutation: z.string(),
});
const recordSchema = z.object({
  state: pomodoroStateSchema,
  server: pomodoroSnapshotSchema.nullable(),
  intervals: z.array(studyIntervalSchema),
  pending: z.array(studyIntervalSchema),
  effortCursor: z.number().optional(),
  unassignedIntervals: z.array(studyIntervalSchema).default([]),
  effort: z.array(studyEffortSampleSchema).default([]),
  trackingStartedAt: z.number(),
  productivityStartedAt: z.number().optional(),
  workUnit: z.literal('ects').optional(),
  work: pomodoroSnapshotSchema.shape.work,
  legacyWork: z
    .array(z.object({ date: z.string(), weight: z.number() }))
    .optional(),
  dirty: z.boolean(),
  localActive: z.boolean().default(false),
  takeover: z.boolean(),
  mutation: z.string(),
  request: requestSchema.nullable(),
  leader: z.string(),
  leaderUntil: z.number(),
  lastTick: z.number(),
  lastAlert: z.string().nullable(),
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
});
export type PomodoroRecord = z.infer<typeof recordSchema>;
export const timerStorageKey = (account?: string) =>
  `bot:pomodoro:v1:${account ?? 'local'}`;
export function newTimerRecord(): PomodoroRecord {
  return {
    state: freshPomodoro(),
    server: null,
    intervals: [],
    pending: [],
    effortCursor: Date.now(),
    unassignedIntervals: [],
    effort: [],
    trackingStartedAt: Date.now(),
    productivityStartedAt: Date.now(),
    workUnit: 'ects',
    work: [],
    dirty: false,
    localActive: false,
    takeover: false,
    mutation: crypto.randomUUID(),
    request: null,
    leader: '',
    leaderUntil: 0,
    lastTick: 0,
    lastAlert: null,
    volume: 0.2,
    muted: false,
  };
}
export function readTimerRecord(key: string) {
  return parseTimerRecord(localStorage.getItem(key));
}
function parseTimerRecord(raw: string | null) {
  if (!raw) return newTimerRecord();
  const record = recordSchema.parse(JSON.parse(raw));
  record.effortCursor ??= Date.now();
  if (!record.workUnit) {
    record.legacyWork = record.legacyWork ?? record.work;
    record.work = [];
    record.workUnit = 'ects';
    record.productivityStartedAt = Date.now();
    // Persist with the next normal mutation/checkpoint under its existing lock;
    // a read in a newly opened tab must not overwrite another tab's timer update.
  }
  return record;
}
function serverProductivity(record: PomodoroRecord, server: PomodoroSnapshot) {
  record.work = server.workUnit === 'ects' ? server.work : [];
  record.productivityStartedAt =
    server.workUnit === 'ects' ? server.productivityStartedAt : undefined;
  record.workUnit = 'ects';
}
function addInterval(
  record: PomodoroRecord,
  interval: ReturnType<typeof samplePomodoro>['interval'],
) {
  if (!interval) return;
  record.intervals = mergeStudyIntervals(record.intervals, [interval]);
  record.pending = mergeStudyIntervals(record.pending, [interval]);
  // A checkpoint can extend a phase that already contributed to a sample.
  const start = Math.max(interval.start, record.effortCursor ?? interval.end);
  if (record.localActive && interval.end > start)
    record.unassignedIntervals = mergeStudyIntervals(
      record.unassignedIntervals,
      [{ ...interval, start }],
    );
}
/** When this timer was last known to run, see samplePomodoro. */
function lastSeen(record: PomodoroRecord, now: number) {
  const { state } = record;
  if (record.localActive) return record.lastTick || now;
  // Another device's timer: its study time is known up to its last upload.
  if (state.phase !== 'study' || !state.intervalId) return now;
  return (
    record.intervals.find(({ id }) => id === state.intervalId)?.end ??
    state.startedAt!
  );
}
/** Brings the record to `now`; returns the phase that just ended. */
function advance(record: PomodoroRecord, now: number) {
  const next = samplePomodoro(record.state, now, lastSeen(record, now));
  addInterval(record, next.interval);
  record.state = next.state;
  return next.completed;
}
function pause(record: PomodoroRecord) {
  const now = Date.now();
  const seen = lastSeen(record, now);
  advance(record, now);
  const next = changePomodoro(record.state, 'pause', now, seen);
  addInterval(record, next.interval);
  record.state = next.state;
}
function changed(record: PomodoroRecord) {
  record.dirty = true;
  record.mutation = crypto.randomUUID();
}
export function recordLocalCompletedWork(before: Workspace, after: Workspace) {
  const key = timerStorageKey();
  const record = readTimerRecord(key);
  const { weight, incomplete } = completedWorkMeasurement(before, after);
  if (weight || incomplete) {
    const date = todayInBerlin();
    const row = record.work.find((row) => row.date === date);
    if (row) {
      row.weight += weight;
      row.incomplete = !!row.incomplete || incomplete;
    } else record.work.push({ date, weight, incomplete });
  }
  localStorage.setItem(key, JSON.stringify(record));
}

const studySourceSchema = z.object({ reader: z.string(), key: z.string() });

/**
 * How often running study time is confirmed to phones. Without it they take
 * the device for closed after five minutes, see StudyTime.java.
 */
const CONFIRM_MS = 2 * 60_000;

const NOTICE_TAG = 'pomodoro';

export class PomodoroController {
  readonly key: string;
  readonly tabId = crypto.randomUUID();
  readonly deviceId: string;
  record: PomodoroRecord;
  error = '';
  offline = !navigator.onLine;
  listeners = new Set<() => void>();
  private audio: AudioContext | null = null;
  private syncing: Promise<void> | null = null;
  private syncRequested = false;
  private writes = Promise.resolve<unknown>(undefined);
  private alive = false;
  private timer?: ReturnType<typeof setInterval>;
  private lastSync = 0;
  private clock?: Worker;
  /** The record is not only what this device remembers from last time. */
  private current: boolean;
  /** The end of study time as phones can read it on the server. */
  private shared?: number;
  private sharedAt = 0;
  private sharing = false;
  private shareAfter = 0;
  private followed = false;
  constructor(readonly account?: string) {
    this.key = timerStorageKey(account);
    this.current = !account;
    const storedDevice = localStorage.getItem('bot:pomodoro-device');
    this.deviceId = z.string().uuid().safeParse(storedDevice).success
      ? storedDevice!
      : crypto.randomUUID();
    localStorage.setItem('bot:pomodoro-device', this.deviceId);
    this.record =
      account && privateLocalKey(account) !== undefined
        ? newTimerRecord()
        : readTimerRecord(this.key);
  }
  get foreign() {
    const server = this.record.server;
    return (
      !!server &&
      server.ownerDevice !== null &&
      server.ownerDevice !== this.deviceId &&
      !this.record.localActive &&
      this.record.state.status === 'running' &&
      !this.record.takeover &&
      !this.offline
    );
  }
  get snapshot(): PomodoroSnapshot {
    return {
      revision: this.record.server?.revision ?? 0,
      state: this.record.state,
      ownerDevice: this.deviceId,
      leaseUntil: this.record.server?.leaseUntil ?? null,
      trackingStartedAt: this.record.trackingStartedAt,
      productivityStartedAt: this.record.productivityStartedAt,
      workUnit: this.record.workUnit,
      intervals: this.record.intervals,
      effort: this.effortSamples,
      work: this.record.work,
    };
  }
  get effortSamples() {
    const samples = new Map(
      this.record.server?.effort?.map((row) => [row.id, row]),
    );
    for (const row of this.record.effort) samples.set(row.id, row);
    return [...samples.values()];
  }
  get unassignedStudyMs() {
    return this.unassignedMs(this.record);
  }
  private unassignedMs(record: PomodoroRecord) {
    return unionStudyIntervals(record.unassignedIntervals).reduce(
      (sum, interval) => sum + interval.end - interval.start,
      0,
    );
  }
  async assignEffort(
    progress: Pick<
      StudyEffortSample,
      'courseId' | 'kind' | 'units' | 'assignedWork'
    >,
  ) {
    if (progress.units <= 1e-9) return;
    try {
      await this.locked(async () => {
        const r = await this.read();
        const at = Date.now();
        if (r.localActive) addInterval(r, samplePomodoro(r.state, at).interval);
        const milliseconds = this.unassignedMs(r);
        if (!milliseconds) return;
        r.effort.push(
          studyEffortSampleSchema.parse({
            ...progress,
            id: crypto.randomUUID(),
            at,
            milliseconds,
          }),
        );
        r.effortCursor = at;
        r.unassignedIntervals = [];
        await this.save(r);
      });
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.emit();
    }
  }
  private emit() {
    for (const listener of this.listeners) listener();
  }
  private async read() {
    return parseTimerRecord(await readCachedText(this.key, this.account));
  }
  private async save(record: PomodoroRecord) {
    await writeCachedText(this.key, JSON.stringify(record), this.account);
    this.record = record;
    this.emit();
  }
  private async locked<T>(action: () => Promise<T>): Promise<T> {
    if (navigator.locks) return navigator.locks.request(this.key, action);
    const result = this.writes.then(action, action);
    this.writes = result;
    return result;
  }
  private refresh = async (event: StorageEvent) => {
    if (event.key !== this.key) return;
    try {
      const record = await this.read();
      if (!this.alive) return;
      this.record = record;
    } catch (error) {
      if (!this.alive) return;
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.emit();
  };
  private resume = () => {
    void this.tick();
    void this.sync();
  };
  private reconnect = () => {
    this.offline = !navigator.onLine;
    this.lastSync = 0;
    void this.tick();
  };
  start() {
    this.alive = true;
    window.addEventListener('storage', this.refresh);
    window.addEventListener('online', this.reconnect);
    window.addEventListener('offline', this.reconnect);
    window.addEventListener('pageshow', this.resume);
    window.addEventListener('focus', this.resume);
    document.addEventListener('resume', this.resume);
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }
  stop() {
    this.alive = false;
    keepAwake('pomodoro', null);
    // A timer on another device goes on.
    if (this.current && this.record.localActive) holdMessages(0, false);
    clearInterval(this.timer);
    this.clock?.terminate();
    this.clock = undefined;
    window.removeEventListener('storage', this.refresh);
    window.removeEventListener('online', this.reconnect);
    window.removeEventListener('offline', this.reconnect);
    window.removeEventListener('pageshow', this.resume);
    window.removeEventListener('focus', this.resume);
    document.removeEventListener('resume', this.resume);
    // Pause only our browser's active timer; followers must not stop its owner.
    void this.locked(async () => {
      const r = await this.read();
      if (r.leader !== this.tabId || !r.localActive) return;
      pause(r);
      changed(r);
      r.leaderUntil = 0;
      await this.save(r);
    }).catch(() => {
      // Account locking can clear the key before cleanup. The last checkpoint is retained.
    });
    void this.audio?.close().catch(() => {});
    this.audio = null;
  }
  async tick() {
    if (!this.alive) return;
    try {
      let alert = false;
      let minute = 0;
      await this.locked(async () => {
        const now = Date.now(),
          r = await this.read();
        if (r.leader !== this.tabId && r.leaderUntil > now) {
          this.record = r;
          this.emit();
          return;
        }
        r.leader = this.tabId;
        r.leaderUntil = now + 4000;
        this.record = r;
        if (r.localActive) {
          const before = r.state;
          const completed = advance(r, now);
          if (r.state !== before) {
            this.lastSync = 0;
            changed(r);
          }
          if (completed && r.lastAlert !== completed) {
            r.lastAlert = completed;
            alert = true;
          }
          // A break that is over reminds once more every minute.
          if (r.state.phase === 'break' && r.state.status === 'running') {
            const over = Math.floor(overtimeTime(r.state, now) / 60_000);
            const key = `${r.state.phaseId}:${over}`;
            if (over > 0 && r.lastAlert !== key) {
              r.lastAlert = key;
              alert = false;
              minute = over;
            }
          }
        }
        r.lastTick = now;
        await this.save(r);
      });
      this.keepTime();
      if (alert) await this.alarm(this.record.lastAlert!);
      else if (minute && this.alive) {
        this.chime();
        void this.notify(minute);
      }
      // A hidden tab only uploads its own changes; checking for changes from
      // other devices waits until the tab is looked at again.
      if (
        this.record.leader === this.tabId &&
        Date.now() - this.lastSync >= 15000 &&
        (!pageHidden() || this.record.dirty)
      )
        void this.sync();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.emit();
    }
  }
  async act(command: TimerCommand, takeover = false) {
    if (command === 'start' || command === 'next' || takeover)
      this.enableSound();
    try {
      let alert: string | null = null;
      await this.locked(async () => {
        const r = await this.read();
        this.record = r;
        if (this.foreign && !takeover) return;
        const now = Date.now();
        const seen = lastSeen(r, now);
        const ended = r.state.phaseId;
        const completed = advance(r, now);
        const next = changePomodoro(r.state, command, now, seen);
        addInterval(r, next.interval);
        if (!r.localActive) r.effortCursor = now;
        r.state = next.state;
        const over = completed ?? next.completed;
        if (over && r.lastAlert !== over) {
          r.lastAlert = over;
          // Whoever just ended the phase needs no reminder of it.
          if (command !== 'next' && command !== 'stop') alert = over;
        }
        if (r.state.phaseId !== ended) void this.clearNotice();
        r.localActive = true;
        this.current = true;
        changed(r);
        r.takeover = takeover && !this.offline;
        r.leader = this.tabId;
        r.leaderUntil = Date.now() + 4000;
        r.lastTick = Date.now();
        await this.save(r);
      });
      // At once: the phone may be put away right after pausing.
      this.keepTime();
      void this.sync();
      if (alert) await this.alarm(alert);
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.emit();
    }
  }
  private async alarm(phaseId: string) {
    let allowed = true;
    if (this.account && !this.offline) {
      try {
        const response = (await apiRequest(
          '/api/pomodoro/alert',
          'POST',
          { deviceId: this.deviceId, phaseId },
          this.account,
        )) as { claimed: boolean };
        allowed = response.claimed;
      } catch {
        /* Offline alarms remain available. */
      }
    }
    if (allowed && this.alive) {
      this.chime();
      void this.notify();
    }
  }
  async preferences(volume: number, muted: boolean) {
    await this.locked(async () => {
      const r = await this.read();
      r.volume = volume;
      r.muted = muted;
      await this.save(r);
    });
  }
  enableSound() {
    try {
      this.audio ??= new AudioContext();
      void this.audio
        .resume()
        .then(() => {
          if (this.error.startsWith('audio-')) {
            this.error = '';
            this.emit();
          }
        })
        .catch(() => {
          this.error = 'audio-blocked';
          this.emit();
        });
    } catch {
      this.error = 'audio-unavailable';
      this.emit();
    }
  }
  chime(test = false) {
    if (test) this.enableSound();
    if (this.record.muted || this.record.volume === 0) return;
    if (!this.audio || this.audio.state !== 'running') {
      if (test && this.audio)
        void this.audio
          .resume()
          .then(() => this.chime())
          .catch(() => {});
      else {
        this.error = 'audio-blocked';
        this.emit();
      }
      return;
    }
    const at = this.audio.currentTime;
    for (const [i, frequency] of [523.25, 659.25].entries()) {
      const oscillator = this.audio.createOscillator(),
        gain = this.audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      const start = at + i * 0.45;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(
        this.record.volume * 0.25,
        start + 0.03,
      );
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.25);
      oscillator.connect(gain);
      gain.connect(this.audio.destination);
      oscillator.start(start);
      oscillator.stop(start + 1.3);
    }
  }
  /**
   * Browsers slow down the timers of a tab in the background, up to once a
   * minute. A worker's timer keeps the second, so phase ends are on time.
   */
  private keepTime() {
    const needed =
      this.alive &&
      this.record.localActive &&
      this.record.state.status === 'running';
    keepAwake('pomodoro', needed ? () => this.phoneNotice() : null);
    if (!this.alive || !this.current) return;
    const { state, localActive } = this.record;
    const until =
      state.status === 'running' &&
      state.phase === 'study' &&
      state.overtimeMs === undefined
        ? state.deadline!
        : 0;
    // Study time on another device counts too.
    holdMessages(until, localActive);
    if (localActive && this.record.leader === this.tabId)
      void this.shareStudyTime(until);
    // Whoever leads now may share another time; then this one starts anew.
    else this.shared = undefined;
    if (needed && !this.clock && typeof Worker !== 'undefined') {
      this.clock = new Worker(new URL('./clock-worker.ts', import.meta.url), {
        type: 'module',
      });
      this.clock.onmessage = () => {
        if (pageHidden()) void this.tick();
      };
    } else if (!needed && this.clock) {
      this.clock.terminate();
      this.clock = undefined;
    }
  }
  /** Tells the account's phones, encrypted, how long to hold back messages. */
  private async shareStudyTime(until: number) {
    if (
      !this.account ||
      !privateSessionFor(this.account) ||
      this.sharing ||
      (until === this.shared &&
        (!until || Date.now() - this.sharedAt < CONFIRM_MS)) ||
      Date.now() < this.shareAfter
    )
      return;
    this.sharing = true;
    try {
      await apiRequest('/api/study-time', 'PUT', { until }, this.account);
      this.shared = until;
      this.sharedAt = Date.now();
    } catch {
      this.shareAfter = Date.now() + 15_000;
    } finally {
      this.sharing = false;
    }
  }
  private async followOtherDevices(account: string) {
    if (this.followed || !canFollowStudyTime() || !privateSessionFor(account))
      return;
    this.followed = true;
    try {
      followStudyTime(
        studySourceSchema.parse(
          await apiRequest('/api/study-time', 'GET', undefined, account),
        ),
      );
    } catch {
      this.followed = false; // With the next synchronization.
    }
  }
  /** What the phone shows while the timer runs. */
  private phoneNotice() {
    const { state } = this.record;
    const german = document.documentElement.lang === 'de';
    const study = state.phase === 'study';
    const over = state.overtimeMs !== undefined;
    return {
      title: german
        ? study
          ? 'Lernzeit'
          : 'Pause'
        : study
          ? 'Study time'
          : 'Break',
      body: over
        ? german
          ? 'Überzeit läuft'
          : 'Overtime is running'
        : german
          ? 'Der Timer läuft'
          : 'The timer is running',
      path: '/#pomodoro',
      time: over ? state.startedAt! - state.overtimeMs! : state.deadline!,
    };
  }
  /** `minutes` of overtime; 0 announces that the phase is over. */
  private async notify(minutes = 0) {
    if (
      // The timer itself is in front of the user.
      (!pageHidden() && document.hasFocus() && location.hash === '#pomodoro') ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    )
      return;
    const { state } = this.record;
    const german = document.documentElement.lang === 'de';
    const study = state.phase === 'study';
    const title = german
      ? `${study ? 'Lernzeit' : 'Pause'} vorbei`
      : `${study ? 'Study time' : 'Break'} is over`;
    const options = {
      body: minutes
        ? german
          ? `Seit ${minutes} min. Beende die Phase, um weiterzulernen.`
          : `For ${minutes} min now. End the phase to go on studying.`
        : german
          ? 'Die Überzeit läuft. Beende die Phase, wenn du so weit bist.'
          : 'Overtime is running. End the phase when you are ready.',
      // One notification per phase; each reminder replaces the last one.
      tag: NOTICE_TAG,
      renotify: true,
      data: { url: '/#pomodoro' },
      icon: '/icons/icon-192.png',
    };
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      if (registration) await registration.showNotification(title, options);
      else new Notification(title, options);
    } catch {
      // Some browsers refuse; the sound and the app still show it.
    }
  }
  private async clearNotice() {
    const registration = await navigator.serviceWorker
      ?.getRegistration()
      .catch(() => undefined);
    const shown = await registration
      ?.getNotifications?.({ tag: NOTICE_TAG })
      .catch(() => []);
    for (const notice of shown ?? []) notice.close();
  }
  async sync() {
    const account = this.account;
    if (!account || !this.alive || this.record.leader !== this.tabId) return;
    if (this.syncing) {
      this.syncRequested = true;
      return this.syncing;
    }
    const run = async () => {
      do {
        this.syncRequested = false;
        await this.syncNow(account);
      } while (
        this.syncRequested &&
        this.alive &&
        this.record.leader === this.tabId
      );
    };
    this.syncing = run();
    try {
      await this.syncing;
    } finally {
      this.syncing = null;
    }
  }
  private async syncNow(account: string) {
    this.lastSync = Date.now();
    try {
      // Upload checkpoints before reconciling ownership, retaining any offline work.
      let r = await this.read();
      const batch = r.pending.slice(0, 100);
      const effort = r.effort.slice(0, 100);
      let server = pomodoroSnapshotSchema.parse(
        await apiRequest('/api/pomodoro', 'GET', undefined, account),
      );
      if (!this.alive) return;
      if (batch.length || effort.length) {
        server = pomodoroSnapshotSchema.parse(
          await apiRequest(
            '/api/pomodoro/intervals',
            'POST',
            { intervals: batch, ...(effort.length ? { effort } : {}) },
            account,
          ),
        );
        if (!this.alive) return;
        await this.locked(async () => {
          r = await this.read();
          r.pending = r.pending.filter(
            (v) =>
              !batch.some(
                (sent) =>
                  sent.id === v.id &&
                  sent.start === v.start &&
                  sent.end >= v.end,
              ),
          );
          await this.save(r);
        });
      }
      this.offline = false;
      await this.locked(async () => {
        r = await this.read();
        if (r.server && r.server.revision > server.revision) server = r.server;
        const expectedRevision = r.takeover
          ? server.revision
          : (r.server?.revision ?? server.revision);
        const foreign =
          server.ownerDevice &&
          server.ownerDevice !== this.deviceId &&
          server.state?.status === 'running';
        if (foreign && !r.takeover) {
          if (r.dirty) {
            pause(r);
          }
          r.state = server.state ?? freshPomodoro();
          r.localActive = false;
          r.dirty = false;
          r.request = null;
        } else if (!r.dirty && server.state) {
          r.state = server.state;
          r.localActive = server.ownerDevice === this.deviceId;
        }
        r.server = server;
        const receivedEffort = new Set(server.effort?.map((row) => row.id));
        r.effort = r.effort.filter((row) => !receivedEffort.has(row.id));
        r.trackingStartedAt = server.trackingStartedAt;
        serverProductivity(r, server);
        r.intervals = mergeStudyIntervals(server.intervals, r.intervals);
        const ownsRunning =
          server.ownerDevice === this.deviceId &&
          r.localActive &&
          r.state.status === 'running';
        if ((r.dirty || ownsRunning) && !r.request)
          r.request = {
            requestId: crypto.randomUUID(),
            expectedRevision,
            deviceId: this.deviceId,
            takeover: r.takeover,
            state: r.state,
            mutation: r.mutation,
          };
        await this.save(r);
      });
      const request = r.request;
      if (request) {
        server = pomodoroSnapshotSchema.parse(
          await apiRequest(
            '/api/pomodoro',
            'POST',
            {
              requestId: request.requestId,
              expectedRevision: request.expectedRevision,
              deviceId: request.deviceId,
              takeover: request.takeover,
              state: request.state,
            },
            account,
          ),
        );
        if (!this.alive) return;
        await this.locked(async () => {
          const current = await this.read();
          if (!current.server || server.revision >= current.server.revision) {
            current.server = server;
            serverProductivity(current, server);
          }
          current.intervals = mergeStudyIntervals(
            server.intervals,
            current.intervals,
          );
          if (current.mutation === request.mutation) {
            current.dirty = false;
            current.takeover = false;
          }
          if (current.request?.requestId === request.requestId)
            current.request = null;
          await this.save(current);
        });
      }
      this.current = true;
      void this.followOtherDevices(account);
      if (!this.error.startsWith('audio-')) this.error = '';
      this.emit();
    } catch (error) {
      if (!this.alive) return;
      if (error instanceof ApiResponseError && error.status === 409) {
        await this.locked(async () => {
          const r = await this.read();
          pause(r);
          r.localActive = false;
          r.dirty = false;
          r.takeover = false;
          r.request = null;
          await this.save(r);
        });
        this.lastSync = 0;
        setTimeout(() => {
          if (this.alive) void this.sync();
        }, 100);
      } else this.offline = true;
      this.error = error instanceof Error ? error.message : String(error);
      this.emit();
    } finally {
      if (this.alive && !this.offline && this.record.dirty)
        setTimeout(() => {
          if (this.alive) void this.sync();
        }, 100);
    }
  }
}
