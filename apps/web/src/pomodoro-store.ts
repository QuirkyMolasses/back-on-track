import { pageHidden } from './page-visibility';
import { readCachedText, writeCachedText } from './private-local-cache';
import { privateLocalKey } from './private-session';
import { z } from 'zod';
import {
  freshPomodoro,
  pomodoroStateSchema,
  pomodoroSnapshotSchema,
  studyIntervalSchema,
  changePomodoro,
  phaseMs,
  samplePomodoro,
  mergeStudyIntervals,
  unionStudyIntervals,
  studyEffortSampleSchema,
  completedWorkMeasurement,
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
  private suspended = true;
  constructor(readonly account?: string) {
    this.key = timerStorageKey(account);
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
    this.suspended = true;
    void this.tick();
    void this.sync();
  };
  private freeze = () => {
    this.suspended = true;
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
    document.addEventListener('freeze', this.freeze);
    document.addEventListener('resume', this.resume);
    this.timer = setInterval(() => void this.tick(), 1000);
    void this.tick();
  }
  stop() {
    this.alive = false;
    clearInterval(this.timer);
    window.removeEventListener('storage', this.refresh);
    window.removeEventListener('online', this.reconnect);
    window.removeEventListener('offline', this.reconnect);
    window.removeEventListener('pageshow', this.resume);
    window.removeEventListener('focus', this.resume);
    document.removeEventListener('freeze', this.freeze);
    document.removeEventListener('resume', this.resume);
    // Pause only our browser's active timer; followers must not stop its owner.
    void this.locked(async () => {
      const r = await this.read();
      if (r.leader !== this.tabId || !r.localActive) return;
      const next = changePomodoro(r.state, 'pause', Date.now());
      addInterval(r, next.interval);
      r.state = next.state;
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
          const next = samplePomodoro(
            r.state,
            now,
            this.suspended || (r.lastTick !== 0 && now - r.lastTick > 5000),
          );
          addInterval(r, next.interval);
          if (next.completed) {
            this.lastSync = 0;
            r.state = next.state;
            changed(r);
            if (r.lastAlert !== next.completed) {
              r.lastAlert = next.completed;
              alert = true;
            }
          }
        }
        r.lastTick = now;
        this.suspended = false;
        await this.save(r);
      });
      if (alert) {
        await this.alarm(this.record.lastAlert!);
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
    if (command === 'start' || takeover) this.enableSound();
    try {
      let alert: string | null = null;
      await this.locked(async () => {
        const r = await this.read();
        this.record = r;
        if (this.foreign && !takeover) return;
        const now = Date.now();
        const next = changePomodoro(r.state, command, now);
        addInterval(r, next.interval);
        if (!r.localActive) r.effortCursor = now;
        r.state = next.state;
        if (next.completed && r.lastAlert !== next.completed) {
          r.lastAlert = next.completed;
          alert = next.completed;
        }
        r.localActive = true;
        changed(r);
        r.takeover = takeover && !this.offline;
        r.leader = this.tabId;
        r.leaderUntil = Date.now() + 4000;
        r.lastTick = Date.now();
        this.suspended = false;
        await this.save(r);
      });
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
  private async notify() {
    if (
      document.visibilityState === 'visible' ||
      !('Notification' in window) ||
      Notification.permission !== 'granted'
    )
      return;
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration
      ?.showNotification('Pomodoro', {
        body: `${
          this.record.state.phase === 'break'
            ? 'Pause'
            : document.documentElement.lang === 'de'
              ? 'Lernzeit'
              : 'Study'
        } · ${Math.round(
          phaseMs(this.record.state, this.record.state.phase) / 60_000,
        )} min`,
        tag: `pomodoro:${this.record.lastAlert}`,
        data: { url: '/#pomodoro' },
        icon: '/icons/icon-192.png',
      })
      .catch(() => {});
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
            const paused = changePomodoro(r.state, 'pause', Date.now());
            addInterval(r, paused.interval);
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
      if (!this.error.startsWith('audio-')) this.error = '';
      this.emit();
    } catch (error) {
      if (!this.alive) return;
      if (error instanceof ApiResponseError && error.status === 409) {
        await this.locked(async () => {
          const r = await this.read();
          const paused = changePomodoro(r.state, 'pause', Date.now());
          addInterval(r, paused.interval);
          r.state = paused.state;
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
