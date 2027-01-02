import {
  workspaceSchema,
  emptyWorkspace,
  emptyMaterialSources,
  createCourse,
  todayInBerlin,
  courseSchema,
  applyHabitAction,
  habitsSnapshotSchema,
  type HabitsSnapshot,
  type Course,
  type WorkspaceSnapshot,
} from '../../../packages/domain/src/index';
import {
  privateDatabaseSchema,
  type PrivateDatabase,
} from '../../../packages/domain/src/private-vault';
import type { Admin } from '../../worker/src/env';
type Row = Record<string, unknown>;
type Result = {
  data: unknown;
  error: { message: string } | null;
  count?: number;
};
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);
const str = (v: unknown, fallback = '') =>
  typeof v === 'string' ? v : fallback;
const num = (v: unknown, fallback = 0) =>
  typeof v === 'number' ? v : fallback;
const now = () => new Date().toISOString();
const stamp = (value: unknown) =>
  value === null || value === undefined
    ? null
    : new Date(String(value)).toISOString();
// Orders like the database: numbers numerically, everything else as text.
const compareValues = (a: unknown, b: unknown) =>
  typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a ?? '').localeCompare(String(b ?? ''));
const epoch = (v: unknown) =>
  typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : null;

// Rows that are only added or replaced as a whole, never changed inside.
const wholeRows = new Set([
  'pace_history',
  'workspace_requests',
  '_private_commands',
  '_inbox_receipts',
  '_rejected_imports',
]);

/** The same stored content? A missing value and `undefined` are the same. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => same(value, b[index]))
    );
  const left = a as Row,
    right = b as Row;
  return (
    Object.keys(left).every((key) => same(left[key], right[key])) &&
    Object.keys(right).every(
      (key) => right[key] === undefined || left[key] !== undefined,
    )
  );
}
const NONE: Row[] = [];
/** Tables nobody touched are the very same objects, so this is quick. */
export const sameDatabase = (a: PrivateDatabase, b: PrivateDatabase) =>
  [...new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])].every(
    (table) => same(a.tables[table] ?? NONE, b.tables[table] ?? NONE),
  );

// A table is only written while a command works on its own copy; afterwards
// it never changes, so its text can be kept.
const tableTexts = new WeakMap<Row[], string>();
/** JSON.stringify(database), but only changed tables are written anew. */
export function databaseText({ version, tables }: PrivateDatabase) {
  const parts = Object.entries(tables).map(([name, rows]) => {
    let text = tableTexts.get(rows);
    if (text === undefined) tableTexts.set(rows, (text = JSON.stringify(rows)));
    return `${JSON.stringify(name)}:${text}`;
  });
  return `{"version":${version},"tables":{${parts.join(',')}}}`;
}

/** The account's decrypted working database. Its only persistence is the encrypted vault. */
export class PrivateContentDatabase {
  readonly state: PrivateDatabase;
  /** Tables that still belong to the database this one was made from. */
  private borrowed = new Set<string>();
  constructor(
    readonly owner: string,
    value: unknown,
  ) {
    this.state = privateDatabaseSchema.parse(value);
  }
  /**
   * A working copy of already checked content. Accounts can hold many
   * megabytes, so a table is only copied once it is used; `base` itself
   * never changes.
   */
  static from(owner: string, base: PrivateDatabase) {
    const copy = new PrivateContentDatabase(owner, { version: 1, tables: {} });
    Object.assign(copy.state.tables, base.tables);
    copy.borrowed = new Set(Object.keys(base.tables));
    return copy;
  }
  /** Only for looking: the rows may belong to another database. */
  peekRows(table: string): readonly Readonly<Row>[] {
    return this.state.tables[table] ?? NONE;
  }
  /** Puts a whole table in place of the present one. */
  replace(table: string, rows: Row[]) {
    this.borrowed.delete(table);
    this.state.tables[table] = rows;
  }
  /** Takes over what a copy of this database has become. */
  adopt(copy: PrivateContentDatabase) {
    for (const [table, rows] of Object.entries(copy.state.tables))
      if (rows !== this.state.tables[table]) this.replace(table, rows);
  }
  rows(table: string) {
    const rows = (this.state.tables[table] ??= []);
    if (!this.borrowed.delete(table)) return rows;
    return (this.state.tables[table] = wholeRows.has(table)
      ? rows.map((row) => ({ ...row }))
      : structuredClone(rows));
  }
  one(table: string, extra: Row = {}) {
    let row = this.rows(table)[0];
    if (!row) {
      row = { user_id: this.owner, revision: 0, ...extra };
      this.rows(table).push(row);
    }
    return row;
  }
  put(table: string, row: Row, keys = ['id']) {
    const full: Row = { user_id: this.owner, ...row };
    const old = this.rows(table).find((v) =>
      keys.every((k) => v[k] === full[k]),
    );
    if (old) Object.assign(old, full);
    else this.rows(table).push(full);
    return old ?? full;
  }
  remove(table: string, match: (r: Row) => boolean) {
    this.replace(
      table,
      this.rows(table).filter((r) => !match(r)),
    );
  }
  from(table: string) {
    return new PrivateQuery(this, table);
  }
  course(row: Row): Course {
    const id = str(row.id);
    return courseSchema.parse({
      id,
      name: row.name,
      description: row.description ?? '',
      ...(row.notes !== null && row.notes !== undefined
        ? { notes: row.notes }
        : {}),
      startDate: row.start_date,
      examDate: row.exam_date ?? null,
      bufferDays: row.buffer_days ?? 7,
      followUpDays: row.follow_up_days ?? 7,
      mode: row.mode ?? 'exam',
      sourceId: row.source_id ?? null,
      sourceUrl: row.source_url ?? null,
      lastSyncAt: stamp(row.last_sync_at),
      ...(row.ects !== null && row.ects !== undefined
        ? { ects: row.ects }
        : {}),
      ...(row.material_plan && Object.keys(row.material_plan as object).length
        ? { materialPlan: row.material_plan }
        : {}),
      categories: this.rows('categories')
        .filter((r) => r.course_id === id && !r.archived_at)
        .sort(
          (a, b) =>
            num(a.sort_order) - num(b.sort_order) ||
            str(a.id).localeCompare(str(b.id)),
        )
        .map((r) => ({
          id: r.id,
          name: r.name,
          weight: r.weight,
          order: r.sort_order,
        })),
      items: this.rows('learning_items')
        .filter((r) => r.course_id === id && !r.archived_at)
        .sort((a, b) => str(a.id).localeCompare(str(b.id)))
        .map((r) => ({
          id: r.id,
          title: r.title,
          categoryId: r.category_id ?? null,
          completion: r.completion,
          weightOverride: r.weight_override ?? null,
          relevant: r.relevant,
          uploadedOn: r.uploaded_on ?? null,
          source: r.source ?? null,
          overrides: r.overrides ?? [],
          ...(r.upload_uncertain ? { uploadUncertain: true } : {}),
        })),
    });
  }
  snapshot(): WorkspaceSnapshot {
    const account = this.one('workspaces', {
      preferences: emptyWorkspace().preferences,
    });
    return {
      revision: num(account.revision),
      workspace: workspaceSchema.parse({
        version: 1,
        preferences: account.preferences,
        ...(list(account.projects).length
          ? { projects: account.projects }
          : {}),
        ...(list(account.processes).length
          ? { processes: account.processes }
          : {}),
        courses: this.rows('courses')
          .filter((r) => !r.archived_at)
          .sort(
            (a, b) =>
              str(a.name).localeCompare(str(b.name)) ||
              str(a.id).localeCompare(str(b.id)),
          )
          .map((r) => this.course(r)),
        history: this.rows('sync_events')
          .filter((r) => !r.archived_at)
          .sort(
            (a, b) =>
              str(b.synced_at).localeCompare(str(a.synced_at)) ||
              str(b.id).localeCompare(str(a.id)),
          )
          .slice(0, 100)
          .map((r) => ({
            id: r.id,
            at: stamp(r.synced_at),
            courseId: r.original_course_id ?? r.course_id,
            added: r.added,
            updated: r.updated,
            warnings: r.warnings ?? [],
          })),
      }),
      documents: [...this.rows('ilias_documents')]
        .sort(
          (a, b) =>
            str(a.course_source_id).localeCompare(str(b.course_source_id)) ||
            str(a.source_id).localeCompare(str(b.source_id)),
        )
        .map((r) => r.data) as WorkspaceSnapshot['documents'],
      archive: this.rows('courses')
        .filter((r) => r.archived_at)
        .sort(
          (a, b) =>
            str(b.archived_at).localeCompare(str(a.archived_at)) ||
            str(a.id).localeCompare(str(b.id)),
        )
        .map((r) => ({
          course: this.course(r),
          archivedAt: str(r.archived_at),
        })),
      conflicts: [...this.rows('workspace_conflicts')]
        .sort(
          (a, b) =>
            str(a.created_at).localeCompare(str(b.created_at)) ||
            str(a.id).localeCompare(str(b.id)),
        )
        .map((r) => r.data) as WorkspaceSnapshot['conflicts'],
    };
  }
  saveWorkspace(value: unknown, expected: unknown) {
    const workspace = workspaceSchema.parse(value),
      account = this.one('workspaces', {
        preferences: emptyWorkspace().preferences,
      });
    if (num(account.revision) !== expected)
      throw new Error('revision_conflict');
    for (const row of this.rows('courses'))
      if (!workspace.courses.some((c) => c.id === row.id))
        row.archived_at ??= now();
    for (const c of workspace.courses) {
      const prior = this.rows('courses').find((row) => row.id === c.id);
      this.put('courses', {
        id: c.id,
        name: c.name,
        description: c.description,
        notes: c.notes !== undefined ? c.notes : (prior?.notes ?? null),
        start_date: c.startDate,
        exam_date: c.examDate,
        buffer_days: c.bufferDays,
        follow_up_days: c.followUpDays,
        mode: c.mode,
        source_id: c.sourceId,
        source_url: c.sourceUrl,
        last_sync_at: c.lastSyncAt,
        ects: c.ects !== undefined ? c.ects : (prior?.ects ?? null),
        material_plan:
          c.materialPlan !== undefined
            ? c.materialPlan
            : (prior?.material_plan ?? {}),
        archived_at: null,
      });
      for (const row of this.rows('categories'))
        if (
          row.course_id === c.id &&
          !c.categories.some((v) => v.id === row.id)
        )
          row.archived_at ??= now();
      for (const row of this.rows('learning_items'))
        if (row.course_id === c.id && !c.items.some((v) => v.id === row.id))
          row.archived_at ??= now();
      for (const v of c.categories)
        this.put('categories', {
          id: v.id,
          course_id: c.id,
          name: v.name,
          weight: v.weight,
          sort_order: v.order,
          archived_at: null,
        });
      for (const v of c.items)
        this.put('learning_items', {
          id: v.id,
          course_id: c.id,
          title: v.title,
          category_id: v.categoryId,
          completion: v.completion,
          weight_override: v.weightOverride,
          relevant: v.relevant,
          uploaded_on: v.uploadedOn,
          source: v.source,
          overrides: v.overrides,
          upload_uncertain: v.uploadUncertain ?? false,
          archived_at: null,
        });
    }
    account.preferences = {
      ...workspace.preferences,
      ...((account.preferences as Row).fitnessProjectInitialized === true
        ? { fitnessProjectInitialized: true }
        : {}),
    };
    if (workspace.projects !== undefined) account.projects = workspace.projects;
    if (workspace.processes !== undefined)
      account.processes = workspace.processes;
    account.revision = num(account.revision) + 1;
    account.updated_at = now();
    for (const row of this.rows('sync_events'))
      if (!workspace.history.some((event) => event.id === row.id))
        row.archived_at ??= now();
    for (const event of workspace.history)
      this.put('sync_events', {
        id: event.id,
        synced_at: event.at,
        course_id: event.courseId,
        original_course_id: event.courseId,
        added: event.added,
        updated: event.updated,
        warnings: event.warnings,
        archived_at: null,
      });
    this.captureHistory();
    return account.revision;
  }
  captureHistory() {
    const snapshot = this.snapshot();
    this.put(
      'pace_history',
      {
        day: todayInBerlin(),
        captured_at: now(),
        revision: snapshot.revision,
        courses: snapshot.workspace.courses,
        documents: snapshot.documents,
      },
      ['day'],
    );
  }
  habits(): HabitsSnapshot {
    const account = this.one('habit_accounts', { exam_program: null });
    return habitsSnapshotSchema.parse({
      revision: account.revision,
      program: account.exam_program ?? null,
      vacationDays: this.rows('habit_vacations')
        .map((r) => r.day)
        .sort(),
      freeDays: this.rows('exam_free_days')
        .map((r) => r.day)
        .sort(),
      habits: [...this.rows('habits')]
        .sort(
          (a, b) =>
            str(a.created_at).localeCompare(str(b.created_at)) ||
            str(a.id).localeCompare(str(b.id)),
        )
        .map((r) => ({
          id: r.id,
          name: r.name,
          color: r.color,
          startDate: r.start_date,
          hideWhenBehind: r.hide_when_behind ?? false,
          completedDays: this.rows('habit_completions')
            .filter((c) => c.habit_id === r.id)
            .map((c) => c.day)
            .sort(),
          autoFrozenDays: r.auto_frozen_days ?? [],
          freezeCheckedThrough: r.freeze_checked_through ?? null,
        })),
    });
  }
  saveHabits(snapshot: HabitsSnapshot) {
    const existing = this.rows('habits');
    this.one('habit_accounts').revision = snapshot.revision;
    this.one('habit_accounts').exam_program = snapshot.program ?? null;
    const habits = snapshot.habits.map((h) => ({
      ...existing.find((r) => r.id === h.id),
      user_id: this.owner,
      id: h.id,
      created_at: existing.find((r) => r.id === h.id)?.created_at ?? now(),
      name: h.name,
      color: h.color,
      start_date: h.startDate,
      hide_when_behind: !!h.hideWhenBehind,
      auto_frozen_days: h.autoFrozenDays ?? [],
      freeze_checked_through: h.freezeCheckedThrough ?? null,
    }));
    this.replace('habits', habits);
    this.replace(
      'habit_completions',
      snapshot.habits.flatMap((h) =>
        h.completedDays.map((day) => ({
          user_id: this.owner,
          habit_id: h.id,
          day,
        })),
      ),
    );
    this.replace(
      'habit_vacations',
      snapshot.vacationDays.map((day) => ({
        user_id: this.owner,
        day,
      })),
    );
    this.replace(
      'exam_free_days',
      (snapshot.freeDays ?? []).map((day) => ({ user_id: this.owner, day })),
    );
  }
  timer() {
    const a = this.one('pomodoro_accounts', {
      state: null,
      owner_device: null,
      lease_until: null,
      tracking_started_at: now(),
      productivity_started_at: now(),
    });
    a.productivity_started_at ??= now();
    const work = new Map<
      string,
      { date: string; weight: number; incomplete: boolean }
    >();
    for (const row of this.rows('completed_work_events')) {
      if (
        row.unit !== 'ects' &&
        epoch(row.recorded_at)! < epoch(a.productivity_started_at)!
      )
        continue;
      const date = todayInBerlin(new Date(str(row.recorded_at)));
      const day = work.get(date) ?? { date, weight: 0, incomplete: false };
      day.weight += row.unit === 'ects' ? num(row.weight) : 0;
      day.incomplete ||= !!row.incomplete || row.unit !== 'ects';
      work.set(date, day);
    }
    return {
      revision: num(a.revision),
      state: a.state ?? null,
      ownerDevice: a.owner_device ?? null,
      leaseUntil: epoch(a.lease_until),
      trackingStartedAt: epoch(a.tracking_started_at),
      productivityStartedAt: epoch(a.productivity_started_at),
      workUnit: 'ects',
      intervals: [...this.rows('study_intervals')]
        .sort(
          (a, b) =>
            num(a.started_ms) - num(b.started_ms) ||
            str(a.id).localeCompare(str(b.id)),
        )
        .map((r) => ({
          id: r.id,
          start: r.started_ms,
          end: r.ended_ms,
        })),
      work: [...work.values()].sort((a, b) => a.date.localeCompare(b.date)),
    };
  }
  async rpc(name: string, p: Row = {}): Promise<Result> {
    try {
      if (p.owner_id !== undefined && p.owner_id !== this.owner)
        throw new Error('foreign_owner');
      return { data: this.call(name, p), error: null };
    } catch (e) {
      return {
        data: null,
        error: {
          message:
            e instanceof Error ? e.message : 'Private content operation failed',
        },
      };
    }
  }
  call(name: string, p: Row): unknown {
    const receipt = (table = 'workspace_requests') =>
      this.rows(table).find((r) => r.id === p.request_id);
    if (name === 'workspace_snapshot' || name === 'read_sync_workspace')
      return this.snapshot();
    if (name === 'load_pace_history' || name === 'load_pace_history_replay') {
      const all = this.rows('pace_history')
        .filter((r) => !p.before_day || str(r.day) < str(p.before_day))
        .sort((a, b) => str(b.day).localeCompare(str(a.day)));
      const convert = (r: Row) => ({
        date: r.day,
        capturedAt: stamp(r.captured_at),
        courses: r.courses,
        documents: r.documents,
      });
      return {
        entries: all.slice(0, 31).map(convert),
        baseline: all[31] ? convert(all[31]) : null,
        nextBefore: all[31] ? all[30]!.day : null,
      };
    }
    if (name === 'commit_workspace_with_ects') {
      if (receipt()) return receipt()!.result;
      const revision = this.saveWorkspace(p.payload, p.expected_revision);
      this.remove(
        'workspace_conflicts',
        (r) => Array.isArray(p.resolved) && p.resolved.includes(r.id),
      );
      for (const c of list(p.conflicts))
        this.put('workspace_conflicts', { id: c.id, data: c });
      const answer = { revision, acknowledged: p.accepted };
      this.put('workspace_requests', { id: p.request_id, result: answer });
      this.timer();
      if (num(p.ects_delta) || p.work_incomplete)
        this.put(
          'completed_work_events',
          {
            request_id: p.request_id,
            weight: p.ects_delta,
            unit: 'ects',
            incomplete: p.work_incomplete,
            recorded_at: now(),
          },
          ['request_id'],
        );
      return answer;
    }
    if (name === 'fitness_snapshot') {
      const a = this.one('fitness_accounts', { state: null });
      return { revision: a.revision, state: a.state };
    }
    if (name === 'fitness_receipt') {
      const r = receipt('fitness_requests');
      if (!r) return null;
      if (r.request_hash !== p.request_hash)
        throw new Error('fitness_request_reused');
      return {
        ...(this.call('fitness_snapshot', {}) as Row),
        outcome: r.outcome,
      };
    }
    if (name === 'commit_fitness') {
      const a = this.one('fitness_accounts', { state: null }),
        r = receipt('fitness_requests');
      if (r) {
        if (r.request_hash !== p.request_hash)
          throw new Error('fitness_request_reused');
        return { revision: a.revision, state: a.state, outcome: r.outcome };
      }
      if (a.revision !== p.expected_revision)
        throw new Error('fitness_revision_conflict');
      a.state = p.next_state;
      a.revision = num(a.revision) + 1;
      if (p.request_id)
        this.put('fitness_requests', {
          id: p.request_id,
          request_hash: p.request_hash,
          outcome: p.request_outcome,
        });
      return {
        revision: a.revision,
        state: a.state,
        outcome: p.request_outcome ?? null,
      };
    }
    if (name === 'habits_snapshot_v2') return this.habits();
    if (name === 'apply_habit_action_v2') {
      if (receipt('habit_requests')) return this.habits();
      const snapshot = this.habits(),
        next = applyHabitAction(
          snapshot,
          p.action as Parameters<typeof applyHabitAction>[1],
          todayInBerlin(),
        );
      next.revision = snapshot.revision + 1;
      this.saveHabits(next);
      this.put('habit_requests', { id: p.request_id });
      return this.habits();
    }
    if (name === 'record_habit_freezes') {
      const s = this.habits();
      if (s.revision !== p.expected_revision)
        throw new Error('habit_revision_conflict');
      let changed = false;
      for (const f of list(p.freezes)) {
        const h = s.habits.find((h) => h.id === f.habitId);
        if (
          h?.hideWhenBehind &&
          h.freezeCheckedThrough &&
          h.freezeCheckedThrough < str(p.checked_day)
        ) {
          h.autoFrozenDays = [
            ...new Set([
              ...(h.autoFrozenDays ?? []),
              ...(f.days as string[]).filter(
                (d) =>
                  d > h.freezeCheckedThrough! &&
                  d >= h.startDate &&
                  d <= str(p.checked_day),
              ),
            ]),
          ].sort();
          h.freezeCheckedThrough = str(p.checked_day);
          changed = true;
        }
      }
      if (changed) {
        s.revision++;
        this.saveHabits(s);
      }
      return this.habits();
    }
    if (name === 'pomodoro_snapshot_with_effort')
      return {
        ...this.timer(),
        effort: [...this.rows('study_effort_samples')]
          .sort(
            (a, b) =>
              num(a.recorded_ms) - num(b.recorded_ms) ||
              str(a.id).localeCompare(str(b.id)),
          )
          .map((row) => ({
            id: row.id,
            courseId: row.course_id,
            kind: row.kind,
            at: row.recorded_ms,
            milliseconds: row.duration_ms,
            units: row.units,
            assignedWork: row.assigned_work,
          })),
      };
    if (name === 'save_study_effort') {
      const existing = new Set(
        this.rows('study_effort_samples').map((row) => row.id),
      );
      for (const sample of list(p.samples)) {
        if (existing.has(sample.id)) continue;
        this.put('study_effort_samples', {
          id: sample.id,
          course_id: sample.courseId,
          kind: sample.kind,
          recorded_ms: sample.at,
          duration_ms: sample.milliseconds,
          units: sample.units,
          assigned_work: sample.assignedWork,
        });
        existing.add(sample.id);
      }
      return null;
    }
    if (name === 'save_pomodoro') {
      const a = this.one('pomodoro_accounts', {
        state: null,
        owner_device: null,
        tracking_started_at: now(),
        productivity_started_at: now(),
      });
      if (a.last_request_id === p.request_id) return this.timer();
      if (a.revision !== p.expected_revision)
        throw new Error('pomodoro_revision_conflict');
      if (
        a.owner_device !== p.device_id &&
        (a.state as Row | null)?.status === 'running' &&
        !p.takeover
      )
        throw new Error('pomodoro_owned_elsewhere');
      const state = p.new_state as Row;
      Object.assign(a, {
        state,
        owner_device: p.device_id,
        last_request_id: p.request_id,
        revision: num(a.revision) + 1,
        lease_until: new Date(
          state.status === 'running'
            ? Math.min(Date.now() + 60000, num(state.deadline))
            : Date.now(),
        ).toISOString(),
      });
      return this.timer();
    }
    if (name === 'save_study_intervals') {
      for (const row of list(p.intervals)) {
        if (num(row.end) > Date.now() + 300000)
          throw new Error('future_interval');
        const old = this.rows('study_intervals').find((r) => r.id === row.id);
        if (old && old.started_ms !== row.start)
          throw new Error('interval_start_conflict');
        this.put('study_intervals', {
          id: row.id,
          started_ms: row.start,
          ended_ms: Math.max(num(old?.ended_ms), num(row.end)),
        });
      }
      return this.timer();
    }
    if (name === 'claim_pomodoro_alert') {
      if (
        this.one('pomodoro_accounts').owner_device !== p.device_id ||
        this.rows('pomodoro_alerts').some((r) => r.phase_id === p.phase_id)
      )
        return false;
      this.put('pomodoro_alerts', { phase_id: p.phase_id }, ['phase_id']);
      return true;
    }
    if (name === 'reconcile_favourites') {
      const a = this.one('workspaces', {
        preferences: emptyWorkspace().preferences,
      });
      for (const item of list(p.inventory)) {
        let course = this.rows('courses').find(
          (c) =>
            c.source_id === item.id ||
            c.id ===
              this.rows('ilias_courses').find((s) => s.source_id === item.id)
                ?.course_id,
        );
        if (!course) {
          const c = createCourse(str(item.title), todayInBerlin());
          this.saveWorkspace(
            {
              ...this.snapshot().workspace,
              courses: [
                ...this.snapshot().workspace.courses,
                { ...c, sourceId: str(item.id), sourceUrl: str(item.url) },
              ],
            },
            a.revision,
          );
          course = this.rows('courses').find((c) => c.source_id === item.id)!;
        }
        course.archived_at = null;
        const old = this.rows('ilias_courses').find(
          (c) => c.source_id === item.id,
        );
        this.put(
          'ilias_courses',
          {
            notify: true,
            folders: [],
            material_sources: emptyMaterialSources(),
            ...old,
            source_id: item.id,
            title: item.title,
            url: item.url,
            course_id: course.id,
            selected: true,
            available: true,
            last_seen_at: now(),
          },
          ['source_id'],
        );
      }
      if (p.complete && p.confirmed)
        for (const s of this.rows('ilias_courses'))
          if (!list(p.inventory).some((i) => i.id === s.source_id)) {
            s.available = false;
            s.selected = false;
            const c = this.rows('courses').find(
              (c) => c.id === s.course_id && c.source_id,
            );
            if (c) c.archived_at ??= now();
          }
      a.revision = num(a.revision) + 1;
      this.one('ilias_integrations').discovery_coverage = 'visible-only';
      this.captureHistory();
      return a.revision;
    }
    if (name === 'commit_material_sync_request') {
      if (p.request_id && receipt()) return receipt()!.result;
      const revision = this.saveWorkspace(p.payload, p.expected_revision);
      for (const d of list(p.documents))
        this.put(
          'ilias_documents',
          { course_source_id: d.courseSourceId, source_id: d.id, data: d },
          ['course_source_id', 'source_id'],
        );
      const events = list(p.events).filter(
        (e) =>
          !this.rows('ilias_file_entries').some(
            (r) =>
              r.course_source_id === e.courseSourceId &&
              r.source_id === e.documentSourceId,
          ),
      );
      this.addEvents(events);
      for (const b of list(p.baselines))
        this.put(
          'ilias_baselines',
          {
            course_source_id: b.courseSourceId,
            source_key: b.sourceKey,
            established_at:
              this.rows('ilias_baselines').find(
                (r) =>
                  r.course_source_id === b.courseSourceId &&
                  r.source_key === b.sourceKey,
              )?.established_at ?? b.at,
            last_checked_at: b.at,
          },
          ['course_source_id', 'source_key'],
        );
      for (const f of list(p.folder_inventory)) {
        const row = this.rows('ilias_courses').find(
          (r) => r.source_id === f.sourceId,
        );
        if (row) {
          const byId = new Map<string, Row>();
          for (const folder of [...list(f.folders), ...list(row.folders)])
            if (!byId.has(str(folder.id))) byId.set(str(folder.id), folder);
          row.folders = [...byId.values()]
            .sort((a, b) => str(a.id).localeCompare(str(b.id)))
            .slice(0, 500);
        }
      }
      for (const f of list(p.source_choices)) {
        const row = this.rows('ilias_courses').find(
          (r) => r.source_id === f.sourceId,
        );
        if (row) row.material_sources = f.materialSources;
      }
      const input = p.receipt as Row;
      const result = {
        ...input,
        revision,
        events: list(input.events).filter((e) =>
          this.rows('notification_events').some((r) => r.id === e.id),
        ),
      };
      if (p.request_id)
        this.put('workspace_requests', { id: p.request_id, result });
      this.captureHistory();
      return result;
    }
    if (name === 'read_file_inventory_details')
      return {
        courseSourceId: p.course_source,
        baselineAt:
          this.rows('ilias_file_inventories').find(
            (r) => r.course_source_id === p.course_source,
          )?.baseline_at ?? null,
        latest:
          this.rows('ilias_file_inventories').find(
            (r) => r.course_source_id === p.course_source,
          )?.last_scan ?? null,
        entries: this.rows('ilias_file_entries')
          .filter((r) => r.course_source_id === p.course_source && !r.missing)
          .map((r) => r.data),
      };
    if (name === 'commit_file_inventory_details') {
      if (receipt('ilias_file_check_requests'))
        return receipt('ilias_file_check_requests')!.result;
      if (
        !this.rows('ilias_courses').some(
          (r) => r.source_id === p.course_source && r.available,
        )
      )
        throw new Error('unknown_file_course');
      let head = this.rows('ilias_file_inventories').find(
        (r) => r.course_source_id === p.course_source,
      );
      if (!head) {
        head = {
          user_id: this.owner,
          course_source_id: p.course_source,
          revision: 0,
          baseline_at: null,
          last_checked_at: null,
          last_success_at: null,
          last_error: null,
          file_count: 0,
          last_scan: null,
        };
        this.rows('ilias_file_inventories').push(head);
      }
      if (head.revision !== p.expected_revision)
        throw new Error('inventory_revision_conflict');
      const fresh = list(p.inventory).filter(
        (e) =>
          e.type === 'file' &&
          !this.rows('ilias_file_entries').some(
            (r) =>
              r.course_source_id === p.course_source && r.source_id === e.id,
          ),
      );
      let delivered: Row[] = [];
      if (p.is_complete) {
        if (head.baseline_at) {
          const candidates = list(p.candidates).filter((e) =>
            fresh.some((f) => f.id === e.documentSourceId),
          );
          this.addEvents(candidates);
          delivered = candidates.filter(
            (e) =>
              e.desktop &&
              this.rows('notification_events').some((r) => r.id === e.id),
          );
        }
        for (const r of this.rows('ilias_file_entries'))
          if (r.course_source_id === p.course_source) r.missing = true;
        for (const r of list(p.inventory)) {
          const old = this.rows('ilias_file_entries').find(
            (e) =>
              e.course_source_id === p.course_source && e.source_id === r.id,
          );
          this.put(
            'ilias_file_entries',
            {
              course_source_id: p.course_source,
              source_id: r.id,
              data: r,
              first_seen_at: old?.first_seen_at ?? now(),
              last_seen_at: now(),
              missing: false,
            },
            ['course_source_id', 'source_id'],
          );
        }
        Object.assign(head, {
          revision: num(head.revision) + 1,
          baseline_at: head.baseline_at ?? now(),
          last_checked_at: now(),
          last_success_at: now(),
          last_error: p.warning ?? null,
          file_count: list(p.inventory).filter((r) => r.type === 'file').length,
        });
      } else
        Object.assign(head, {
          last_checked_at: now(),
          last_error: p.warning ?? 'Incomplete file check; baseline retained.',
        });
      head.last_scan = p.scan_details ?? null;
      const result = {
        requestId: p.request_id,
        revision: head.revision,
        baseline: !!head.baseline_at,
        files: head.file_count,
        added: p.is_complete && num(p.expected_revision) > 0 ? fresh.length : 0,
        complete: !!p.is_complete,
        events: delivered,
      };
      this.put('ilias_file_check_requests', { id: p.request_id, result });
      const w = this.one('workspaces');
      w.revision = num(w.revision) + 1;
      return result;
    }
    throw new Error('Unsupported private content operation: ' + name);
  }
  addEvents(events: Row[]) {
    for (const e of events)
      if (!this.rows('notification_events').some((r) => r.event_key === e.key))
        this.put('notification_events', {
          id: e.id,
          event_key: e.key,
          course_id: e.courseId ?? null,
          course_source_id: e.courseSourceId,
          document_source_id: e.documentSourceId,
          title: e.title,
          category: e.category,
          url: e.url,
          created_at: e.createdAt ?? now(),
          read_at: null,
          deliver_push: e.deliverPush,
          desktop: e.desktop,
          previews: e.previews,
        });
  }
  asAdmin(): Admin {
    return this as unknown as Admin;
  }
}

class PrivateQuery {
  private filters: ((r: Row) => boolean)[] = [];
  private mode: 'read' | 'insert' | 'upsert' | 'update' | 'delete' = 'read';
  private values: Row[] = [];
  private columns = '*';
  private max = Infinity;
  private singleResult = false;
  private required = false;
  private ordering: { key: string; asc: boolean }[] = [];
  private keys = ['id'];
  private ignoreDuplicates = false;
  private head = false;
  constructor(
    private db: PrivateContentDatabase,
    private table: string,
  ) {}
  select(columns = '*', options?: { head?: boolean }) {
    this.columns = columns;
    this.head = !!options?.head;
    return this;
  }
  eq(key: string, value: unknown) {
    this.filters.push((r) => r[key] === value);
    return this;
  }
  is(key: string, value: unknown) {
    this.filters.push((r) => (r[key] ?? null) === value);
    return this;
  }
  in(key: string, values: unknown[]) {
    this.filters.push((r) => values.includes(r[key]));
    return this;
  }
  order(key: string, options?: { ascending?: boolean }) {
    this.ordering.push({ key, asc: options?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  single() {
    this.singleResult = true;
    this.required = true;
    return this;
  }
  maybeSingle() {
    this.singleResult = true;
    return this;
  }
  insert(values: Row | Row[]) {
    this.mode = 'insert';
    this.values = Array.isArray(values) ? values : [values];
    return this;
  }
  upsert(
    values: Row | Row[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) {
    this.mode = 'upsert';
    this.values = Array.isArray(values) ? values : [values];
    this.keys = options?.onConflict?.split(',') ?? ['id'];
    this.ignoreDuplicates = !!options?.ignoreDuplicates;
    return this;
  }
  update(values: Row) {
    this.mode = 'update';
    this.values = [values];
    return this;
  }
  delete() {
    this.mode = 'delete';
    return this;
  }
  execute(): Result {
    try {
      let selected = this.db
        .rows(this.table)
        .filter((r) => this.filters.every((f) => f(r)));
      if (this.mode === 'update')
        for (const r of selected) Object.assign(r, this.values[0]);
      if (this.mode === 'delete')
        this.db.remove(this.table, (r) => this.filters.every((f) => f(r)));
      if (this.mode === 'insert' || this.mode === 'upsert')
        selected = this.values.map((value) => {
          const defaults =
            this.table === 'ilias_integrations'
              ? {
                  automatic: false,
                  interval_minutes: 1440,
                  last_checked_at: null,
                  last_success_at: null,
                  last_error: null,
                  discovery_coverage: 'visible-only',
                  workspace_sync_version: 2,
                }
              : {};
          const r: Row = { ...defaults, ...value };
          const old = this.db
            .rows(this.table)
            .find((x) => this.keys.every((k) => x[k] === r[k]));
          if (old && this.ignoreDuplicates) return old;
          return this.db.put(this.table, r, this.keys);
        });
      for (const o of [...this.ordering].reverse())
        selected.sort(
          (a, b) => compareValues(a[o.key], b[o.key]) * (o.asc ? 1 : -1),
        );
      const count = selected.length;
      selected = selected.slice(0, this.max);
      if (this.required && selected.length !== 1)
        throw new Error('Missing private record');
      const projected =
        this.columns === '*'
          ? selected
          : selected.map((r) =>
              Object.fromEntries(this.columns.split(',').map((k) => [k, r[k]])),
            );
      return {
        data: this.head
          ? null
          : this.singleResult
            ? (projected[0] ?? null)
            : structuredClone(projected),
        count,
        error: null,
      };
    } catch (e) {
      return {
        data: null,
        error: {
          message: e instanceof Error ? e.message : 'Private query failed',
        },
      };
    }
  }
  then<T>(resolve: (r: Result) => T, reject?: (e: unknown) => T) {
    return Promise.resolve()
      .then(() => this.execute())
      .then(resolve, reject);
  }
}
