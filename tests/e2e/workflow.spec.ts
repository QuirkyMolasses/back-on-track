import { test, expect } from '@playwright/test';
import { fixtureCourse } from '../helpers';
import { openProgressEditor } from './workspace-browser';
import { emptyWorkspace } from '../../packages/domain/src/index';
test('create a course, enter counts and weights, set a track deadline and inspect the dashboard', async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Kurs anlegen', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Kursname').fill('Lineare Algebra');
  await dialog.getByLabel('Planungsbeginn').fill('2026-01-01');
  await dialog.getByLabel('Prüfungsdatum').fill('2026-02-07');
  await dialog
    .getByRole('button', { name: 'Kurs anlegen', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Lineare Algebra' }),
  ).toBeVisible();
  await page
    .getByRole('spinbutton', {
      name: 'Insgesamt vorhanden: Vorlesungen',
      exact: true,
    })
    .fill('10');
  const completed = page.getByRole('spinbutton', {
    name: 'Davon erledigt: Vorlesungen',
    exact: true,
  });
  await completed.fill('6');
  await page
    .getByRole('spinbutton', {
      name: 'Gewicht je Element: Vorlesungen',
      exact: true,
    })
    .fill('3');
  await expect(
    page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
  ).toHaveAttribute('aria-valuenow', '60');
  await page.getByRole('button', { name: 'Dranbleiben', exact: true }).click();
  await page.getByLabel('Lerndeadline', { exact: true }).fill('2026-01-31');
  await page.getByLabel('Lerndeadline', { exact: true }).blur();
  await completed.fill('10');
  await completed.blur();
  await expect(
    page.getByRole('progressbar', { name: 'Erledigt', exact: true }),
  ).toHaveAttribute('aria-valuenow', '100');
  await openProgressEditor(page);
  await page
    .getByRole('button', { name: 'Kategorie hinzufügen', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByLabel('Kategorie', { exact: true })
    .fill('Beweise üben');
  await page
    .getByRole('dialog')
    .getByLabel('Gewicht', { exact: true })
    .fill('3');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Speichern', exact: true })
    .click();
  await page
    .getByRole('textbox', { name: 'Kategorie 1', exact: true })
    .fill('Beweise und Definitionen');
  await page.getByRole('heading', { level: 1 }).click();
  await page.reload();
  await expect(completed).toHaveValue('10');
  await expect(page.getByLabel('Lerndeadline', { exact: true })).toHaveValue(
    '2026-01-31',
  );
  await expect(
    page.getByRole('textbox', { name: 'Kategorie 1', exact: true }),
  ).toHaveValue('Beweise und Definitionen');
  await expect(
    page.getByRole('button', { name: 'Material hinzufügen', exact: true }),
  ).toHaveCount(0);
  const saved = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('back-on-track:v1:local')!),
  );
  expect(saved.courses[0].examDate).toBe('2026-02-07');
  expect(saved.courses[0].items).toHaveLength(0);
  await page
    .getByRole('button', { name: 'Zur Übersicht', exact: true })
    .click();
  // The dashboard summarises courses in one tile; its menu lists them.
  const courses = page.locator('.overview-total');
  await expect(courses).toContainText('/1 Deine Kurse');
  await courses.locator('.overview-tile-menu').click();
  await expect(
    courses.getByRole('link', { name: 'Lineare Algebra', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('dashboard.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Darstellung', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({
    path: testInfo.outputPath('dashboard-dark.png'),
    fullPage: true,
  });
  expect(pageErrors).toEqual([]);
});
test('keeps recovery in settings and restores progress without duplicate courses', async ({
  page,
}) => {
  const course = fixtureCourse({ name: 'Gesicherter Kurs' });
  const backup = { ...emptyWorkspace(), courses: [course] };
  await page.goto('/');
  await page
    .getByRole('button', { name: 'Einstellungen', exact: true })
    .first()
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Einstellungen' }),
  ).toBeVisible();
  await expect(page.getByText('Kurse auswählen', { exact: true })).toHaveCount(
    0,
  );
  await expect(page.locator('input[type=file]')).not.toBeVisible();
  await page
    .getByRole('button', { name: 'Einstellungen', exact: true })
    .first()
    .click();
  await page
    .getByText('Datensicherung und Wiederherstellung', { exact: true })
    .click();
  for (let i = 0; i < 2; i++) {
    await page.locator('input[type=file]').setInputFiles({
      name: 'backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Bestätigen' })
      .click();
  }
  const state = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('back-on-track:v1:local')!),
  );
  expect(state.courses).toHaveLength(1);
  expect(state.courses[0].items[0].completion).toBe(0.6);
  await page.locator('input[type=file]').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"version":9000}'),
  });
  await expect(page.getByRole('alert')).toBeVisible();
});
