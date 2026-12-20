import { test, expect } from '@playwright/test';
import {
  startWorkspaceBackend,
  fixtureAccount,
  secondFixtureAccount,
} from './workspace-backend';
import { connectBrowser, seedWorkspace } from './workspace-browser';
import {
  startFitness,
  advanceFitness,
  applyFitnessRequest,
  emptyWorkspace,
  fitnessSnapshotSchema,
  muscleGroups,
} from '../../packages/domain/src/index';

test('Projects links the same Fitness ledger on two devices and accepts activity from either view', async ({
  browser,
  context,
  page,
}) => {
  const backend = await startWorkspaceBackend();
  const other = await browser.newContext();
  const headers = {
    Authorization: 'Bearer fixture-user',
    'Content-Type': 'application/json',
  };
  try {
    const workspace = emptyWorkspace();
    workspace.preferences.locale = 'en';
    await seedWorkspace(backend, fixtureAccount, workspace);
    const initialized = await fetch(
      backend.origin + '/api/fitness?timeZone=Europe%2FBerlin',
      { headers },
    );
    const state = fitnessSnapshotSchema.parse(await initialized.json()).state!;
    const response = await fetch(backend.origin + '/api/fitness', {
      headers,
      method: 'POST',
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        action: {
          type: 'aerobic',
          date: state.startedOn,
          previous: 0,
          minutes: 30,
        },
      }),
    });
    expect(response.ok).toBe(true);
    await Promise.all([
      connectBrowser(context, backend),
      connectBrowser(other, backend),
    ]);
    const second = await other.newPage();
    await Promise.all([page.goto('/#projects'), second.goto('/#projects')]);
    for (const device of [page, second]) {
      const card = device.getByRole('article', {
        name: 'Fitness',
        exact: true,
      });
      await expect(card).toHaveCount(1);
      await expect(card.locator('.project-progress')).toHaveCount(0);
      await expect(
        card.getByRole('button', { name: 'Abs (Core)', exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole('button', { name: 'Shoulders', exact: true }),
      ).toBeVisible();
      await expect(
        card.getByRole('button', { name: 'Aerobic activity', exact: true }),
      ).toBeVisible();
    }

    const aerobicProcess = page.getByRole('article', {
      name: 'Aerobic activity',
      exact: true,
    });
    await expect(aerobicProcess).toContainText('1.4 days ahead');
    await aerobicProcess.getByRole('button', { name: 'Log activity' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Amount').fill('60');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(aerobicProcess).toContainText('2.8 days ahead');

    await second.getByRole('button', { name: 'Fitness', exact: true }).click();
    await second.evaluate(() => window.dispatchEvent(new Event('focus')));
    const aerobicInput = second.locator('.fitness-aerobic-input input');
    await expect(aerobicInput).toHaveValue('60');
    await aerobicInput.fill('90');
    await aerobicInput.press('Tab');
    await expect(second.getByTestId('fitness-aerobic-days')).toContainText(
      '+4.2',
    );
    await expect(second.locator('.fitness-save-state')).toHaveText(
      'Saved to your account',
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(aerobicProcess).toContainText('4.2 days ahead');

    await context.route('**/api/fitness**', (route) =>
      route.abort('internetdisconnected'),
    );
    await context.setOffline(true);
    await aerobicProcess.getByRole('button', { name: 'Log activity' }).click();
    await dialog.getByLabel('Amount').fill('120');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(aerobicProcess).toContainText('5.6 days ahead');
    const pending = page.getByText('Saved on this device · sync pending', {
      exact: true,
    });
    await expect(pending).toBeVisible();
    await context.setOffline(false);
    await page.reload();
    await expect(aerobicProcess).toContainText('5.6 days ahead');
    await context.unroute('**/api/fitness**');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(pending).toHaveCount(0);
    await expect
      .poll(async () => {
        const snapshot = await fetch(backend.origin + '/api/fitness', {
          headers,
        });
        return fitnessSnapshotSchema.parse(await snapshot.json()).state
          ?.activities[0]?.aerobicMinutes;
      })
      .toBe(120);
    await second.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(aerobicInput).toHaveValue('120');
  } finally {
    await context.setOffline(false);
    await other.close();
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('Fitness shares its balance with the overview and persists activity, targets, sound and opening history', async ({
  page,
  isMobile,
}, info) => {
  await page.clock.setFixedTime(new Date('2026-11-26T12:00:00Z'));
  await page.addInitScript(() => {
    const audio = window.AudioContext;
    if (!audio) return;
    const original = audio.prototype.createOscillator;
    (window as unknown as { fitnessSoundCount: number }).fitnessSoundCount = 0;
    audio.prototype.createOscillator = function () {
      const node = original.call(this),
        start = node.start.bind(node);
      node.start = (...args: Parameters<typeof node.start>) => {
        (window as unknown as { fitnessSoundCount: number })
          .fitnessSoundCount++;
        start(...args);
      };
      return node;
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Fitness', exact: true }).click();
  await expect(page).toHaveURL(/#fitness$/);
  const fitness = page.getByRole('region', { name: 'Fitness', exact: true });
  await expect(fitness.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '0,0 Tage',
  );
  await expect(page.locator('.fitness-muscle-row')).toHaveCount(7);
  const aerobic = fitness.getByRole('spinbutton', {
    name: 'Ausdauerminuten heute',
    exact: true,
  });
  await aerobic.fill('150');
  await aerobic.press('Tab');
  await expect(fitness.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '+2,9 Tage',
  );
  await expect(fitness.locator('.fitness-float')).toBeVisible();
  await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
  const overviewFitness = page.getByRole('region', {
    name: 'Fitness',
    exact: true,
  });
  await expect(overviewFitness.locator('.pace-value')).toHaveText(
    '2,9 Tage voraus',
  );
  await expect(overviewFitness.locator('.pace-value')).toHaveClass(/positive/);
  await expect(overviewFitness.getByRole('spinbutton')).toHaveCount(0);
  await overviewFitness
    .getByRole('link', { name: 'Fitness', exact: true })
    .click();
  await expect(aerobic).toHaveValue('150');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { fitnessSoundCount: number })
            .fitnessSoundCount,
      ),
    )
    .toBe(3);
  const weekly = fitness.getByRole('spinbutton', {
    name: 'Wöchentliches Ausdauerziel (Minuten)',
    exact: true,
  });
  await fitness
    .getByRole('combobox', { name: 'Zieländerungen anwenden auf' })
    .selectOption('tomorrow');
  await weekly.fill('300');
  await weekly.press('Tab');
  await expect(fitness.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '+2,1 Tage',
  );
  await expect(fitness.locator('.fitness-float')).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { fitnessSoundCount: number }).fitnessSoundCount,
    ),
  ).toBe(3);
  const legs = page.locator('.fitness-muscle-row[data-group=legs]');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training erfassen' })
    .first()
    .click();
  await expect(legs.locator('.fitness-check.today')).toHaveCount(1);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { fitnessSoundCount: number })
            .fitnessSoundCount,
      ),
    )
    .toBe(6);
  const reference = fitness.getByRole('spinbutton', {
    name: 'Beine · Referenz pro Training (Minuten)',
    exact: true,
  });
  await reference.fill('30');
  await reference.press('Tab');
  await expect(
    fitness.locator('.fitness-credit-bar[data-date="2026-11-26"]'),
  ).toHaveAttribute('data-minutes', '165');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training entfernen' })
    .click();
  await expect(
    fitness.locator('.fitness-credit-bar[data-date="2026-11-26"]'),
  ).toHaveAttribute('data-minutes', '150');
  await expect(fitness.locator('.fitness-float')).toHaveCount(0);
  await fitness
    .getByRole('checkbox', { name: 'Erfassen Arme', exact: true })
    .click();
  await expect(
    page.locator('.fitness-muscle-row[data-group=arms]'),
  ).toHaveCount(0);
  await fitness
    .getByRole('checkbox', { name: 'Bestätigungston', exact: true })
    .click();
  await expect(
    fitness.getByRole('checkbox', { name: 'Bestätigungston', exact: true }),
  ).not.toBeChecked();
  await aerobic.fill('180');
  await aerobic.press('Enter');
  await expect(
    fitness.locator('.fitness-credit-bar[data-date="2026-11-26"]'),
  ).toHaveAttribute('data-minutes', '180');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { fitnessSoundCount: number }).fitnessSoundCount,
    ),
  ).toBe(6);
  await page.reload();
  await expect(aerobic).toHaveValue('180');
  await expect(
    fitness.getByRole('checkbox', { name: 'Bestätigungston' }),
  ).not.toBeChecked();
  await page.clock.setFixedTime(new Date('2026-11-28T12:00:00Z'));
  await page.reload();
  await expect(aerobic).toHaveValue('0');
  await expect(fitness.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '+0,8 Tage',
  );
  await expect(fitness.locator('.fitness-credit-bar')).toHaveCount(3);
  await expect(
    fitness.locator('.fitness-credit-bar[data-date="2026-11-27"]'),
  ).toHaveAttribute('data-minutes', '0');
  await fitness.getByRole('slider', { name: 'Tag ansehen' }).focus();
  await page.keyboard.press('Home');
  await expect(fitness.locator('.fitness-chart-tooltip')).toContainText(
    '0,0 Tage',
  );
  await page.screenshot({
    path: info.outputPath(`fitness-${isMobile ? 'mobile' : 'desktop'}.png`),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole('button', { name: 'Darstellung', exact: true }).click();
  await page.screenshot({
    path: info.outputPath('fitness-dark.png'),
    fullPage: true,
  });
  await page.clock.setFixedTime(new Date('2027-11-28T12:00:00Z'));
  await page.reload();
  const history = fitness.getByRole('slider', {
    name: 'Durch den gesamten Verlauf navigieren',
  });
  await expect(history).toBeVisible();
  await history.focus();
  await page.keyboard.press('Home');
  await expect(
    fitness.locator('.fitness-credit-bar[data-date="2026-11-26"]'),
  ).toHaveAttribute('data-minutes', '180');
  await page.getByRole('button', { name: 'Übersicht', exact: true }).click();
  await expect(page.locator('.fitness-dashboard')).toHaveCount(0);
  await expect(overviewFitness.locator('.pace-value')).toHaveClass(/negative/);
  const balance = await overviewFitness.locator('.pace-value').textContent();
  await page.reload();
  await expect(overviewFitness.locator('.pace-value')).toHaveText(balance!);
});

test('Fitness checkboxes distinguish previous days, today, one-per-day and fulfilled extra sessions', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-20T12:00:00Z'));
  await page.goto('/#fitness');
  const legs = page.locator('.fitness-muscle-row[data-group=legs]');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training erfassen' })
    .first()
    .click();
  await expect(legs.locator('.fitness-check.today')).toHaveCount(1);
  const unused = legs.getByRole('checkbox', {
    name: 'Heutiges Training erfassen',
  });
  await expect(unused).toHaveAttribute('aria-disabled', 'true');
  await unused.click({ force: true });
  await expect(legs.locator('.fitness-check.today')).toHaveCount(1);
  await page.clock.setFixedTime(new Date('2026-11-23T12:00:00Z'));
  await page.reload();
  await expect(legs.locator('.fitness-check.previous')).toHaveCount(1);
  await expect(legs.getByText('Vor 3 Tagen', { exact: true })).toBeVisible();
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training erfassen' })
    .click();
  await expect(legs.locator('.fitness-check.today')).toHaveCount(1);
  await page.clock.setFixedTime(new Date('2026-11-24T12:00:00Z'));
  await page.reload();
  await expect(legs.locator('.fitness-check.previous')).toHaveCount(2);
  await expect(legs.getByText('Gestern', { exact: true })).toBeVisible();
  await legs.locator('.fitness-extra-today').getByRole('checkbox').click();
  await expect(legs.locator('.fitness-check.today')).toHaveCount(1);
  await expect(page.locator('.fitness-float')).toHaveCount(0);
  await expect(
    page.getByText('Gespeichert · Häufigkeitsziel bereits erfüllt', {
      exact: true,
    }),
  ).toBeVisible();
  await legs.locator('summary').click();
  await expect(legs.locator('.fitness-frequency')).toContainText('3 / 2');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training entfernen' })
    .click();
  await expect(legs.locator('.fitness-check.previous')).toHaveCount(2);
});

test('Fitness cloud saves are idempotent, recover offline edits without effects, and isolate accounts', async ({
  page,
  context,
}) => {
  const backend = await startWorkspaceBackend();
  try {
    await connectBrowser(context, backend);
    await page.goto('/#fitness');
    const fitness = page.getByRole('region', { name: 'Fitness', exact: true }),
      aerobic = fitness.getByRole('spinbutton', {
        name: 'Ausdauerminuten heute',
        exact: true,
      });
    await expect(aerobic).toBeVisible();
    await aerobic.fill('25');
    await aerobic.press('Tab');
    await expect(fitness.locator('.fitness-save-state')).toHaveText(
      'Im Konto gespeichert',
    );
    await expect
      .poll(async () => {
        const s = (
          await backend.db.query<{
            state: { activities: { aerobicMinutes: number }[] };
          }>('select state from fitness_accounts where user_id=$1', [
            fixtureAccount,
          ])
        ).rows[0]?.state;
        return s?.activities[0]?.aerobicMinutes;
      })
      .toBe(25);
    await context.setOffline(true);
    await aerobic.fill('40');
    await aerobic.press('Tab');
    await expect(fitness.locator('.fitness-save-state')).toContainText(
      'Synchronisierung ausstehend',
    );
    // Reload the real application shell while only the Fitness API is unavailable.
    await context.route('**/api/fitness**', (route) =>
      route.abort('internetdisconnected'),
    );
    await context.setOffline(false);
    await page.reload();
    await expect(aerobic).toHaveValue('40');
    await expect(fitness.locator('.fitness-float')).toHaveCount(0);
    await context.unroute('**/api/fitness**');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(fitness.locator('.fitness-save-state')).toHaveText(
      'Im Konto gespeichert',
    );
    await expect(fitness.locator('.fitness-float')).toHaveCount(0);
    const second = await fetch(backend.origin + '/api/fitness', {
      headers: { Authorization: 'Bearer fixture-user-b' },
    });
    expect((await second.json()).state.activities).toEqual([]);
    const other = (
      await backend.db.query(
        'select * from fitness_requests where user_id=$1',
        [secondFixtureAccount],
      )
    ).rows;
    expect(other).toHaveLength(0);
  } finally {
    await context.setOffline(false);
    await context.unrouteAll({ behavior: 'wait' });
    await backend.close();
  }
});

test('Fitness respects reduced motion and validates targets without rewarding settings or removals', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#fitness');
  const field = page.getByRole('spinbutton', {
    name: 'Wöchentliches Ausdauerziel (Minuten)',
    exact: true,
  });
  await field.fill('0');
  await field.press('Tab');
  await expect(page.locator('.fitness-input-error')).toBeVisible();
  await expect(field).toHaveValue('150');
  const legs = page.locator('.fitness-muscle-row[data-group=legs]');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training erfassen' })
    .first()
    .click();
  await expect(page.locator('.fitness-float')).toBeVisible();
  expect(
    await page
      .locator('.fitness-float')
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe('none');
  await legs
    .getByRole('checkbox', { name: 'Heutiges Training entfernen' })
    .click();
  await expect(page.locator('.fitness-float')).toHaveCount(0);
});

test('Fitness corrects the screenshot’s legacy requirement without losing exercise or repeating the correction', async ({
  page,
}, info) => {
  await page.clock.setFixedTime(new Date('2026-11-27T12:00:00Z'));
  let state = startFitness('2026-11-26', 'Europe/Berlin');
  state = applyFitnessRequest(
    state,
    {
      requestId: crypto.randomUUID(),
      action: {
        type: 'settings',
        fields: {
          aerobicWeekly: 120,
          muscles: Object.fromEntries(
            muscleGroups.map((g) => [g, { enabled: g === 'core' }]),
          ),
        },
      },
    },
    '2026-11-26',
  ).state;
  state = applyFitnessRequest(
    state,
    {
      requestId: crypto.randomUUID(),
      action: { type: 'aerobic', date: '2026-11-26', minutes: 29, previous: 0 },
    },
    '2026-11-26',
  ).state;
  state = advanceFitness(state, '2026-11-27');
  state = applyFitnessRequest(
    state,
    {
      requestId: crypto.randomUUID(),
      action: {
        type: 'muscle',
        date: '2026-11-27',
        group: 'core',
        done: true,
        configId: state.configId,
      },
    },
    '2026-11-27',
  ).state;
  await page.goto('/#fitness');
  await expect(page.locator('.fitness-muscle-row')).toHaveCount(7);
  await page.evaluate(async (state) => {
    const path = '/src/fitness-store.ts';
    const { writeFitnessReplica } = await import(path);
    await writeFitnessReplica('local', {
      snapshot: { revision: 50, state },
      pending: [],
    });
  }, state);
  await page.reload();
  const dashboard = page.getByRole('region', { name: 'Fitness', exact: true });
  await expect(dashboard.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '-0,3 Tage',
  );
  await dashboard.locator('.fitness-correction > summary').click();
  await expect(dashboard.getByLabel('Zu korrigierender Tag')).toHaveValue(
    '2026-11-26',
  );
  await expect(dashboard.locator('.fitness-correction')).toContainText(
    '51,429 min',
  );
  await expect(dashboard.locator('.fitness-correction')).toContainText(
    '+1,1 Tage',
  );
  await dashboard
    .getByRole('button', { name: 'Diesen Tag neu berechnen' })
    .click();
  await expect(dashboard.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '+1,1 Tage',
  );
  await expect(
    dashboard.getByRole('button', { name: 'Diesen Tag neu berechnen' }),
  ).toBeDisabled();
  await expect(
    dashboard.locator('.fitness-credit-bar[data-date="2026-11-26"]'),
  ).toHaveAttribute('data-minutes', '29');
  await expect(
    dashboard.locator('.fitness-credit-bar[data-date="2026-11-27"]'),
  ).toHaveAttribute('data-minutes', '15');
  await expect(dashboard.locator('.fitness-float')).toHaveCount(0);
  await expect(dashboard.locator('.fitness-chart-tooltip')).toContainText(
    'Vor ausdrücklicher Neuberechnung',
  );
  await dashboard.locator('.fitness-method > summary').click();
  await expect(dashboard.locator('.fitness-calculation')).toContainText(
    '44 min',
  );
  await expect(dashboard.locator('.fitness-formula')).toContainText(
    '(44 − 21,429) / 21,429 = +1,1 Tage',
  );
  await page.screenshot({
    path: info.outputPath('fitness-requirement-correction.png'),
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.reload();
  await expect(dashboard.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '+1,1 Tage',
  );
  await expect(
    dashboard.locator('.fitness-muscle-row[data-group=core] .today'),
  ).toHaveCount(1);
});

test('Fitness lets target changes recalculate today or retain today’s requirement until tomorrow', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-11-26T12:00:00Z'));
  await page.goto('/#fitness');
  const dashboard = page.getByRole('region', { name: 'Fitness', exact: true });
  const timing = dashboard.getByRole('combobox', {
    name: 'Zieländerungen anwenden auf',
  });
  await expect(timing).toHaveValue('today');
  const target = dashboard.getByRole('spinbutton', {
    name: 'Wöchentliches Ausdauerziel (Minuten)',
    exact: true,
  });
  await target.fill('300');
  await target.press('Tab');
  await expect(target).toHaveValue('300');
  await timing.selectOption('tomorrow');
  await target.fill('150');
  await target.press('Tab');
  await expect(dashboard.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '0,0 Tage',
  );
  await expect(dashboard.locator('.fitness-float')).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2026-11-27T12:00:00Z'));
  await page.reload();
  // Today-only edit charged 300 + 210; tomorrow edit did not rewrite that requirement.
  await expect(dashboard.getByTestId('fitness-overall')).toHaveAttribute(
    'aria-label',
    '-1,4 Tage',
  );
  await dashboard.locator('.fitness-correction > summary').click();
  await expect(dashboard.locator('.fitness-correction')).toContainText(
    '72,857 min',
  );
  await expect(dashboard.locator('.fitness-correction')).toContainText(
    '51,429 min',
  );
});
