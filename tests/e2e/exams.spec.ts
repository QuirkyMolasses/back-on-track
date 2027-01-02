import { openPage } from './navigation';
import { test, expect } from '@playwright/test';
import {
  addDays,
  emptyWorkspace,
  todayInBerlin,
} from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import {
  connectBrowser,
  seedWorkspace,
  showCourseInfo,
  switchToDark,
} from './workspace-browser';

test('exam timeline sorts dates, labels gaps, edits saved dates and supports horizontal navigation', async ({
  context,
  page,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  const now = new Date(),
    today = todayInBerlin(now);
  const courses = [
    fixtureCourse({
      name: 'Künstliche Intelligenz',
      examDate: addDays(today, 15),
    }),
    fixtureCourse({ name: 'Statistik', examDate: null }),
    fixtureCourse({ name: 'Logik', examDate: addDays(today, 7) }),
    fixtureCourse({ name: 'Algorithmen', examDate: today }),
    fixtureCourse({
      name: 'Datenbanken',
      examDate: addDays(today, 7),
      mode: 'track',
    }),
    fixtureCourse({ name: 'Vergangener Kurs', examDate: addDays(today, -4) }),
  ];
  try {
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses,
    });
    await connectBrowser(context, backend);
    await page.clock.setFixedTime(now);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    await openPage(page, 'Prüfungen');
    await expect(page).toHaveURL(/#exams$/);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Prüfungen' }),
    ).toBeVisible();
    await expect(page.locator('.exam-event strong')).toHaveText([
      'Algorithmen',
      'Datenbanken',
      'Logik',
      'Künstliche Intelligenz',
    ]);
    await expect(page.locator('.exam-interval').nth(0)).toContainText('7 Tage');
    await expect(page.locator('.exam-interval').nth(1)).toContainText('0 Tage');
    await expect(page.locator('.exam-interval').nth(2)).toContainText('8 Tage');
    await expect(page.locator('.is-today .exam-countdown')).toHaveText('Heute');
    const timeline = page.getByRole('region', {
      name: 'Prüfungszeitlinie zum Scrollen',
    });
    await page
      .getByRole('button', {
        name: 'Zeitlinie nach rechts scrollen',
        exact: true,
      })
      .click();
    await expect
      .poll(() => timeline.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(0);
    await page
      .getByRole('button', {
        name: 'Zeitlinie nach links scrollen',
        exact: true,
      })
      .click();
    await expect
      .poll(() => timeline.evaluate((element) => element.scrollLeft))
      .toBe(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('exam-timeline.png'),
      fullPage: true,
    });
    await page
      .getByRole('checkbox', { name: 'Vergangene Prüfungen anzeigen' })
      .check();
    await expect(page.locator('.exam-event strong').first()).toHaveText(
      'Vergangener Kurs',
    );
    await expect(page.locator('.exam-interval').first()).toContainText(
      '4 Tage',
    );
    await page
      .getByRole('checkbox', { name: 'Vergangene Prüfungen anzeigen' })
      .uncheck();
    // Dates are edited behind one Edit button.
    const date = page.getByLabel('Prüfungsdatum: Statistik', { exact: true });
    await expect(date).toHaveCount(0);
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await date.fill(addDays(today, 10));
    await expect(page.locator('.exam-event strong')).toHaveText([
      'Algorithmen',
      'Datenbanken',
      'Logik',
      'Statistik',
      'Künstliche Intelligenz',
    ]);
    await expect(page.locator('.exam-interval').nth(2)).toContainText('3 Tage');
    await expect(page.locator('.exam-interval').nth(3)).toContainText('5 Tage');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ exam_date: string }>(
              'select exam_date::text as exam_date from courses where id=$1',
              [courses[1]!.id],
            )
          ).rows[0]?.exam_date,
      )
      .toBe(addDays(today, 10));
    expect(
      (
        await backend.db.query<{ completion: string }>(
          'select completion from learning_items where id=$1',
          [courses[1]!.items[0]!.id],
        )
      ).rows[0]!.completion,
    ).toBe('0.6');
    await page.reload();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Prüfungen' }),
    ).toBeVisible();
    // After a reload the editor is folded away again.
    await expect(date).toHaveCount(0);
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await expect(date).toHaveValue(addDays(today, 10));
    await date.fill('');
    await expect(page.locator('.exam-event')).toHaveCount(4);
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ exam_date: string | null }>(
              'select exam_date::text as exam_date from courses where id=$1',
              [courses[1]!.id],
            )
          ).rows[0]?.exam_date,
      )
      .toBeNull();
    await page
      .locator('.exam-event')
      .filter({ hasText: 'Algorithmen' })
      .click();
    await showCourseInfo(page);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Algorithmen' }),
    ).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Prüfungen' }),
    ).toBeVisible();
    await switchToDark(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({
      path: testInfo.outputPath('exam-timeline-dark.png'),
      fullPage: true,
    });
  } finally {
    await backend.close();
  }
});

test('empty exam schedule works in English and adds a first dated exam without invented gaps', async ({
  context,
  page,
}) => {
  const workspace = emptyWorkspace();
  workspace.preferences.locale = 'en';
  await context.addInitScript((state) => {
    if (!localStorage.getItem('back-on-track:v1:local'))
      localStorage.setItem('back-on-track:v1:local', JSON.stringify(state));
  }, workspace);
  await page.goto('/#exams');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Exams', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Add dates to start your exam schedule.', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.exam-stop')).toHaveCount(0);
  await page
    .getByRole('button', { name: 'New course', exact: true })
    .last()
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Course name', { exact: true }).fill('First exam');
  await dialog
    .getByLabel('Exam date', { exact: true })
    .fill(addDays(todayInBerlin(), 4));
  await dialog
    .getByRole('button', { name: 'Create course', exact: true })
    .click();
  await openPage(page, 'Exams');
  await expect(page.locator('.exam-event strong')).toHaveText(['First exam']);
  await expect(page.locator('.exam-interval')).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test('free days are chosen on the calendar, kept, and left out of the plan time', async ({
  context,
  page,
}, testInfo) => {
  const workspace = emptyWorkspace();
  workspace.preferences.locale = 'en';
  workspace.courses = [
    fixtureCourse({
      name: 'Logic',
      startDate: '2026-11-02',
      examDate: '2026-11-27',
    }),
  ];
  await context.addInitScript((state) => {
    if (!localStorage.getItem('back-on-track:v1:local'))
      localStorage.setItem('back-on-track:v1:local', JSON.stringify(state));
  }, workspace);
  await page.clock.setFixedTime(new Date('2026-11-10T12:00:00Z'));
  const duration = page
    .locator('.calculation-inputs > div')
    .filter({ hasText: 'Planning duration' });
  await page.goto(`/#course/${workspace.courses[0]!.id}`);
  await expect(duration).toContainText('18 days');
  await page.goto('/#exams');
  const open = page.getByRole('button', { name: /^Free days/ });
  await open.click();
  const calendar = page.getByRole('group', { name: 'Free days calendar' });
  const day = (date: string) => calendar.locator(`[data-date="${date}"]`);
  await expect(day('2026-11-27')).toHaveAccessibleName(/Logic$/);
  await day('2026-11-14').click();
  await expect(day('2026-11-14')).toHaveAttribute('aria-pressed', 'true');
  await expect(open).toContainText('(1)');
  await page.getByText('Choose a date range', { exact: true }).click();
  await page.getByLabel('From', { exact: true }).fill('2026-11-16');
  await page.getByLabel('Until', { exact: true }).fill('2026-11-17');
  await page.getByRole('button', { name: 'Apply date range' }).click();
  await expect(open).toContainText('(3)');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('exam-free-days.png'),
    fullPage: true,
  });
  await page.reload();
  await expect(open).toContainText('(3)');
  await page.goto(`/#course/${workspace.courses[0]!.id}`);
  await expect(duration).toContainText('15 days');
  await page.goto('/#exams');
  await open.click();
  await day('2026-11-14').click();
  await expect(open).toContainText('(2)');
});
