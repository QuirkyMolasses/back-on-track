import { expect, test } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse, fixtureItem } from '../helpers';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import {
  connectBrowser,
  seedWorkspace,
  openCourse,
  showCourseInfo,
} from './workspace-browser';

test('shows editable completed counts on every course page, saves progress and translates the summary', async ({
  page,
}, testInfo) => {
  const course = fixtureCourse({
    name: '2400158 – Künstliche Intelligenz',
    items: [],
  });
  const labels = [
    'Vorlesungen',
    'Übungen',
    'Übungsblätter',
    'Tutorien',
    'Tutoriumsblätter',
  ];
  course.categories = labels.map((name, order) => ({
    id: crypto.randomUUID(),
    name,
    order,
    weight: 1,
  }));
  course.items = course.categories.flatMap((category, index) =>
    Array.from({ length: index + 1 }, (_, number) =>
      fixtureItem(category.id, {
        title: `${category.name} ${number + 1}.pdf`,
        completion: 0,
      }),
    ),
  );
  course.items.push(
    fixtureItem(course.categories[0]!.id, { title: 'Musterlösung.pdf' }),
  );
  await page.addInitScript(
    (workspace) => {
      if (!localStorage.getItem('back-on-track:v1:local'))
        localStorage.setItem(
          'back-on-track:v1:local',
          JSON.stringify(workspace),
        );
    },
    { ...emptyWorkspace(), courses: [course] },
  );
  await page.goto('/');
  for (const [index, label] of labels.entries())
    await expect(
      page
        .locator('.course-material-counts > div')
        .filter({ hasText: label })
        .locator('dd'),
    ).toHaveText(String(index + 1));
  await expect(page.locator('.course-row .course-row-meta')).toContainText(
    '15 Lernmaterialien',
  );
  await page.locator('.course-row').getByRole('link').click();
  await showCourseInfo(page);
  for (const [index, label] of labels.entries())
    await expect(
      page
        .locator('.material-count-grid > div')
        .filter({ hasText: label })
        .getByRole('spinbutton', {
          name: `Insgesamt vorhanden: ${label}`,
          exact: true,
        }),
    ).toHaveValue(String(index + 1));
  await expect(page.locator('.task-row, .document-row')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /\.pdf$/ })).toHaveCount(0);
  const completed = (label: string) =>
    page.getByRole('spinbutton', {
      name: `Davon erledigt: ${label}`,
      exact: true,
    });
  for (const label of labels) await expect(completed(label)).toHaveValue('0');
  await completed('Vorlesungen').fill('1');
  await page
    .getByRole('button', {
      name: 'Ein weiteres erledigt: Übungen',
      exact: true,
    })
    .click();
  await completed('Übungsblätter').fill('2');
  await completed('Tutorien').fill('3');
  await completed('Tutoriumsblätter').fill('2.5');
  for (const invalid of ['6', '-1']) {
    await completed('Tutoriumsblätter').fill(invalid);
    await expect(completed('Tutoriumsblätter')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(
      page.getByText('Zahl zwischen 0 und 5 eingeben.'),
    ).toBeVisible();
    await completed('Tutoriumsblätter').blur();
    await expect(completed('Tutoriumsblätter')).toHaveValue('2.5');
  }
  await completed('Tutoriumsblätter').fill('');
  await completed('Tutoriumsblätter').blur();
  await expect(completed('Tutoriumsblätter')).toHaveValue('2.5');
  await expect(page.locator('.task-row, .document-row')).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath('material-counts.png'),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole('button', { name: 'Darstellung', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({
    path: testInfo.outputPath('material-counts-dark.png'),
    fullPage: true,
  });
  if (testInfo.project.name === 'chromium') {
    const initialSize = page.viewportSize()!;
    for (const width of [900, 320]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page
          .locator('.material-counter input')
          .evaluateAll((inputs) =>
            inputs.every((input) => input.getBoundingClientRect().width >= 40),
          ),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    await page.setViewportSize(initialSize);
  }
  await page.reload();
  for (const [index, label] of labels.entries())
    await expect(
      page.getByRole('spinbutton', {
        name: `Insgesamt vorhanden: ${label}`,
        exact: true,
      }),
    ).toHaveValue(String(index + 1));
  for (const [index, label] of labels.entries())
    await expect(completed(label)).toHaveValue(
      String([1, 1, 2, 3, 2.5][index]),
    );
  await expect(page.locator('.task-row, .document-row')).toHaveCount(0);
  await page.locator('.material-progress-editor > summary').click();
  await expect(
    page.getByRole('heading', { name: 'Lernmaterial', exact: true }),
  ).toHaveCount(0);
  await expect(page.locator('.task-row')).toHaveCount(0);
  await completed('Vorlesungen').fill('0');
  await completed('Vorlesungen').blur();
  const savedItems = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('back-on-track:v1:local')!).courses[0]
        .items.length,
  );
  expect(savedItems).toBe(course.items.length);
  await page
    .getByRole('button', { name: 'Einstellungen', exact: true })
    .first()
    .click();
  await page.getByLabel('Sprache').selectOption('en');
  if ((page.viewportSize()?.width ?? 0) > 800) {
    await page.getByRole('button', { name: course.name, exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await page.locator('.course-row').getByRole('link').click();
    await showCourseInfo(page);
  }
  await expect(
    page.getByRole('heading', { name: 'Learning material overview' }),
  ).toBeVisible();
  await expect(page.locator('.material-count-grid dt')).toHaveText([
    'Lectures',
    'Exercises',
    'Exercise sheets',
    'Tutorials',
    'Tutorial sheets',
  ]);
  await expect(
    page.getByRole('spinbutton', {
      name: 'Completed so far: Lectures',
      exact: true,
    }),
  ).toHaveValue('0');
  await page
    .getByRole('button', { name: 'Complete one more: Lectures', exact: true })
    .click();
  await expect(
    page.getByRole('spinbutton', {
      name: 'Completed so far: Lectures',
      exact: true,
    }),
  ).toHaveValue('1');
});

test('completed counts persist in the cloud, retain item weights and stay separate between courses', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  const course = fixtureCourse({ name: 'Analysis' });
  course.categories[0]!.name = 'Vorlesungen';
  course.items = Array.from({ length: 4 }, (_, index) =>
    fixtureItem(course.categories[0]!.id, {
      title: `Vorlesung ${index + 1}`,
      completion: index === 0 ? 1 : index === 1 ? 0.5 : 0,
      weightOverride: index === 1 ? 3 : null,
    }),
  );
  const other = fixtureCourse({ name: 'Programmierparadigmen' });
  const before = structuredClone(course);
  try {
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course, other],
    });
    await connectBrowser(context, backend);
    await openCourse(page, 'Analysis', false);
    const completed = page.getByRole('spinbutton', {
      name: 'Davon erledigt: Vorlesungen',
      exact: true,
    });
    await expect(completed).toHaveValue('1.5');
    await completed.fill('3.25');
    await completed.blur();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ completion: string }>(
              'select completion from learning_items where course_id=$1',
              [course.id],
            )
          ).rows.filter((item) => item.completion === '1').length,
      )
      .toBe(3);
    const saved = (
      await backend.db.query<{
        id: string;
        completion: string;
        weight_override: string | null;
      }>(
        'select id,completion,weight_override from learning_items where course_id=$1 order by id',
        [course.id],
      )
    ).rows;
    for (const item of before.items)
      expect(saved.find((row) => row.id === item.id)!.weight_override).toBe(
        item.weightOverride === null ? null : String(item.weightOverride),
      );
    await page.reload();
    await expect(completed).toHaveValue('3.25');
    await page
      .getByRole('button', {
        name: 'Ein erledigtes Element weniger: Vorlesungen',
        exact: true,
      })
      .click();
    await expect(completed).toHaveValue('2.25');
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Zur Übersicht', exact: true })
      .click();
    await page
      .locator('.course-row')
      .filter({ hasText: 'Programmierparadigmen' })
      .getByRole('link')
      .click();
    await showCourseInfo(page);
    const otherCount = page.getByRole('spinbutton', {
      name: 'Davon erledigt: Weitere Materialien',
      exact: true,
    });
    await expect(otherCount).toHaveValue('0.6');
    await otherCount.fill('1');
    await otherCount.blur();
    await expect(
      page.getByText('In der Cloud gespeichert', { exact: true }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(otherCount).toHaveValue('1');
    await expect(
      page.getByRole('spinbutton', {
        name: 'Davon erledigt: Vorlesungen',
        exact: true,
      }),
    ).toBeDisabled();
    expect(
      (
        await backend.db.query<{ completion: string }>(
          'select completion from learning_items where course_id=$1',
          [course.id],
        )
      ).rows.filter((item) => item.completion === '1'),
    ).toHaveLength(2);
    expect(
      (
        await backend.db.query<{ completion: string }>(
          'select completion from learning_items where course_id=$1',
          [other.id],
        )
      ).rows[0]!.completion,
    ).toBe('1');
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});
