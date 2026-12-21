import { test, expect } from '@playwright/test';
import {
  todayInBerlin,
  addDays,
  emptyWorkspace,
} from '../../packages/domain/src/index';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import { startWorkspaceBackend, fixtureAccount } from './workspace-backend';
import { fixtureCourse } from '../helpers';

test('adds colored habit calendars, preserves streaks during vacations and restores stored checkmarks', async ({
  page,
  isMobile,
}, testInfo) => {
  await page.clock.setFixedTime(new Date('2026-11-22T12:00:00Z'));
  await page.goto('/');
  await page.getByRole('button', { name: 'Gewohnheiten', exact: true }).click();
  await expect(page).toHaveURL(/#habits$/);
  await page
    .getByRole('button', { name: 'Gewohnheit hinzufügen', exact: true })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name der Gewohnheit').fill('Reading');
  await dialog.getByLabel('Kalenderfarbe').selectOption('amber');
  await dialog.getByLabel('Erster Tag').fill('2026-11-20');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  const card = page.getByRole('article', { name: 'Reading', exact: true });
  const calendar = card.locator('.habit-calendar');
  const expand = card.getByRole('button', { name: 'Reading', exact: true });
  const heading = page.getByRole('heading', {
    name: 'Gewohnheiten',
    exact: true,
  });
  await heading.click();
  await expect(calendar).toBeHidden();
  if (isMobile) {
    // Touch has an explicit toggle and completing today does not reveal the calendar.
    await card
      .getByRole('button', { name: 'Heute abhaken', exact: true })
      .tap();
    await expect(calendar).toBeHidden();
    await card
      .getByRole('button', { name: 'Heute erledigt', exact: true })
      .tap();
    await expand.tap();
    await expect(calendar).toBeVisible();
    await expand.tap();
    await expect(calendar).toBeHidden();
  } else {
    await card.hover();
    await expect(calendar).toBeVisible();
    await expect(expand).toHaveAttribute('aria-expanded', 'true');
    await heading.click();
    await expect(calendar).toBeHidden();
    // Calendar history remains reachable and dismissible without a mouse.
    await expand.focus();
    await expand.press('Enter');
    await expect(calendar).toBeVisible();
    await expect(card.locator('[data-date="2026-11-20"]')).toBeVisible();
    await card.locator('[data-date="2026-11-20"]').focus();
    await page.mouse.move(0, 0);
    await expect(calendar).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calendar).toBeHidden();
    await expect(expand).toBeFocused();
  }
  await page.screenshot({
    path: testInfo.outputPath('habits-compact.png'),
    fullPage: true,
  });
  if (isMobile) await expand.tap();
  else await card.hover();
  for (const date of ['2026-11-20', '2026-11-21']) {
    await card.locator(`[data-date="${date}"]`).click();
    await expect(card.locator(`[data-date="${date}"]`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '2 Tage',
  );
  await page.getByRole('button', { name: 'Urlaubstage', exact: true }).click();
  const vacations = page.getByRole('group', {
    name: 'Kalender für Urlaubstage',
    exact: true,
  });
  await vacations.locator('[data-date="2026-11-22"]').click();
  await expect(vacations.locator('[data-date="2026-11-22"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await vacations.locator('[data-date="2026-11-23"]').click();
  await expect(
    card.getByRole('button', { name: 'Serie eingefroren', exact: true }),
  ).toBeDisabled();
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '2 Tage',
  );
  // Marking an already completed day as vacation never deletes its stored checkmark.
  await vacations.locator('[data-date="2026-11-21"]').click();
  await expect(card.locator('[data-date="2026-11-21"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '1 Tage',
  );
  await vacations.locator('[data-date="2026-11-21"]').click();
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '2 Tage',
  );
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Gewohnheiten', exact: true }),
  ).toBeVisible();
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '2 Tage',
  );
  await page.clock.setFixedTime(new Date('2026-11-24T12:00:00Z'));
  await page.reload();
  const markToday = card.getByRole('button', {
    name: 'Heute abhaken',
    exact: true,
  });
  if (isMobile) await markToday.tap();
  else await markToday.click();
  await expect(card.locator('.habit-current-streak strong')).toHaveText(
    '3 Tage',
  );
  await expect(card.locator('[data-date="2026-11-25"]')).toBeDisabled();
  if (isMobile) await expand.tap();
  else await card.hover();
  await card
    .getByRole('button', {
      name: 'Gewohnheit bearbeiten: Reading',
      exact: true,
    })
    .click();
  await dialog.getByLabel('Name der Gewohnheit').fill('Read daily');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(
    page.getByRole('article', { name: 'Read daily', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('habits.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Darstellung', exact: true }).click();
  await page.screenshot({
    path: testInfo.outputPath('habits-dark.png'),
    fullPage: true,
  });
});

test('hides opted-in habits using the overview program, keeps them editable and restores them when on track', async ({
  page,
  context,
  isMobile,
}) => {
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  try {
    const course = fixtureCourse({
      name: 'Exam course',
      startDate: addDays(today, -10),
      examDate: addDays(today, 10),
      ects: 6,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 10, completed: 6, weight: 1 } },
    });
    await seedWorkspace(backend, fixtureAccount, {
      ...emptyWorkspace(),
      courses: [course],
    });
    await connectBrowser(context, backend);
    await page.goto('/');
    await expect(page.locator('.overview-total .pace-value')).toHaveClass(
      /negative/,
    );
    await page
      .getByRole('button', { name: 'Gewohnheiten', exact: true })
      .click();
    for (const [name, hide] of [
      ['Read', false],
      ['Yoga', true],
    ] as const) {
      await page
        .getByRole('button', { name: 'Gewohnheit hinzufügen', exact: true })
        .click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name der Gewohnheit').fill(name);
      await dialog
        .getByRole('checkbox', {
          name: 'Bei Rückstand ausblenden',
          exact: true,
        })
        .setChecked(hide);
      await dialog
        .getByRole('button', { name: 'Speichern', exact: true })
        .click();
    }
    const hidden = page.locator('.habits-hidden');
    await expect(hidden.locator('summary')).toContainText('1');
    await expect(
      page.getByRole('article', { name: 'Read', exact: true }),
    ).toBeVisible();
    const yoga = page.getByRole('article', { name: 'Yoga', exact: true });
    await expect(yoga).toBeHidden();
    await hidden.locator('summary').click();
    await expect(yoga).toBeVisible();
    await expect(
      yoga.getByRole('button', { name: 'Serie eingefroren', exact: true }),
    ).toBeDisabled();
    if (isMobile) {
      const toggle = yoga.getByRole('button', { name: 'Yoga', exact: true });
      if ((await toggle.getAttribute('aria-expanded')) !== 'true')
        await toggle.tap();
    } else await yoga.hover();
    await yoga
      .getByRole('button', { name: 'Gewohnheit bearbeiten: Yoga', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('checkbox', { name: 'Bei Rückstand ausblenden', exact: true })
      .uncheck();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Speichern', exact: true })
      .click();
    await expect(hidden).toHaveCount(0);
    await expect(
      yoga.getByRole('button', { name: 'Heute abhaken', exact: true }),
    ).toBeEnabled();
    if (isMobile) {
      const toggle = yoga.getByRole('button', { name: 'Yoga', exact: true });
      if ((await toggle.getAttribute('aria-expanded')) !== 'true')
        await toggle.tap();
    } else await yoga.hover();
    await yoga
      .getByRole('button', { name: 'Gewohnheit bearbeiten: Yoga', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('checkbox', { name: 'Bei Rückstand ausblenden', exact: true })
      .check();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Speichern', exact: true })
      .click();
    await expect(yoga).toBeHidden();
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    const overviewHabits = page.getByRole('region', {
      name: /^Offene Gewohnheiten heute/,
    });
    await expect(overviewHabits.getByRole('listitem')).toHaveCount(1);
    await expect(overviewHabits.getByRole('listitem')).toContainText('Read');
    await expect(overviewHabits.getByText('Yoga', { exact: true })).toHaveCount(
      0,
    );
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
    await expect(page.locator('.overview-total .pace-value')).toHaveClass(
      /positive/,
    );
    await expect(overviewHabits.getByRole('listitem')).toHaveCount(2);
    await expect(
      overviewHabits.getByText('Yoga', { exact: true }),
    ).toBeVisible();
    await overviewHabits
      .getByRole('button', { name: 'Heute abhaken: Read', exact: true })
      .click();
    await expect(
      overviewHabits.getByRole('button', {
        name: 'Heute erledigt: Read',
        exact: true,
      }),
    ).toBeDisabled();
    await expect(
      overviewHabits.locator('.is-completing .overview-habit-check'),
    ).toBeVisible();
    await expect(overviewHabits.getByRole('listitem')).toHaveCount(1);
    await expect(overviewHabits.getByText('Read', { exact: true })).toHaveCount(
      0,
    );
    await expect
      .poll(
        async () =>
          (
            await backend.db.query(
              'select c.* from habit_completions c join habits h on h.id=c.habit_id where h.user_id=$1 and h.name=$2 and c.day=$3',
              [fixtureAccount, 'Read', today],
            )
          ).rows.length,
      )
      .toBe(1);
    await page
      .getByRole('button', { name: 'Gewohnheiten', exact: true })
      .click();
    await expect(hidden).toHaveCount(0);
    await expect(yoga).toBeVisible();
    await expect(
      yoga.getByRole('button', { name: 'Heute abhaken', exact: true }),
    ).toBeEnabled();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{
              exam_program: { option: string; customDays: number };
            }>('select exam_program from habit_accounts where user_id=$1', [
              fixtureAccount,
            ])
          ).rows[0]?.exam_program,
      )
      .toEqual({ option: 'days-each', customDays: 0 });
    await page.reload();
    await expect(yoga).toBeVisible();
    await expect(
      page
        .getByRole('article', { name: 'Read', exact: true })
        .getByRole('button', { name: 'Heute erledigt', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Statistik', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Puffer vergleichen', exact: true })
      .selectOption('days-first');
    await page
      .getByRole('spinbutton', { name: 'Puffertage', exact: true })
      .fill('14');
    await page
      .getByRole('button', { name: 'Gewohnheiten', exact: true })
      .click();
    await expect(yoga).toBeVisible();
    await expect(hidden).toHaveCount(0);
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    await page
      .locator('.overview-total')
      .getByRole('button', { name: 'Bearbeiten' })
      .click();
    await expect(
      page.getByRole('spinbutton', { name: 'Puffertage', exact: true }),
    ).toHaveValue('0');
  } finally {
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('saves habits and vacation ranges to the cloud, retries offline edits and isolates accounts', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  const today = todayInBerlin();
  try {
    await connectBrowser(context, backend);
    await page.goto('/#habits');
    const add = page.getByRole('button', {
      name: 'Gewohnheit hinzufügen',
      exact: true,
    });
    await expect(add).toBeEnabled();
    await add.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name der Gewohnheit').fill('Walk');
    await dialog
      .getByRole('button', { name: 'Speichern', exact: true })
      .click();
    const card = page.getByRole('article', { name: 'Walk', exact: true });
    await card
      .getByRole('button', { name: 'Heute abhaken', exact: true })
      .click();
    const status = page.locator('.habits-toolbar [role=status]');
    await expect(status).toHaveText('In der Cloud gespeichert');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query(
              'select * from habit_completions where user_id=$1',
              [fixtureAccount],
            )
          ).rows.length,
      )
      .toBe(1);
    await context.setOffline(true);
    await card
      .getByRole('button', { name: 'Heute erledigt', exact: true })
      .click();
    await expect(
      card.getByRole('button', { name: 'Heute abhaken', exact: true }),
    ).toBeVisible();
    await add.click();
    await dialog.getByLabel('Name der Gewohnheit').fill('Journal');
    await dialog
      .getByRole('button', { name: 'Speichern', exact: true })
      .click();
    await expect(
      page.getByRole('article', { name: 'Journal', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Urlaubstage', exact: true })
      .click();
    const range = page.locator('.habit-vacation-range');
    await range.locator('summary').click();
    await range.getByLabel('Von', { exact: true }).fill(today);
    await range.getByLabel('Bis', { exact: true }).fill(addDays(today, 2));
    await range.getByRole('button', { name: 'Zeitraum anwenden' }).click();
    await expect(
      page.getByText('Serien heute eingefroren', { exact: true }),
    ).toBeVisible();
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(status).toHaveText('In der Cloud gespeichert');
    await expect
      .poll(
        async () =>
          (
            await backend.db.query(
              'select * from habit_vacations where user_id=$1',
              [fixtureAccount],
            )
          ).rows.length,
      )
      .toBe(3);
    await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
    await expect(page.locator('.overview-habits')).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Gewohnheiten', exact: true })
      .click();
    await page.reload();
    await expect(
      page.getByRole('article', { name: 'Walk', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('article', { name: 'Journal', exact: true }),
    ).toBeVisible();
    expect(
      (
        await backend.db.query(
          'select * from habit_completions where user_id=$1',
          [fixtureAccount],
        )
      ).rows,
    ).toHaveLength(0);
    const second = await fetch(backend.origin + '/api/habits', {
      headers: { Authorization: 'Bearer fixture-user-b' },
    });
    expect((await second.json()).habits).toEqual([]);
  } finally {
    await context.setOffline(false);
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});
