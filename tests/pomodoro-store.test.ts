// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  PomodoroController,
  readTimerRecord,
  timerStorageKey,
  newTimerRecord,
  recordLocalCompletedWork,
} from '../apps/web/src/pomodoro-store';
import { apiRequest } from '../apps/web/src/push';
import * as session from '../apps/web/src/private-session';
import {
  changePomodoro,
  freshPomodoro,
  mergeStudyIntervals,
  studyTimeByDay,
  type PomodoroSnapshot,
  emptyWorkspace,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
vi.mock('../apps/web/src/push', async (original) => ({
  ...(await original<typeof import('../apps/web/src/push')>()),
  apiRequest: vi.fn(),
}));
const controllers: PomodoroController[] = [];
const base = Date.parse('2026-11-22T12:00:00Z');
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(base);
  vi.resetAllMocks();
  vi.stubGlobal(
    'AudioContext',
    class {
      state = 'running';
      resume = async () => {};
      close = async () => {};
    },
  );
});
afterEach(() => {
  controllers.splice(0).forEach((c) => c.stop());
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function controller(account?: string) {
  const c = new PomodoroController(account);
  controllers.push(c);
  c.start();
  return c;
}
const total = (c: PomodoroController) =>
  studyTimeByDay(c.record.intervals).reduce((sum, day) => sum + day.seconds, 0);
it('upgrades raw local productivity without losing timer state, recorded time or raw history', async () => {
  const original = {
    ...newTimerRecord(),
    trackingStartedAt: base - 86400000,
    work: [{ date: '2026-11-21', weight: 1000000 }],
    intervals: [{ id: crypto.randomUUID(), start: base - 600000, end: base }],
    volume: 0.7,
    muted: true,
  };
  const legacy = { ...original };
  delete legacy.workUnit;
  delete legacy.productivityStartedAt;
  localStorage.setItem(timerStorageKey(), JSON.stringify(legacy));
  const timer = controller();
  await timer.tick();
  const upgraded = readTimerRecord(timerStorageKey());
  expect(upgraded).toMatchObject({
    state: original.state,
    intervals: original.intervals,
    volume: 0.7,
    muted: true,
    trackingStartedAt: original.trackingStartedAt,
    productivityStartedAt: base,
    workUnit: 'ects',
    work: [],
    legacyWork: original.work,
  });
  vi.setSystemTime(base + 60000);
  expect(readTimerRecord(timerStorageKey()).productivityStartedAt).toBe(base);
  const course = fixtureCourse({
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 1000, completed: 0, weight: 1000 } },
  });
  const workspace = { ...emptyWorkspace(), courses: [course] };
  recordLocalCompletedWork(workspace, {
    ...workspace,
    courses: [
      {
        ...course,
        materialPlan: {
          lectures: { total: 1000, completed: 500, weight: 1000 },
        },
      },
    ],
  });
  expect(readTimerRecord(timerStorageKey()).work).toEqual([
    { date: '2026-11-22', weight: 3, incomplete: false },
  ]);
  expect(readTimerRecord(timerStorageKey()).legacyWork).toEqual(original.work);
});
it('keeps paused time out of totals and shares a single timer across tabs', async () => {
  const first = controller();
  await first.act('start');
  vi.setSystemTime(base + 600_000);
  await first.tick();
  const follower = controller();
  await follower.tick();
  expect(total(first)).toBe(600);
  expect(total(follower)).toBe(600);
  await follower.act('pause');
  vi.setSystemTime(base + 1200_000);
  await follower.tick();
  await first.tick();
  expect(total(follower)).toBe(600);
  expect(first.record.state.status).toBe('paused');
});
it('recovers only one phase after suspension and does not play its chime twice', async () => {
  const c = controller();
  const chime = vi.spyOn(c, 'chime').mockImplementation(() => {});
  await c.act('start');
  vi.setSystemTime(base + 8 * 3600_000);
  await c.tick();
  await c.tick();
  expect(total(c)).toBe(1500);
  expect(c.record.state.status).toBe('waiting');
  expect(chime).toHaveBeenCalledTimes(1);
  // The phase stays until the user ends it; sleep is not overtime.
  expect(readTimerRecord(timerStorageKey()).state.phase).toBe('study');
  await c.act('next');
  expect(c.record.state).toMatchObject({ phase: 'break', status: 'running' });
  expect(chime).toHaveBeenCalledTimes(1);
});
it('records study overtime and reminds every minute of break overtime', async () => {
  const c = controller();
  const chime = vi.spyOn(c, 'chime').mockImplementation(() => {});
  const wait = async (seconds: number) => {
    for (let i = 0; i < seconds; i += 10) {
      vi.setSystemTime(Date.now() + 10_000);
      await c.tick();
    }
  };
  await c.act('start');
  await wait(25 * 60);
  expect(chime).toHaveBeenCalledTimes(1);
  await wait(4 * 60);
  expect(total(c)).toBe(29 * 60);
  // Study overtime counts without reminding again.
  expect(chime).toHaveBeenCalledTimes(1);
  await c.act('next');
  await wait(5 * 60);
  expect(chime).toHaveBeenCalledTimes(2);
  await wait(3 * 60);
  expect(chime).toHaveBeenCalledTimes(5);
  expect(total(c)).toBe(29 * 60);
  await c.act('next');
  expect(c.record.state).toMatchObject({ phase: 'study', status: 'running' });
  await wait(60);
  expect(chime).toHaveBeenCalledTimes(5);
  expect(total(c)).toBe(30 * 60);
});

it('assigns each part of a running interval once and carries paused time forward on reload', async () => {
  const timer = controller();
  const progress = {
    courseId: crypto.randomUUID(),
    kind: 'worksheets' as const,
    units: 0.5,
    assignedWork: 1.5,
  };
  await timer.act('start');
  vi.setSystemTime(base + 240_000);
  await timer.tick();
  await timer.assignEffort({ ...progress, units: -1 });
  expect(timer.unassignedStudyMs).toBe(240_000);
  await timer.assignEffort(progress);
  expect(timer.unassignedStudyMs).toBe(0);
  expect(timer.effortSamples).toMatchObject([
    { ...progress, milliseconds: 240_000 },
  ]);
  expect(timer.record.state.status).toBe('running');

  vi.setSystemTime(base + 300_000);
  await timer.act('pause');
  timer.stop();
  vi.setSystemTime(base + 600_000);
  const reloaded = controller();
  await reloaded.tick();
  await reloaded.assignEffort({ ...progress, kind: 'lectures' });
  expect(
    reloaded.effortSamples.map((sample) => [sample.kind, sample.milliseconds]),
  ).toEqual([
    ['worksheets', 240_000],
    ['lectures', 60_000],
  ]);
  expect(total(reloaded)).toBe(300);
  expect(reloaded.unassignedStudyMs).toBe(0);
});
it('queues offline study and yields to another online device without losing its recorded time', async () => {
  vi.mocked(apiRequest).mockRejectedValue(new Error('offline'));
  const c = controller('account-a');
  await c.tick();
  await c.sync();
  await c.act('start');
  vi.setSystemTime(base + 300_000);
  await c.tick();
  expect(total(c)).toBe(300);
  expect(c.record.pending).not.toHaveLength(0);
  let server: PomodoroSnapshot = {
    state: changePomodoro(freshPomodoro(), 'start', base).state,
    revision: 5,
    ownerDevice: crypto.randomUUID(),
    leaseUntil: base + 500_000,
    trackingStartedAt: base,
    intervals: [],
    work: [],
  };
  vi.mocked(apiRequest).mockImplementation(async (path, method, body) => {
    if (path.endsWith('/intervals') && method === 'POST')
      server = {
        ...server,
        intervals: mergeStudyIntervals(
          server.intervals,
          (body as { intervals: PomodoroSnapshot['intervals'] }).intervals,
        ),
      };
    return structuredClone(server);
  });
  // Let any rejected in-flight retry finish before explicit reconnection.
  await Promise.resolve();
  await Promise.resolve();
  await c.sync();
  expect(c.record.localActive).toBe(false);
  expect(c.foreign).toBe(true);
  expect(total(c)).toBe(300);
  vi.setSystemTime(base + 360_000);
  await c.tick();
  expect(total(c)).toBe(300);
  const other = controller('account-b');
  expect(total(other)).toBe(0);
});

it('does not let a stale server response restart a timer that has already been paused', async () => {
  const paused = freshPomodoro();
  const snapshot: PomodoroSnapshot = {
    revision: 8,
    state: paused,
    ownerDevice: crypto.randomUUID(),
    leaseUntil: base,
    trackingStartedAt: base,
    intervals: [],
    work: [],
  };
  localStorage.setItem(
    timerStorageKey('account-a'),
    JSON.stringify({ ...newTimerRecord(), server: snapshot, state: paused }),
  );
  vi.mocked(apiRequest).mockResolvedValue({
    ...snapshot,
    revision: 3,
    state: changePomodoro(paused, 'start', base).state,
  });
  const c = controller('account-a');
  await c.tick();
  await c.sync();
  await Promise.resolve();
  await Promise.resolve();
  expect(c.record.server!.revision).toBe(8);
  expect(c.record.state.status).toBe('paused');
  vi.setSystemTime(base + 60_000);
  await c.tick();
  expect(total(c)).toBe(0);
});

it('tells the phone until when messages wait: only while study time runs', async () => {
  const studying = vi.fn();
  vi.stubGlobal('BackOnTrackAndroid', {
    studying,
    keepAlive: vi.fn(),
    rest: vi.fn(),
  });
  const timer = controller();
  const told = async () => {
    await timer.tick();
    return studying.mock.lastCall?.[0] as number;
  };
  await timer.act('start');
  const end = timer.record.state.deadline!;
  expect(await told()).toBe(end);
  await told();
  expect(studying.mock.calls.filter(([until]) => until === end)).toHaveLength(
    1,
  );
  await timer.act('pause');
  expect(await told()).toBe(0);
  await timer.act('start');
  expect(await told()).toBe(timer.record.state.deadline);
  expect(studying).toHaveBeenLastCalledWith(expect.any(Number), true);
  // Overtime and the break let messages through.
  for (let now = base; now <= end + 1000; now += 60_000) {
    vi.setSystemTime(now);
    await timer.tick();
  }
  vi.setSystemTime(end + 1000);
  expect(await told()).toBe(0);
  await timer.act('next');
  expect(timer.record.state.phase).toBe('break');
  expect(await told()).toBe(0);
});

it('confirms running study time to phones every two minutes, and its end at once', async () => {
  const account = crypto.randomUUID();
  const sent: number[] = [];
  vi.mocked(apiRequest).mockImplementation(async (path, _method, body) => {
    if (path !== '/api/study-time') throw new Error('offline');
    sent.push((body as { until: number }).until);
    return { ok: true };
  });
  vi.spyOn(session, 'privateSessionFor').mockReturnValue({} as never);
  const timer = controller(account);
  await timer.act('start');
  const end = timer.record.state.deadline!;
  timer['current'] = true;
  for (let second = 1; second <= 250; second++) {
    vi.setSystemTime(base + second * 1000);
    await timer.tick();
  }
  expect(sent).toEqual([end, end, end]);
  // Without waiting for the next second.
  await timer.act('pause');
  expect(sent.at(-1)).toBe(0);
  const count = sent.length;
  vi.setSystemTime(base + 600_000);
  await timer.tick();
  await timer.tick();
  expect(sent).toHaveLength(count);
});

it('shares the end of study time, encrypted accounts only, and once per change', async () => {
  const account = crypto.randomUUID();
  const sent: unknown[] = [];
  let fail = true;
  vi.mocked(apiRequest).mockImplementation(async (path, method, body) => {
    if (path !== '/api/study-time') throw new Error('offline');
    if (fail) {
      fail = false;
      throw new Error('offline');
    }
    sent.push([method, body]);
    return { ok: true };
  });
  const timer = controller(account);
  await timer.act('start');
  await timer.tick();
  expect(sent).toEqual([]);

  const open = vi
    .spyOn(session, 'privateSessionFor')
    .mockReturnValue(async () => ({}));
  const until = timer.record.state.deadline;
  await timer.tick(); // Fails; tried again later, not every second.
  await timer.tick();
  expect(sent).toEqual([]);
  vi.setSystemTime(base + 16_000);
  await timer.tick();
  await timer.tick();
  expect(sent).toEqual([['PUT', { until }]]);
  await timer.act('pause');
  await timer.tick();
  await timer.tick();
  expect(sent).toEqual([
    ['PUT', { until }],
    ['PUT', { until: 0 }],
  ]);
  open.mockRestore();
});
