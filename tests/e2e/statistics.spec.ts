import { test, expect } from '@playwright/test';
import {
  emptyWorkspace,
  todayInBerlin,
  addDays,
} from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import {
  seedWorkspace,
  connectBrowser,
  showCourseInfo,
  goToCourse,
  openStatistics,
  switchToDark,
} from './workspace-browser';

test('Statistics navigation shows historical daily pace, compares buffers, supports a course filter and survives reloads', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({
    name: 'Analysis',
    ects: 6,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 5, weight: 2 } },
  });
  try {
    await page.clock.setFixedTime(new Date('2026-01-14T12:00:00Z'));
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    for (const [date, completed] of [
      ['2026-01-10', 5],
      ['2026-01-12', 8],
    ] as const) {
      const recorded = {
        ...course,
        materialPlan: { lectures: { total: 10, completed, weight: 2 } },
      };
      await backend.db.query(
        'insert into pace_history(user_id,day,captured_at,revision,courses,documents) values($1,$2,$3,1,$4::jsonb,$5::jsonb)',
        [
          fixtureAccount,
          date,
          `${date}T22:00:00Z`,
          JSON.stringify([recorded]),
          '[]',
        ],
      );
    }
    await connectBrowser(context, backend);
    await page.goto('/');
    await openStatistics(page);
    await expect(page).toHaveURL(/#exams$/);
    await expect(
      page.getByRole('heading', { name: 'Statistik', exact: true }),
    ).toBeVisible();
    const table = page.getByRole('table');
    await expect(table.getByRole('row')).toHaveCount(5);
    const row = (date: string) =>
      table
        .getByRole('row')
        .filter({ has: page.locator(`time[datetime="${date}"]`) });
    await expect(row('2026-01-10')).toContainText('5 Tage voraus');
    await expect(row('2026-01-11')).toContainText('4 Tage voraus');
    await expect(row('2026-01-12')).toContainText('12 Tage voraus');
    await expect(row('2026-01-13')).toContainText('11 Tage voraus');
    await expect(row('2026-01-14')).toHaveCount(0);
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen' })
      .selectOption('days-each');
    const days = page.getByRole('spinbutton', {
      name: 'Puffertage',
      exact: true,
    });
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen' })
      .selectOption('days-plan');
    await expect(
      page.getByText('An Puffertagen läuft kein Plan'),
    ).toBeVisible();
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen' })
      .selectOption('days-each');
    await days.fill('14');
    await days.blur();
    await expect(row('2026-01-10')).toContainText('1,5 Tage voraus');
    await expect(row('2026-01-13')).toContainText('5,4 Tage voraus');
    await page
      .getByRole('combobox', { name: 'Auswertung' })
      .selectOption(course.id);
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    const slider = page.getByRole('slider', {
      name: 'Tag im Verlauf auswählen',
    });
    await slider.focus();
    await slider.press('Home');
    await expect(page.locator('.statistics-selection')).toContainText(
      '1,5 Tage voraus',
    );
    await days.fill('-1');
    await expect(days).toHaveAttribute('aria-invalid', 'true');
    await days.blur();
    await expect(days).toHaveValue('14');
    await page.reload();
    // The section starts closed again after a reload.
    await expect(days).toHaveCount(0);
    await openStatistics(page);
    await expect(days).toHaveValue('14');
    await expect(row('2026-01-10')).toContainText('1,5 Tage voraus');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('statistics.png'),
      fullPage: true,
    });
    await switchToDark(page);
    await page.screenshot({
      path: testInfo.outputPath('statistics-dark.png'),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    await expect(page).not.toHaveURL(/#exams$/);
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('a fully completed course becomes days behind after its learning deadline live and in history', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  const course = fixtureCourse({
    name: 'Finished course',
    ects: 6,
    startDate: addDays(today, -33),
    examDate: addDays(today, -3),
    bufferDays: 0,
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 10, weight: 1000 } },
  });
  try {
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    const yesterday = addDays(today, -1);
    await backend.db.query(
      'insert into pace_history(user_id,day,captured_at,revision,courses,documents) values($1,$2,$3,1,$4::jsonb,$5::jsonb)',
      [
        fixtureAccount,
        yesterday,
        yesterday + 'T18:00:00Z',
        JSON.stringify([course]),
        '[]',
      ],
    );
    await connectBrowser(context, backend);
    await page.goto('/');
    // The buffer choice sits behind the course tile's Edit button.
    await page
      .locator('.overview-total')
      .getByRole('button', { name: 'Bearbeiten' })
      .click();
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen', exact: true })
      .selectOption('days-each');
    await page
      .getByRole('spinbutton', { name: 'Puffertage', exact: true })
      .fill('0');
    await page
      .getByRole('spinbutton', { name: 'Puffertage', exact: true })
      .blur();
    await expect(page.locator('.overview-total .pace-value')).toHaveText(
      '3 Tage im Rückstand',
    );
    await goToCourse(page, 'Finished course');
    await showCourseInfo(page);
    await expect(page.locator('.pace-panel .pace-value')).toHaveText(
      '3 Tage im Rückstand',
    );
    await expect(
      page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
    ).toHaveAttribute('aria-valuenow', '100');
    await openStatistics(page);
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen', exact: true })
      .selectOption('days-each');
    await page
      .getByRole('spinbutton', { name: 'Puffertage', exact: true })
      .fill('0');
    await page
      .getByRole('spinbutton', { name: 'Puffertage', exact: true })
      .blur();
    const row = page
      .getByRole('table')
      .getByRole('row')
      .filter({ has: page.locator(`time[datetime="${yesterday}"]`) });
    await expect(row).toContainText('3 Tage im Rückstand');
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
