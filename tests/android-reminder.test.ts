import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

/** The JDK that also builds the Android app. */
const jdks = join(homedir(), '.jdks');
const home = [
  process.env.JAVA_HOME,
  ...(existsSync(jdks)
    ? readdirSync(jdks).map((name) => join(jdks, name))
    : []),
].find((path) => path && existsSync(join(path, 'bin/javac')));

it.skipIf(!home)(
  'reminds of messages and lights alarms by the rules (Java)',
  () => {
    const out = mkdtempSync(join(tmpdir(), 'back-on-track-reminder-'));
    try {
      execFileSync(join(home!, 'bin/javac'), [
        ...['-d', out, 'apps/android/src/app/backontrack/Reminder.java'],
        'apps/android/src/app/backontrack/Dawn.java',
        'apps/android/test/ReminderTest.java',
      ]);
      expect(
        execFileSync(
          join(home!, 'bin/java'),
          ['-cp', out, 'app.backontrack.ReminderTest'],
          { encoding: 'utf8' },
        ).trim(),
      ).toBe('ok');
    } finally {
      rmSync(out, { recursive: true });
    }
  },
  30_000,
);
