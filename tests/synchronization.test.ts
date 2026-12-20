import { describe, it, expect } from 'vitest';
import {
  emptyWorkspace,
  synchronizeDocuments,
  DEFAULT_SYNC_RULES,
  calculateProgress,
  notificationAllowed,
  DEFAULT_NOTIFICATION_PREFERENCES,
  mergeCourse,
  safeDiagnostic,
  pushMessage,
  retryAt,
  isExcludedSolutionItem,
  type SyncBatch,
  type StoredDocument,
} from '../packages/domain/src/index';
const now = '2026-01-24T12:00:00.000Z';
const source = 'kit:crs:100';
function batch(titles = ['Übung 7.pdf']): SyncBatch {
  return {
    version: 2,
    sourceKey: 'browser',
    checkedAt: now,
    courses: [
      {
        id: source,
        title: 'Analysis',
        url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
        complete: true,
        warnings: [],
        documents: titles.map((title, i) => ({
          id: `kit:file:${i + 1}`,
          title,
          url: `https://ilias.studium.kit.edu/goto.php/file/${i + 1}`,
          objectType: 'file',
          objectId: null,
          documentId: null,
          folderPath: ['Übungen'],
          format: 'pdf',
          description: '',
          uploadedOn: '2026-01-24',
          modifiedOn: null,
          detectedAt: now,
        })),
      },
    ],
  };
}
function sync(
  b = batch(),
  existing: StoredDocument[] = [],
  baseline = false,
  workspace = emptyWorkspace(),
) {
  return synchronizeDocuments({
    workspace,
    batch: b,
    existing,
    states: [
      {
        sourceId: source,
        selected: true,
        courseId: workspace.courses[0]?.id ?? null,
        baseline,
      },
    ],
    rules: DEFAULT_SYNC_RULES,
  });
}
describe('document-aware synchronization', () => {
  it('also hides older generically named tasks after their file moves into a solution folder', () => {
    const first = sync(batch(['Kapitel 1.pdf', 'Kapitel 2.pdf']));
    first.workspace.courses[0]!.items[1]!.completion = 0.9;
    const next = batch(['Kapitel 1.pdf', 'Kapitel 2.pdf']);
    next.courses[0]!.documents[1]!.folderPath = [
      'Übungen',
      'Musterlösungen',
      'Woche 1',
    ];
    const result = sync(next, first.documents, true, first.workspace);
    expect(result.documents[1]).toMatchObject({
      relevant: false,
      taskId: null,
    });
    expect(result.workspace.courses[0]!.items[1]).toMatchObject({
      completion: 0.9,
      relevant: false,
    });
    expect(isExcludedSolutionItem(result.workspace.courses[0]!.items[1]!)).toBe(
      true,
    );
  });
  it('excludes imported solution tasks from totals and deadlines even before a resync', () => {
    const result = sync();
    const course = result.workspace.courses[0]!;
    course.mode = 'track';
    course.items[0]!.completion = 0.5;
    course.items.push({
      ...course.items[0]!,
      id: crypto.randomUUID(),
      completion: 1,
      uploadedOn: '2026-12-30',
      source: {
        ...course.items[0]!.source!,
        id: 'kit:file:99',
        title: 'Musterlösung 7.pdf',
      },
    });
    expect(calculateProgress(course, '2026-01-25')).toMatchObject({
      count: 1,
      actual: 0.5,
      deadline: '2026-01-31',
    });
  });
  it('excludes old solution tasks while preserving each task record and worksheet progress', () => {
    const oldBatch = batch(['Material A.pdf', 'Material B.pdf']);
    oldBatch.courses[0]!.documents.forEach((doc) => {
      doc.folderPath = [];
    });
    const initial = sync(oldBatch);
    const course = initial.workspace.courses[0]!;
    expect(course.items).toHaveLength(2);
    course.items[0]!.completion = 0.4;
    course.items[0]!.weightOverride = 2;
    course.items[1]!.completion = 0.8;
    course.items[1]!.weightOverride = 3;
    const merged = sync(
      batch(['Übungsblatt 1.pdf', 'Lösung 1.pdf']),
      initial.documents,
      true,
      initial.workspace,
    );
    const active = merged.workspace.courses[0]!.items.filter(
      (item) => item.relevant,
    );
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      id: course.items[0]!.id,
      completion: 0.4,
      weightOverride: 2,
      title: 'Übungsblatt 1.pdf',
    });
    expect(merged.documents.map((doc) => doc.taskId)).toEqual([
      active[0]!.id,
      null,
    ]);
    expect(merged.workspace.courses[0]!.items[1]).toMatchObject({
      completion: 0.8,
      weightOverride: 3,
      relevant: false,
    });
    const again = sync(
      batch(['Übungsblatt 1.pdf', 'Lösung 1.pdf']),
      merged.documents,
      true,
      merged.workspace,
    );
    expect(
      again.workspace.courses[0]!.items.filter((item) => item.relevant),
    ).toHaveLength(1);
    expect(again.workspace.courses[0]!.items).toHaveLength(2);
  });
  it('keeps a standalone solution visible without adding an exercise to the workload', () => {
    const result = sync(batch(['Lösung 7.pdf']));
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]!.taskId).toBeNull();
    expect(
      result.workspace.courses[0]!.items.filter((item) => item.relevant),
    ).toHaveLength(0);
  });
  it('does not duplicate weighted groups when the same files arrive through legacy JSON', () => {
    const first = sync(batch(['Übung 7.pdf', 'Musterlösung 7.pdf']));
    const course = first.workspace.courses[0]!;
    course.items[0]!.completion = 0.5;
    const legacy = mergeCourse(
      course,
      {
        id: source,
        title: 'Analysis',
        url: course.sourceUrl!,
        items: batch([
          'Übung 7.pdf',
          'Musterlösung 7.pdf',
        ]).courses[0]!.documents.map((d) => ({
          id: d.id,
          title: d.title,
          url: d.url,
          category: null,
          uploadedOn: d.uploadedOn,
        })),
      },
      [],
      now,
    );
    expect(legacy.course.items).toHaveLength(1);
    expect(legacy.course.items[0]!.completion).toBe(0.5);
  });
  it('does not erase richer browser metadata when a feed contains less information', () => {
    const first = sync();
    first.documents[0]!.modifiedOn = '2026-01-23';
    first.documents[0]!.description = 'A verified description';
    const feed = batch();
    feed.sourceKey = 'feed:fixture';
    feed.courses[0]!.inventoryComplete = false;
    feed.courses[0]!.documents[0]!.folderPath = [];
    feed.courses[0]!.documents[0]!.description = '';
    feed.courses[0]!.documents[0]!.uploadedOn = null;
    const next = sync(feed, first.documents, true, first.workspace);
    expect(next.documents[0]).toMatchObject({
      folderPath: ['Übungen'],
      modifiedOn: '2026-01-23',
      description: 'A verified description',
      uploadedOn: '2026-01-24',
    });
  });
  it('establishes the initial baseline without notifying historical files', () => {
    const result = sync();
    expect(result.documents).toHaveLength(1);
    expect(result.events).toHaveLength(0);
    expect(result.workspace.courses[0]!.items).toHaveLength(1);
  });
  it('creates a task only for the worksheet and excludes its solution', () => {
    const result = sync(batch(['Übung 7.pdf', 'Musterlösung 7.pdf']));
    expect(result.documents).toHaveLength(2);
    expect(result.documents[1]).toMatchObject({
      taskId: null,
      relevant: false,
    });
    expect(result.workspace.courses[0]!.items).toHaveLength(1);
  });
  it('notifies only genuinely new relevant records after the baseline', () => {
    const initial = sync();
    const next = sync(
      batch(['Übung 7.pdf', 'Übung 8.pdf', 'Organisatorisches.pdf']),
      initial.documents,
      true,
      initial.workspace,
    );
    expect(next.events).toHaveLength(1);
    expect(next.events[0]!.title).toBe('Übung 8.pdf');
    expect(
      sync(
        batch(['Übung 7.pdf', 'Übung 8.pdf', 'Organisatorisches.pdf']),
        next.documents,
        true,
        next.workspace,
      ).events,
    ).toHaveLength(0);
  });
  it('preserves start/exam dates, buffers, mode, category weights and manual progress', () => {
    const first = sync();
    const course = first.workspace.courses[0]!;
    course.name = 'Eigener Name';
    course.startDate = '2026-01-01';
    course.examDate = '2026-02-07';
    course.bufferDays = 7;
    course.mode = 'track';
    course.categories[0]!.weight = 5;
    course.items[0]!.completion = 0.75;
    course.items[0]!.weightOverride = 9;
    course.items[0]!.title = 'Mein Titel';
    course.items[0]!.overrides = ['title'];
    const second = sync(batch(), first.documents, true, first.workspace);
    expect(second.workspace.courses[0]).toMatchObject({
      name: 'Eigener Name',
      startDate: '2026-01-01',
      examDate: '2026-02-07',
      bufferDays: 7,
      mode: 'track',
    });
    expect(second.workspace.courses[0]!.items[0]).toMatchObject({
      title: 'Mein Titel',
      completion: 0.75,
      weightOverride: 9,
    });
    expect(second.workspace.courses[0]!.categories[0]!.weight).toBe(5);
  });
  it('retains renamed/moved documents and never removes absent manual or imported work', () => {
    const first = sync();
    const changed = batch(['Übung 7 umbenannt.pdf']);
    changed.courses[0]!.documents[0]!.folderPath = ['Neuer Ordner'];
    const renamed = sync(changed, first.documents, true, first.workspace);
    expect(renamed.events).toHaveLength(0);
    expect(renamed.documents[0]!.folderPath).toEqual(['Neuer Ordner']);
    const missing = sync(batch([]), renamed.documents, true, renamed.workspace);
    expect(missing.documents[0]!.missing).toBe(true);
    expect(missing.workspace.courses[0]!.items).toHaveLength(1);
  });
  it('partial failures and feeds never mark unseen documents as missing', () => {
    const first = sync();
    const partial = batch([]);
    partial.courses[0]!.complete = false;
    expect(
      sync(partial, first.documents, true, first.workspace).documents[0]!
        .missing,
    ).toBe(false);
    partial.courses[0]!.complete = true;
    partial.courses[0]!.inventoryComplete = false;
    expect(
      sync(partial, first.documents, true, first.workspace).documents[0]!
        .missing,
    ).toBe(false);
  });
  it('keeps upload, modification and detection dates distinct', () => {
    const b = batch();
    b.courses[0]!.documents[0]!.uploadedOn = null;
    b.courses[0]!.documents[0]!.modifiedOn = '2026-01-23';
    const result = sync(b);
    expect(result.documents[0]).toMatchObject({
      uploadedOn: null,
      modifiedOn: '2026-01-23',
      firstSeenAt: now,
    });
    const c = result.workspace.courses[0]!;
    c.mode = 'track';
    expect(calculateProgress(c, '2026-01-25').status).toBe('missing-deadline');
  });
  it('ignores solution dates when calculating deadlines and missing-upload warnings', () => {
    const b = batch(['Übung 7.pdf', 'Musterlösung 7.pdf']);
    b.courses[0]!.documents[1]!.uploadedOn = null;
    const result = sync(b);
    const c = result.workspace.courses[0]!;
    c.startDate = '2026-01-01';
    c.mode = 'track';
    expect(calculateProgress(c, '2026-01-25').deadline).toBe('2026-01-31');
    expect(calculateProgress(c, '2026-01-25').warnings).not.toContain(
      'missing-upload-dates',
    );
    c.mode = 'exam';
    c.examDate = '2026-02-14';
    expect(calculateProgress(c, '2026-01-25').deadline).toBe('2026-02-07');
  });
  it('remembers relevance/category/date corrections and manual task grouping', () => {
    const first = sync(batch(['Übung 7.pdf', 'Übung 8.pdf']));
    const doc = first.documents[1]!;
    doc.overrides = {
      category: 'Eigene Art',
      relevant: true,
      uploadedOn: '2026-01-20',
      taskKey: `task:${first.documents[0]!.taskId}`,
    };
    const next = sync(
      batch(['Übung 7.pdf', 'Übung 8.pdf']),
      first.documents,
      true,
      first.workspace,
    );
    expect(next.documents[1]).toMatchObject({
      category: 'Eigene Art',
      uploadedOn: '2026-01-20',
      needsReview: false,
      taskId: first.documents[0]!.taskId,
    });
    expect(
      next.workspace.courses[0]!.items.filter((i) => i.relevant),
    ).toHaveLength(1);
  });
  it('marks folder-only matches low confidence and includes unknown study materials', () => {
    const b = batch(['material.pdf', 'foo.pdf']);
    b.courses[0]!.documents[1]!.folderPath = [];
    const r = sync(b);
    expect(r.documents[0]!.needsReview).toBe(true);
    expect(r.documents[1]!.relevant).toBe(true);
  });
  it('ignores unselected courses and duplicate input IDs', () => {
    const b = batch();
    b.courses[0]!.documents.push(b.courses[0]!.documents[0]!);
    expect(sync(b).documents).toHaveLength(1);
    expect(
      synchronizeDocuments({
        workspace: emptyWorkspace(),
        batch: b,
        existing: [],
        states: [],
        rules: DEFAULT_SYNC_RULES,
      }).workspace.courses,
    ).toHaveLength(0);
  });
  it('never creates a new notification from a previously manually imported source', () => {
    const first = sync();
    first.workspace.courses[0]!.items[0]!.source!.id = 'kit:file:1';
    expect(sync(batch(), [], true, first.workspace).events).toHaveLength(0);
  });
});
describe('notification policy', () => {
  it('strips URL capabilities and scoped tokens from diagnostics before exchange', () => {
    const text = safeDiagnostic(
      new Error(
        'HTTP 401 https://ilias.studium.kit.edu/path?PHPSESSID=fixture bot_sync_private',
      ),
    );
    expect(text).toContain('HTTP 401');
    expect(text).not.toContain('PHPSESSID');
    expect(text).not.toContain('fixture');
    expect(text).not.toContain('bot_sync_private');
  });
  it('honors global, category and course settings', () => {
    expect(notificationAllowed(DEFAULT_NOTIFICATION_PREFERENCES, 'Übung')).toBe(
      false,
    );
    const p = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      enabled: true,
      categories: ['Übung'],
    };
    expect(notificationAllowed(p, 'Übung')).toBe(true);
    expect(notificationAllowed(p, 'Andere')).toBe(false);
    expect(notificationAllowed(p, 'Übung', false)).toBe(false);
  });
  it('hides document titles by default and uses stable tags', () => {
    const event = {
      id: crypto.randomUUID(),
      title: 'Privater Titel',
      category: 'Übung',
      url: 'https://ilias.studium.kit.edu/goto.php/file/1',
    };
    expect(pushMessage(event, false).body).not.toContain('Privater');
    expect(pushMessage(event, true).body).toBe('Privater Titel');
    expect(pushMessage(event, false).tag).toBe(pushMessage(event, true).tag);
  });
  it('backs off exponentially and respects server Retry-After', () => {
    expect(retryAt(2, 0)).toBe(120000);
    expect(retryAt(2, 0, 600)).toBe(600000);
  });
});
