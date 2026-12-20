import { test, expect } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse, fixtureItem } from '../helpers';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import {
  connectBrowser,
  seedWorkspace,
  openCourse,
  showCourseInfo,
} from './workspace-browser';

test('fractional completed progress updates pace, respects counter limits and survives a cloud reload', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({
    name: 'Fractional progress',
    items: [],
    categories: [],
    ects: 6,
    materialPlan: { lectures: { total: 10, completed: 0, weight: 2 } },
  });
  try {
    await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    await connectBrowser(context, backend);
    await openCourse(page, course.name, false);
    const completed = page.getByRole('spinbutton', {
      name: 'Davon erledigt: Vorlesungen',
      exact: true,
    });
    const total = page.getByRole('spinbutton', {
      name: 'Insgesamt vorhanden: Vorlesungen',
      exact: true,
    });
    const increase = page.getByRole('button', {
      name: 'Ein weiteres erledigt: Vorlesungen',
      exact: true,
    });
    const decrease = page.getByRole('button', {
      name: 'Ein erledigtes Element weniger: Vorlesungen',
      exact: true,
    });
    await completed.fill('0.25');
    await decrease.click();
    await expect(completed).toHaveValue('0');
    await expect(decrease).toBeDisabled();
    await completed.fill('9.75');
    await increase.click();
    await expect(completed).toHaveValue('10');
    await expect(increase).toBeDisabled();
    await completed.fill('2.5');
    await completed.blur();
    await expect(completed).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '7,5 Tage im Rückstand',
    );
    await total.fill('2');
    await expect(total).toHaveAttribute('aria-invalid', 'true');
    await total.blur();
    await expect(total).toHaveValue('10');
    await total.fill('3.5');
    await expect(total).toHaveAttribute('aria-invalid', 'true');
    await total.blur();
    await total.fill('3');
    await total.blur();
    await expect(total).toHaveValue('3');
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '10 Tage voraus',
    );
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(completed).toHaveValue('2.5');
    await expect(total).toHaveValue('3');
    const stored = (
      await backend.db.query<{ material_plan: unknown }>(
        'select material_plan from courses where id=$1',
        [course.id],
      )
    ).rows[0]!;
    expect(stored.material_plan).toEqual({
      lectures: { total: 3, completed: 2.5, weight: 2 },
    });
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('overview buffer options recalculate each course and persist without changing cloud plans', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const a = fixtureCourse({
    name: 'Analysis',
    examDate: '2026-02-07',
    bufferDays: 3,
    ects: 6,
  });
  const b = fixtureCourse({
    name: 'Algebra',
    examDate: '2026-02-17',
    bufferDays: 5,
    ects: 3,
  });
  const row = (name: string) =>
    page.locator('.course-row').filter({ hasText: name });
  try {
    await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [b, a],
    });
    await connectBrowser(context, backend);
    await page.goto('/');
    const options = page.getByRole('combobox', { name: 'Puffer vergleichen' });
    const total = page.getByRole('region', {
      name: 'Deine Gesamtlage · nach ECTS',
    });
    await expect(total.locator('.pace-value')).toHaveText('5 Tage voraus');
    await expect(options).toHaveValue('week-each');
    await expect(row(a.name).locator('.pace-value')).toHaveText(
      '3 Tage voraus',
    );
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '9 Tage voraus',
    );
    await expect(
      page.locator('main .stats-grid, main .overall-pace, main .import-banner'),
    ).toHaveCount(0);
    await expect(
      page.locator('main .course-card, main .course-grid, main .panel'),
    ).toHaveCount(0);
    await expect(
      row(a.name).getByRole('progressbar', { name: 'Erledigt', exact: true }),
    ).toHaveAttribute('aria-valuenow', '60');
    await expect(
      row(a.name).getByRole('progressbar', { name: 'Geplant', exact: true }),
    ).toHaveAttribute('aria-valuenow', '50');
    const boxes = await page.locator('.course-row').evaluateAll((rows) =>
      rows.map((r) => {
        const box = r.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, bottom: box.bottom };
      }),
    );
    expect(boxes[0]!.x).toBe(boxes[1]!.x);
    expect(boxes[0]!.width).toBe(boxes[1]!.width);
    expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.bottom);
    await expect(
      page.getByText('Archivierte Kurse (0)', { exact: true }),
    ).toBeVisible();
    await options.selectOption('week-first');
    await expect(total.locator('.pace-value')).toHaveText('3 Tage voraus');
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '3 Tage voraus',
    );
    await expect(row(b.name).locator('.course-row-pace')).toContainText(
      '31. Jan. 2026',
    );
    await options.selectOption('days-each');
    const days = page.getByRole('spinbutton', {
      name: 'Puffertage',
      exact: true,
    });
    await days.fill('14');
    await days.blur();
    await expect(row(a.name).locator('.pace-value')).toHaveText(
      '1,2 Tage im Rückstand',
    );
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '4,8 Tage voraus',
    );
    await expect(total.locator('.pace-value')).toHaveText('0,8 Tage voraus');
    const ects = row(b.name).getByRole('spinbutton', {
      name: 'ECTS: Algebra',
      exact: true,
    });
    await ects.fill('12');
    await ects.blur();
    await expect(total.locator('.pace-value')).toHaveText('2,8 Tage voraus');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await options.selectOption('days-first');
    await expect(total.locator('.pace-value')).toHaveText(
      '1,2 Tage im Rückstand',
    );
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '1,2 Tage im Rückstand',
    );
    await expect(row(b.name).locator('.course-row-pace')).toContainText(
      '24. Jan. 2026',
    );
    for (const invalid of ['-1', '731', '1.5', '']) {
      await days.fill(invalid);
      await expect(days).toHaveAttribute('aria-invalid', 'true');
      await expect(row(b.name).locator('.pace-value')).toHaveText(
        '1,2 Tage im Rückstand',
      );
      await options.focus();
      await expect(days).toHaveValue('14');
    }
    await page.reload();
    await expect(options).toHaveValue('days-first');
    await expect(days).toHaveValue('14');
    await expect(ects).toHaveValue('12');
    await expect(total.locator('.pace-value')).toHaveText(
      '1,2 Tage im Rückstand',
    );
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '1,2 Tage im Rückstand',
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('overview-buffer.png'),
      fullPage: true,
    });
    await row(b.name).getByRole('link').click();
    await showCourseInfo(page);
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '10,2 Tage voraus',
    );
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await expect(options).toHaveValue('days-first');
    const stored = (
      await backend.db.query<{ exam_date: string; buffer_days: number }>(
        'select exam_date::text,buffer_days from courses where id=$1',
        [b.id],
      )
    ).rows[0]!;
    expect(stored).toEqual({ exam_date: '2026-02-17', buffer_days: 5 });
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('per-element weights change manual course pace and persist without categories', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({
    name: 'Analysis',
    ects: 6,
    items: [],
    categories: [],
    materialPlan: {
      lectures: { total: 10, completed: 8 },
      worksheets: { total: 10, completed: 2 },
    },
  });
  const weight = (kind: string) =>
    page.getByRole('spinbutton', {
      name: `Gewicht je Element: ${kind}`,
      exact: true,
    });
  const progress = page.getByRole('progressbar', {
    name: 'Erledigt',
    exact: true,
  });
  try {
    await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    await connectBrowser(context, backend);
    await openCourse(page, course.name);
    for (const kind of [
      'Vorlesungen',
      'Übungen',
      'Übungsblätter',
      'Tutorien',
      'Tutoriumsblätter',
    ])
      await expect(weight(kind)).toHaveValue('1');
    await expect(progress).toHaveAttribute('aria-valuenow', '50');
    await weight('Vorlesungen').fill('2');
    await weight('Vorlesungen').blur();
    await expect(progress).toHaveAttribute('aria-valuenow', '60');
    const lectures = page
      .locator('.material-count-grid > div')
      .filter({ hasText: 'Vorlesungen' });
    await lectures.getByLabel('Optionen: Vorlesungen', { exact: true }).click();
    await expect(
      lectures.getByText('Gewichteter Umfang: 16 / 20', { exact: true }),
    ).toBeVisible();
    await lectures
      .getByRole('button', { name: 'Standardgewicht verwenden', exact: true })
      .click();
    await expect(weight('Vorlesungen')).toHaveValue('1');
    await expect(progress).toHaveAttribute('aria-valuenow', '50');
    await weight('Vorlesungen').fill('2');
    await weight('Vorlesungen').blur();
    await lectures.getByLabel('Optionen: Vorlesungen', { exact: true }).click();
    await lectures
      .getByRole('button', { name: 'Sync-Werte verwenden (0)', exact: true })
      .click();
    await expect(weight('Vorlesungen')).toHaveValue('2');
    await expect(
      page.getByRole('spinbutton', {
        name: 'Insgesamt vorhanden: Vorlesungen',
        exact: true,
      }),
    ).toHaveValue('0');
    await page
      .getByRole('spinbutton', {
        name: 'Insgesamt vorhanden: Vorlesungen',
        exact: true,
      })
      .fill('10');
    await page
      .getByRole('spinbutton', {
        name: 'Davon erledigt: Vorlesungen',
        exact: true,
      })
      .fill('8');
    await expect(progress).toHaveAttribute('aria-valuenow', '60');
    await weight('Übungen').fill('0.25');
    await weight('Tutorien').fill('0.00001');
    await weight('Tutorien').blur();
    await expect(weight('Tutorien')).toHaveValue('0.00001');
    await weight('Tutorien').fill('3');
    await weight('Tutoriumsblätter').fill('0');
    await weight('Übungsblätter').fill('0');
    await weight('Übungsblätter').blur();
    await expect(progress).toHaveAttribute('aria-valuenow', '80');
    await expect(
      page
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Übungsblätter' }),
    ).toContainText('Gewicht 0 · nicht berücksichtigt');
    await weight('Übungsblätter').fill('1');
    for (const invalid of ['-1', '10001']) {
      await weight('Vorlesungen').fill(invalid);
      await expect(weight('Vorlesungen')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await expect(progress).toHaveAttribute('aria-valuenow', '60');
      await weight('Vorlesungen').blur();
      await expect(weight('Vorlesungen')).toHaveValue('2');
    }
    await weight('Vorlesungen').fill('');
    await weight('Vorlesungen').blur();
    await expect(weight('Vorlesungen')).toHaveValue('2');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(weight('Vorlesungen')).toHaveValue('2');
    await expect(weight('Übungen')).toHaveValue('0.25');
    await expect(progress).toHaveAttribute('aria-valuenow', '60');
    await page.screenshot({
      path: testInfo.outputPath('per-element-weights.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await expect(
      page
        .locator('.course-row')
        .filter({ hasText: course.name })
        .locator('.pace-value'),
    ).toHaveText('3 Tage voraus');
    const rows = (
      await backend.db.query<{ material_plan: unknown }>(
        'select material_plan from courses where id=$1',
        [course.id],
      )
    ).rows;
    expect(rows[0]!.material_plan).toMatchObject({
      lectures: { total: 10, completed: 8, weight: 2 },
      exercises: { weight: 0.25 },
      worksheets: { total: 10, completed: 2, weight: 1 },
      tutorials: { weight: 3 },
      tutorialSheets: { weight: 0 },
    });
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('category weights and names remain connected to manual counts while the individual material list stays removed', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({
    name: 'Analysis',
    ects: 6,
    materialPlan: {
      lectures: { total: 10, completed: 6.5 },
      worksheets: { total: 4, completed: 2 },
    },
  });
  course.categories[0]!.name = 'Vorlesungen';
  const worksheets = {
    id: crypto.randomUUID(),
    name: 'Übungsblätter',
    weight: 1,
    order: 1,
  };
  course.categories.push(worksheets);
  course.items[0]!.title = 'Vorlesung 1';
  course.items[0]!.completion = 0.5;
  course.items.push(
    fixtureItem(worksheets.id, { title: 'Übungsblatt 1', completion: 1 }),
  );
  const total = (kind: string) =>
    page.getByRole('spinbutton', {
      name: `Insgesamt vorhanden: ${kind}`,
      exact: true,
    });
  const completed = (kind: string) =>
    page.getByRole('spinbutton', {
      name: `Davon erledigt: ${kind}`,
      exact: true,
    });
  try {
    await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    await connectBrowser(context, backend);
    await openCourse(page, course.name);
    await expect(completed('Vorlesungen')).toHaveValue('6.5');
    await expect(total('Vorlesungen')).toHaveValue('10');
    await expect(
      page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
    ).toHaveAttribute('aria-valuenow', '61');
    await page
      .getByRole('spinbutton', { name: 'Gewicht Vorlesungen', exact: true })
      .fill('3');
    await expect(
      page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
    ).toHaveAttribute('aria-valuenow', '63');
    await expect(
      page.getByRole('spinbutton', {
        name: 'Gewicht je Element: Vorlesungen',
        exact: true,
      }),
    ).toHaveValue('3');
    await page
      .getByRole('spinbutton', {
        name: 'Gewicht je Element: Vorlesungen',
        exact: true,
      })
      .fill('2');
    await page
      .getByRole('spinbutton', {
        name: 'Gewicht je Element: Vorlesungen',
        exact: true,
      })
      .blur();
    await expect(
      page.getByRole('spinbutton', {
        name: 'Gewicht Vorlesungen',
        exact: true,
      }),
    ).toHaveValue('2');
    await expect(
      page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
    ).toHaveAttribute('aria-valuenow', '63');
    await expect(
      page.getByRole('button', { name: 'Material hinzufügen', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'Lernmaterial', exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole('textbox', { name: 'Kategorie 1', exact: true })
      .fill('Tutorien');
    await page
      .getByRole('textbox', { name: 'Kategorie 1', exact: true })
      .blur();
    await expect(total('Vorlesungen')).toHaveValue('9');
    await expect(total('Tutorien')).toHaveValue('1');
    await expect(total('Übungsblätter')).toHaveValue('4');
    await expect(completed('Übungsblätter')).toHaveValue('2');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(total('Vorlesungen')).toHaveValue('9');
    await expect(completed('Vorlesungen')).toHaveValue('6');
    await expect(total('Tutorien')).toHaveValue('1');
    await expect(total('Übungsblätter')).toHaveValue('4');
    await expect(completed('Übungsblätter')).toHaveValue('2');
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('manual totals drive material and overview course pace, with ECTS and cloud persistence', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const a = fixtureCourse({ name: 'Analysis', items: [], categories: [] });
  const b = fixtureCourse({
    name: 'Programmierparadigmen',
    items: [],
    categories: [],
  });
  await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
  try {
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [a, b],
    });
    await connectBrowser(context, backend);
    await page.goto('/');
    const row = (name: string) =>
      page.locator('.course-row').filter({ hasText: name });
    for (const [course, completed, ects] of [
      [a, '7', '6'],
      [b, '4', '3'],
    ] as const) {
      await row(course.name).getByRole('link').click();
      await showCourseInfo(page);
      await page
        .getByRole('spinbutton', {
          name: 'Insgesamt vorhanden: Vorlesungen',
          exact: true,
        })
        .fill('10');
      await page
        .getByRole('spinbutton', {
          name: 'Davon erledigt: Vorlesungen',
          exact: true,
        })
        .fill(completed);
      await page
        .getByRole('spinbutton', { name: `ECTS: ${course.name}`, exact: true })
        .fill(ects);
      await page
        .getByRole('spinbutton', { name: `ECTS: ${course.name}`, exact: true })
        .blur();
      await expect(
        page.getByText('In der Cloud gespeichert', { exact: true }).first(),
      ).toBeVisible();
      const material = page
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' });
      await expect(material.locator('.material-pace')).toContainText(
        course.id === a.id ? '6 Tage voraus' : '3 Tage im Rückstand',
      );
      await page
        .getByRole('button', { name: 'Zur Übersicht', exact: true })
        .click();
    }
    await expect(row(a.name).locator('.pace-value')).toHaveText(
      '6 Tage voraus',
    );
    await expect(row(b.name).locator('.pace-value')).toHaveText(
      '3 Tage im Rückstand',
    );
    await row(b.name).getByRole('link').click();
    await showCourseInfo(page);
    await page
      .getByRole('spinbutton', { name: 'ECTS: Programmierparadigmen' })
      .fill('12');
    await page
      .getByRole('spinbutton', { name: 'ECTS: Programmierparadigmen' })
      .blur();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('spinbutton', { name: 'ECTS: Programmierparadigmen' }),
    ).toHaveValue('12');
    await page
      .getByRole('spinbutton', { name: 'ECTS: Programmierparadigmen' })
      .fill('');
    await page
      .getByRole('spinbutton', { name: 'ECTS: Programmierparadigmen' })
      .blur();
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await row(a.name).getByRole('link').click();
    await showCourseInfo(page);
    const total = page.getByRole('spinbutton', {
      name: 'Insgesamt vorhanden: Vorlesungen',
      exact: true,
    });
    await total.fill('6');
    await expect(total).toHaveAttribute('aria-invalid', 'true');
    await total.blur();
    await expect(total).toHaveValue('10');
    await total.fill('12');
    await total.blur();
    await expect(
      page
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' })
        .locator('.material-pace'),
    ).toContainText('2,5 Tage voraus');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(total).toHaveValue('12');
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Vorlesungen',
        exact: true,
      }),
    ).toHaveValue('7');
    await page.screenshot({
      path: testInfo.outputPath('material-planning.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await page.screenshot({
      path: testInfo.outputPath('overview-courses.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const rows = (
      await backend.db.query<{ ects: string; material_plan: unknown }>(
        'select ects,material_plan from courses where id=$1',
        [a.id],
      )
    ).rows;
    expect(rows[0]).toMatchObject({
      ects: '6',
      material_plan: { lectures: { total: 12, completed: 7 } },
    });
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('stay-on-track deadline is editable without uploads, changes pace, saves to the cloud and stays separate from the exam date', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({
    name: 'Manual study plan',
    items: [],
    categories: [],
    ects: 6,
    materialPlan: { lectures: { total: 10, completed: 7, weight: 2 } },
  });
  try {
    await page.clock.setFixedTime(new Date('2026-01-16T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    await connectBrowser(context, backend);
    await openCourse(page, course.name, false);
    await page
      .getByRole('button', { name: 'Dranbleiben', exact: true })
      .click();
    const deadline = page.getByLabel('Lerndeadline', { exact: true });
    await expect(deadline).toHaveValue('');
    await expect(page.locator('.pace-panel')).toContainText(
      'Datum für die Planung fehlt',
    );
    await deadline.fill('2026-01-31');
    await deadline.blur();
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '6 Tage voraus',
    );
    await deadline.fill('2026-01-21');
    await deadline.blur();
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '1 Tage im Rückstand',
    );
    await expect(
      page
        .locator('.material-count-grid > div')
        .filter({ hasText: 'Vorlesungen' })
        .locator('.material-pace'),
    ).toContainText('1 Tage im Rückstand');
    await deadline.focus();
    await deadline.fill('2025-12-31');
    await expect(deadline).toHaveAttribute('aria-invalid', 'true');
    await expect(
      page.getByText('Wähle eine Lernfrist nach dem Planungsbeginn.'),
    ).toBeVisible();
    // Mobile Chromium keeps native date controls focused on programmatic blur.
    // Tapping another part of the form performs the real user interaction.
    await page
      .getByRole('heading', { name: 'Dein Lernplan', exact: true })
      .click();
    await expect(deadline).toHaveValue('2026-01-21');
    await page
      .getByRole('button', { name: 'Prüfungsmodus', exact: true })
      .click();
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '6 Tage voraus',
    );
    await page
      .getByRole('button', { name: 'Dranbleiben', exact: true })
      .click();
    await expect(deadline).toHaveValue('2026-01-21');
    await deadline.fill('');
    await deadline.blur();
    await expect(page.locator('.pace-panel')).toContainText(
      'Datum für die Planung fehlt',
    );
    await deadline.fill('2026-01-21');
    await deadline.blur();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(deadline).toHaveValue('2026-01-21');
    await expect(page.locator('.pace-panel > .pace-value')).toHaveText(
      '1 Tage im Rückstand',
    );
    for (const name of ['Materialquellen', 'Materialordner', 'Lernmaterial'])
      await expect(
        page.getByRole('heading', { name, exact: true }),
      ).toHaveCount(0);
    const stored = (
      await backend.db.query<{
        material_plan: { trackDeadline: string };
        exam_date: string;
        follow_up_days: number;
      }>(
        'select material_plan,exam_date::text as exam_date,follow_up_days from courses where id=$1',
        [course.id],
      )
    ).rows[0]!;
    expect(stored.material_plan.trackDeadline).toBe('2026-01-21');
    expect(stored.exam_date).toBe(course.examDate);
    expect(stored.follow_up_days).toBe(course.followUpDays);
    await page.screenshot({
      path: testInfo.outputPath('track-deadline.png'),
      fullPage: true,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await expect(
      page
        .locator('.course-row')
        .filter({ hasText: course.name })
        .locator('.pace-value'),
    ).toHaveText('1 Tage im Rückstand');
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});
