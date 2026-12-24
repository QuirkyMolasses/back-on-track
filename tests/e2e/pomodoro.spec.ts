import { openPage } from './navigation';
import { test, expect } from '@playwright/test';
import { emptyWorkspace } from '../../packages/domain/src/index';
import { fixtureCourse } from '../helpers';
import { startWorkspaceBackend } from './workspace-backend';
import { connectBrowser } from './workspace-browser';

test('attributes Pomodoro study time on completed-count increases and compares material weights', async ({
  page,
}) => {
  const course = fixtureCourse({
    name: 'Measured course',
    ects: 6,
    categories: [],
    items: [],
    materialPlan: {
      lectures: { total: 20, completed: 3, weight: 2 },
      worksheets: { total: 10, completed: 0, weight: 2 },
    },
  });
  await page.clock.install({ time: new Date('2026-11-22T12:00:00Z') });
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
  await page.goto('/#pomodoro');
  await page
    .getByRole('button', { name: 'Starten / Fortsetzen', exact: true })
    .click();
  // Starting takes a moment; time that passes before it does not count.
  await expect(
    page.locator('main').getByRole('button', { name: 'Anhalten', exact: true }),
  ).toBeVisible();
  await page.clock.fastForward(7 * 60_000);
  await page
    .locator('main')
    .getByRole('button', { name: 'Anhalten', exact: true })
    .click();
  await page.evaluate((id) => {
    location.hash = `#course/${id}`;
  }, course.id);
  const counter = page.locator('.unassigned-study-time');
  await expect(counter).toContainText(/0:07:0\d/);
  const lectures = page.getByRole('spinbutton', {
    name: 'Davon erledigt: Vorlesungen',
  });
  await lectures.fill('2');
  await lectures.press('Enter');
  await expect(counter).toContainText(/0:07:0\d/);
  await lectures.fill('1');
  await lectures.fill('9');
  await lectures.press('Enter');
  await expect(counter).toContainText('0:00:00');
  await page.getByRole('button', { name: 'Pomodoro', exact: true }).click();
  await page
    .getByRole('button', { name: 'Starten / Fortsetzen', exact: true })
    .click();
  // Starting takes a moment; time that passes before it does not count.
  await expect(
    page.locator('main').getByRole('button', { name: 'Anhalten', exact: true }),
  ).toBeVisible();
  await page.clock.fastForward(5 * 60_000);
  await page
    .locator('main')
    .getByRole('button', { name: 'Anhalten', exact: true })
    .click();
  await page.evaluate((id) => {
    location.hash = `#course/${id}`;
  }, course.id);
  await page
    .getByRole('button', {
      name: 'Ein weiteres erledigt: Übungsblätter',
      exact: true,
    })
    .click();
  await expect(counter).toContainText('0:00:00');
  await page.evaluate(() => {
    location.hash = '#statistics';
  });
  await page.reload();
  const effort = page.getByRole('region', { name: 'Lernaufwand und Gewichte' });
  const lecturesRow = effort.getByRole('row', { name: /^Vorlesungen/ });
  await expect(lecturesRow).toContainText(/0:07:0\d/);
  await expect(lecturesRow.getByRole('cell').nth(1)).toHaveText('7');
  await expect(lecturesRow.getByRole('cell').nth(3)).toHaveText('2');
  await expect(lecturesRow.getByRole('cell').nth(4)).not.toHaveText('—');
  await effort.getByText('Messverlauf', { exact: true }).click();
  await expect(effort.locator('details tbody tr')).toHaveCount(2);
});

test('counts actual study time across pause, rewind, navigation and reload, and automatically chimes through 25/5 cycles', async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date('2026-11-22T12:00:00Z') });
  await page.addInitScript(
    (workspace) => {
      if (!localStorage.getItem('back-on-track:v1:local'))
        localStorage.setItem(
          'back-on-track:v1:local',
          JSON.stringify(workspace),
        );
      // A browser that was not asked yet; headless ones refuse by default.
      const asked = window as unknown as { asked: number };
      asked.asked = 0;
      Object.defineProperty(Notification, 'permission', {
        get: () => (asked.asked ? 'denied' : 'default'),
      });
      Notification.requestPermission = async () => {
        asked.asked++;
        return 'denied';
      };
      const original = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        (window as unknown as { chimes: number }).chimes =
          ((window as unknown as { chimes: number }).chimes ?? 0) + 1;
        return original.apply(this, args);
      };
    },
    { ...emptyWorkspace(), courses: [fixtureCourse()] },
  );
  await page.goto('/#pomodoro');
  const main = page.locator('main');
  const remaining = page.getByRole('textbox', { name: 'Verbleibende Zeit' });
  const total = page
    .locator('.pomodoro-totals section')
    .filter({ hasText: 'Lernzeit insgesamt' });
  await expect(remaining).toHaveValue('25:00');
  // Chosen lengths apply to the waiting timer at once and survive a reload;
  // invalid values fall back.
  const studyMinutes = page.getByLabel('Lernzeit (Minuten)');
  const edit = page.getByRole('button', { name: 'Dauer bearbeiten' });
  await expect(studyMinutes).toHaveCount(0);
  await edit.click();
  await studyMinutes.fill('50');
  await studyMinutes.press('Enter');
  await expect(remaining).toHaveValue('50:00');
  await page.reload();
  await expect(remaining).toHaveValue('50:00');
  await edit.click();
  await page.getByLabel('Pause (Minuten)').fill('99');
  await page.getByLabel('Pause (Minuten)').press('Enter');
  await expect(page.getByLabel('Pause (Minuten)')).toHaveValue('5');
  await studyMinutes.fill('25');
  await studyMinutes.press('Enter');
  await expect(remaining).toHaveValue('25:00');
  await edit.click();
  await expect(studyMinutes).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Starten / Fortsetzen', exact: true })
    .click();
  // The very first start asks about notifications, once.
  const question = page.getByRole('dialog');
  await expect(question).toContainText('Benachrichtigungen erlauben?');
  await question.getByRole('button', { name: 'Erlauben und starten' }).click();
  expect(
    await page.evaluate(() => (window as unknown as { asked: number }).asked),
  ).toBe(1);
  await expect(
    main.getByRole('button', { name: 'Anhalten', exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.clock.fastForward(10 * 60_000);
  await expect(total).toContainText('0:10:00');
  await main.getByRole('button', { name: 'Anhalten', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Starten / Fortsetzen', exact: true }),
  ).toBeVisible();
  await page.clock.fastForward(10 * 60_000);
  await expect(total).toContainText('0:10:00');
  await page
    .getByRole('button', { name: 'Starten / Fortsetzen', exact: true })
    .click();
  await remaining.fill('20:00');
  await remaining.blur();
  await expect(remaining).toHaveValue('20:00');
  await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
  await expect(page.locator('.pomodoro-mini')).toContainText('20:00');
  await page.clock.fastForward(20 * 60_000 - 1000);
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: 'Pomodoro', exact: true }).click();
  await expect(total).toContainText('0:30:00');
  // Overtime counts as study time until the phase is ended.
  const phase = page.locator('.pomodoro-clock .eyebrow');
  const overtime = page.getByRole('textbox', { name: 'Überzeit' });
  const endPhase = main.getByRole('button', { name: 'Phase beenden' });
  await expect(phase).toHaveText('Lernzeit vorbei');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { chimes: number }).chimes),
    )
    .toBe(2);
  await page.clock.fastForward(2 * 60_000);
  await expect(overtime).toHaveValue(/^\+02:0\d$/);
  await expect(total).toContainText('0:32:0');
  await page.screenshot({
    path: testInfo.outputPath('pomodoro-overtime.png'),
    fullPage: true,
  });
  await endPhase.click();
  await expect(phase).toHaveText('Pause');
  await expect(remaining).toHaveValue('05:00');
  const studied = await total.innerText();
  await page.clock.fastForward(5 * 60_000 - 1000);
  await page.clock.runFor(1000);
  await expect(phase).toHaveText('Pause vorbei');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { chimes: number }).chimes),
    )
    .toBe(4);
  // Break overtime reminds every minute and adds no study time.
  await page.clock.fastForward(60_000);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { chimes: number }).chimes),
    )
    .toBe(6);
  expect(await total.innerText()).toBe(studied);
  await endPhase.click();
  await expect(phase).toHaveText('Lernzeit');
  await main.getByRole('button', { name: 'Stoppen', exact: true }).click();
  await expect(remaining).toHaveValue('25:00');
  await page.reload();
  await expect(total).toContainText('0:32:0');
  await expect(remaining).toHaveValue('25:00');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath('pomodoro.png'),
    fullPage: true,
  });
});

test('moves ILIAS into settings and shares the account timer with explicit takeover on another device', async ({
  page,
  context,
  browser,
}) => {
  const backend = await startWorkspaceBackend();
  const otherContext = await browser.newContext();
  try {
    await connectBrowser(context, backend);
    await connectBrowser(otherContext, backend);
    await page.goto('/#pomodoro');
    await expect(
      page.getByRole('button', { name: 'ILIAS', exact: true }),
    ).toHaveCount(0);
    await openPage(page, 'Einstellungen');
    const details = page.locator('.ilias-settings');
    await expect(details).not.toHaveAttribute('open', '');
    await details.locator('summary').click();
    await expect(
      page.getByRole('heading', { name: 'ILIAS-Synchronisation', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Pomodoro', exact: true }).click();
    await page
      .getByRole('button', { name: 'Starten / Fortsetzen', exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ owner_device: string }>(
              'select owner_device from pomodoro_accounts',
            )
          ).rows[0]?.owner_device,
      )
      .toBeTruthy();
    const other = await otherContext.newPage();
    await other.goto('/#pomodoro');
    await expect(
      other.getByText('Dein Timer läuft auf einem anderen Gerät.'),
    ).toBeVisible();
    await other
      .getByRole('button', { name: 'Auf diesem Gerät übernehmen', exact: true })
      .click();
    await expect(
      other.getByRole('button', { name: 'Anhalten', exact: true }).last(),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (
            await backend.db.query<{ revision: number }>(
              'select revision from pomodoro_accounts',
            )
          ).rows[0]?.revision,
      )
      .toBeGreaterThan(1);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      page.getByText('Dein Timer läuft auf einem anderen Gerät.'),
    ).toBeVisible();
  } finally {
    await otherContext.close();
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});

test('rebuilds old productivity from original daily inputs and retains study time and correlation', async ({
  page,
  context,
}, testInfo) => {
  const backend = await startWorkspaceBackend();
  try {
    await page.clock.setFixedTime(new Date('2026-01-14T12:00:00Z'));
    await backend.db.query(
      "insert into pomodoro_accounts(user_id,tracking_started_at,productivity_started_at) values($1,'2026-01-01T12:00:00Z','2026-01-10T12:00:00Z')",
      ['00000000-0000-4000-8000-000000000001'],
    );
    for (const [day, minutes, weight] of [
      [10, 30, 2],
      [11, 60, 4],
      [12, 90, 6],
    ]) {
      const date = `2026-01-${day}`;
      const start = Date.parse(`${date}T12:00:00Z`);
      for (let offset = 0; offset < minutes!; offset += 15) {
        await backend.db.query(
          'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,$3,$4)',
          [
            '00000000-0000-4000-8000-000000000001',
            crypto.randomUUID(),
            start + offset * 60_000,
            start + (offset + 15) * 60_000,
          ],
        );
      }
      await backend.db.query(
        "insert into completed_work_events(user_id,request_id,recorded_at,weight,unit) values($1,$2,$3,$4,'ects')",
        [
          '00000000-0000-4000-8000-000000000001',
          crypto.randomUUID(),
          `${date}T18:00:00Z`,
          day === 11 ? 1000000 : weight,
        ],
      );
    }
    const oldStart = Date.parse('2026-01-02T12:00:00Z');
    await backend.db.query(
      "insert into completed_work_events(user_id,request_id,recorded_at,weight) values($1,$2,'2026-01-02T12:00:00Z',1000000)",
      ['00000000-0000-4000-8000-000000000001', crypto.randomUUID()],
    );
    await backend.db.query(
      'insert into study_intervals(user_id,id,started_ms,ended_ms) values($1,$2,$3,$4)',
      [
        '00000000-0000-4000-8000-000000000001',
        crypto.randomUUID(),
        oldStart,
        oldStart + 900000,
      ],
    );
    const source = fixtureCourse({
      ects: 12,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 6, completed: 0, weight: 1000 } },
    });
    for (const [date, completed] of [
      ['2026-01-01', 0],
      ['2026-01-10', 1],
      ['2026-01-11', 3],
      ['2026-01-12', 6],
    ] as const) {
      const recorded = {
        ...source,
        materialPlan: { lectures: { total: 6, completed, weight: 1000 } },
      };
      await backend.db.query(
        'insert into pace_history(user_id,day,captured_at,revision,courses,documents) values($1,$2,$3,1,$4::jsonb,$5::jsonb)',
        [
          '00000000-0000-4000-8000-000000000001',
          date,
          date + 'T18:00:00Z',
          JSON.stringify([recorded]),
          '[]',
        ],
      );
    }
    await connectBrowser(context, backend);
    await page.goto('/#statistics');
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    const row = table
      .getByRole('row')
      .filter({ has: page.locator('time[datetime="2026-01-11"]') });
    await expect(row).toContainText('1:00:00');
    await expect(row.locator('td').nth(3)).toHaveText('4');
    await expect(row.locator('td').nth(4)).toHaveText('4');
    await expect(page.locator('.statistics-study-line')).toHaveAttribute(
      'd',
      /M/,
    );
    const oldRow = table
      .getByRole('row')
      .filter({ has: page.locator('time[datetime="2026-01-02"]') });
    await expect(oldRow).toContainText('0:15:00');
    await expect(oldRow.locator('td').nth(3)).toHaveText('0');
    await expect(oldRow.locator('td').nth(4)).toHaveText('0');
    await expect(
      table.getByRole('columnheader', {
        name: 'Lernfortschritt (ECTS-Äquivalent)',
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator('.study-scatter-point')).toHaveCount(12);
    await expect(
      page
        .locator('.productivity-summary > div')
        .filter({ hasText: 'Korrelation (Pearson r)' }),
    ).toContainText('n = 12');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('study-statistics.png'),
      fullPage: true,
    });
  } finally {
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await backend.close();
  }
});
