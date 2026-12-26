package app.backontrack;

import java.time.ZoneId;
import java.time.ZonedDateTime;

/** Run by tests/android-reminder.test.ts. */
final class ReminderTest {
    private static final ZoneId BERLIN = ZoneId.of("Europe/Berlin");
    private static final long MIN = Reminder.MINUTE;

    private static long at(int day, int hour, int minute) {
        return ZonedDateTime.of(2026, 12, day, hour, minute, 0, 0, BERLIN)
                .toInstant().toEpochMilli();
    }

    private static void same(Object actual, Object expected) {
        if (!expected.equals(actual))
            throw new AssertionError("expected " + expected + " but was " + actual);
    }

    private static Reminder.Action due(Reminder r, long now) {
        return r.due(now, 0, BERLIN);
    }

    public static void main(String[] none) {
        long noon = at(10, 12, 0);
        Reminder r = new Reminder("Anna");

        // Unread: loud after an hour, then after half of it, a quarter ...,
        // and every five minutes in the end.
        same(r.message(noon), true);
        same(r.message(noon), false); // Shown again.
        r.message(noon + 30 * MIN);
        same(r.wakeUp(BERLIN), noon + 60 * MIN);
        same(due(r, noon + 59 * MIN), Reminder.Action.NONE);
        long ring = noon + 60 * MIN;
        for (long gap : new long[] {30 * MIN, 15 * MIN, 15 * MIN / 2, 5 * MIN, 5 * MIN, 5 * MIN}) {
            same(due(r, ring), Reminder.Action.ALARM);
            same(r.ask, true);
            same(r.wakeUp(BERLIN), ring + gap);
            ring += gap;
        }
        for (int i = 0; i < 40; i++, ring += 5 * MIN) same(due(r, ring), Reminder.Action.ALARM);
        // "Not yet" leaves the next alarm where it is; later moves it once.
        r.notYet(ring - 2 * MIN);
        same(r.ask, false);
        same(r.wakeUp(BERLIN), ring);
        r.snooze(ring - MIN);
        same(due(r, ring + 14 * MIN), Reminder.Action.ALARM);
        same(r.wakeUp(BERLIN), ring + 19 * MIN);

        // Answered: over, until the next message.
        r.answered(ring + 15 * MIN);
        same(r.wakeUp(BERLIN), 0L);
        same(r.ask, false);
        long three = at(10, 18, 0);
        r.message(three);

        // Opening the messenger answers what had reached the phone by then,
        // not what was sent before but arrived after.
        Reminder late = new Reminder("Ben");
        late.message(noon, noon + 10 * MIN);
        same(late.entered(0), false);
        same(late.entered(noon + 5 * MIN), false);
        same(late.wakeUp(BERLIN), noon + 60 * MIN);
        same(late.entered(noon + 11 * MIN), true);
        same(late.wakeUp(BERLIN), 0L);
        same(late.unheard.isEmpty(), true);
        same(late.message(noon, noon + 12 * MIN), false); // Shown again.
        late.message(noon + 20 * MIN, noon + 20 * MIN);
        same(late.entered(noon + 11 * MIN), false);
        same(late.wakeUp(BERLIN), noon + 80 * MIN);

        // Read: one quiet question at the end of the hour.
        r.read(three + 5 * MIN);
        same(due(r, three + 60 * MIN), Reminder.Action.ASK);
        same(due(r, three + 90 * MIN), Reminder.Action.NONE);
        r.snooze(three + 90 * MIN);
        same(due(r, three + 105 * MIN), Reminder.Action.ASK);

        // Read, then a new message: a new hour, loud again.
        r.message(three + 110 * MIN);
        same(due(r, three + 169 * MIN), Reminder.Action.NONE);
        same(due(r, three + 170 * MIN), Reminder.Action.ALARM);
        // Opened after the alarm: ten minutes to write before the question.
        r.read(three + 171 * MIN);
        same(due(r, three + 180 * MIN), Reminder.Action.NONE);
        same(due(r, three + 181 * MIN), Reminder.Action.ASK);
        // Read but not answered, says the user: loud again.
        r.notYet(three + 182 * MIN);
        same(r.wakeUp(BERLIN), three + 212 * MIN);
        same(due(r, three + 212 * MIN), Reminder.Action.ALARM);

        // Quiet hours, over midnight and within a day.
        Reminder night = new Reminder("Ben");
        night.message(at(10, 22, 30));
        same(night.wakeUp(BERLIN), at(11, 8, 0));
        same(due(night, at(10, 23, 30)), Reminder.Action.NONE);
        same(due(night, at(11, 8, 0)), Reminder.Action.ALARM);
        Reminder day = new Reminder("Cem");
        day.quietFrom = 9 * 60;
        day.quietTo = 14 * 60;
        day.message(at(10, 10, 0));
        same(day.wakeUp(BERLIN), at(10, 14, 0));
        Reminder never = new Reminder("Dana");
        never.quietFrom = never.quietTo = 0;
        never.message(at(10, 2, 0));
        same(due(never, at(10, 3, 0)), Reminder.Action.ALARM);

        // Study time holds the alarm back, and its early end lets it out.
        Reminder studies = new Reminder("Hal");
        studies.message(noon);
        long end = noon + 90 * MIN;
        same(studies.due(noon + 60 * MIN, end, BERLIN), Reminder.Action.NONE);
        same(studies.ask, false);
        same(studies.wakeUp(BERLIN), noon + 60 * MIN);
        same(studies.due(noon + 70 * MIN, 0, BERLIN), Reminder.Action.ALARM);
        same(studies.due(noon + 100 * MIN, noon + 120 * MIN, BERLIN), Reminder.Action.NONE);
        same(studies.due(noon + 120 * MIN, noon + 120 * MIN, BERLIN), Reminder.Action.ALARM);
        // Over in the quiet hours: to their end.
        studies.next = at(10, 22, 0);
        same(studies.due(at(10, 23, 30), at(10, 23, 30), BERLIN), Reminder.Action.NONE);
        same(studies.wakeUp(BERLIN), at(11, 8, 0));

        // Reading or snoozing without a waiting message does nothing.
        Reminder idle = new Reminder("Eli");
        idle.read(noon);
        idle.snooze(noon);
        idle.call(noon);
        same(idle.wakeUp(BERLIN), 0L);
        same(idle.lastCall, noon);

        // Announced at once, or when quiet hours are over.
        Reminder news = new Reminder("Fay");
        same(news.announceAt(noon, BERLIN), 0L);
        news.message(noon);
        same(news.announceAt(noon, BERLIN), noon);
        same(news.announceAt(at(10, 23, 15), BERLIN), at(11, 8, 0));
        // Read, answered or already ringing: nothing left to announce.
        news.read(noon + MIN);
        same(news.announceAt(noon + MIN, BERLIN), 0L);
        news.message(noon + 2 * MIN);
        same(news.unheard.size(), 1);
        news.answered(noon + 3 * MIN);
        same(news.unheard.size(), 0);
        news.message(noon + 4 * MIN);
        // The alarm does not swallow what was held back.
        same(due(news, noon + 64 * MIN), Reminder.Action.ALARM);
        same(news.unheard.size(), 1);

        // Every message counts, once, also when they overtake each other.
        Reminder many = new Reminder("Gia");
        many.message(noon);
        many.message(noon + 2 * MIN);
        same(many.message(noon + MIN), true);
        same(many.message(noon + MIN), false);
        same(many.message(noon + 2 * MIN), false);
        same(many.unheard, java.util.List.of(noon, noon + 2 * MIN, noon + MIN));
        same(many.lastMessage, noon + 2 * MIN);
        same(many.message(noon - 60 * MIN), false); // Older than what is known.
        // Signal took its notification away and shows it again: not read.
        many.read(noon + 3 * MIN);
        same(many.unheard.size(), 0);
        many.message(noon + 2 * MIN);
        same(many.read, false);
        same(many.unheard.size(), 3);
        same(due(many, noon + 60 * MIN), Reminder.Action.ALARM);
        // After an answer nothing old comes back.
        many.answered(noon + 61 * MIN);
        many.message(noon + 2 * MIN);
        same(many.unheard.size(), 0);
        same(many.since, 0L);

        same(Reminder.key("\u2068Anna  M\u00fcller\u2069 "), "anna m\u00fcller");

        // The light: morning alarms only, from dim to full.
        Dawn dawn = new Dawn();
        same(dawn.lights(at(10, 7, 0), BERLIN), false); // Off at first.
        dawn.on = true;
        same(dawn.lights(at(10, 3, 59), BERLIN), false);
        same(dawn.lights(at(10, 4, 0), BERLIN), true);
        same(dawn.lights(at(10, 11, 59), BERLIN), true);
        same(dawn.lights(at(10, 12, 0), BERLIN), false);
        dawn.from = 22 * 60;
        dawn.to = 6 * 60;
        same(dawn.lights(at(10, 23, 0), BERLIN), true);
        same(dawn.lights(at(10, 5, 0), BERLIN), true);
        same(dawn.lights(at(10, 7, 0), BERLIN), false);
        dawn.to = dawn.from;
        same(dawn.lights(at(10, 15, 0), BERLIN), true);
        same(Dawn.due(0, noon), false);
        same(Dawn.due(noon, noon - 1), false);
        same(Dawn.due(noon, noon + 900), true);
        same(Dawn.due(noon, noon + 2 * MIN), false);
        same(Dawn.level(0, 60_000, 45), 1);
        same(Dawn.level(30_000, 60_000, 45), 12);
        same(Dawn.level(60_000, 60_000, 45), 45);
        same(Dawn.level(90_000, 60_000, 45), 45);
        same(Dawn.level(0, 60_000, 1), 1);
        for (int before = 1, i = 0; i <= 60; i++) {
            int level = Dawn.level(i * 1000L, 60_000, 45);
            same(level >= before && level - before <= 2, true);
            before = level;
        }
        System.out.println("ok");
    }
}
