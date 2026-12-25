package app.backontrack;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/**
 * One picked person and whether an answer to them is due. Only rules, no
 * Android: tested by apps/android/test/ReminderTest.java.
 *
 * The phone sees messages arrive and be read, but never an answer that was
 * written in the messenger. An unread message ends in the loud alarm, a read
 * one in a quiet question.
 */
final class Reminder {
    enum Action { NONE, ALARM, ASK }

    static final long MINUTE = 60_000L;
    private static final long REPEAT = 10 * MINUTE;
    private static final long SNOOZE = 15 * MINUTE;
    private static final int REPEATS = 3;

    final String name;
    int minutes = 60;
    /** How long an alarm rings, unless it is touched earlier. */
    int seconds = 30;
    /** Minutes of the day; equal values mean no quiet hours. */
    int quietFrom = 23 * 60;
    int quietTo = 8 * 60;
    /** Times in milliseconds, 0 for never. */
    long lastMessage;
    long lastCall;
    long lastAnswer;
    /** The first message that waits for an answer; 0 if none does. */
    long since;
    /** When something is due next; 0 for nothing. */
    long next;
    int alarms;
    boolean read;
    /** The latest message was not announced yet. */
    boolean unheard;

    Reminder(String name) {
        this.name = name;
    }

    /** A message arrived. Messengers show the same one several times. */
    boolean message(long time) {
        if (time <= lastMessage) return false;
        lastMessage = time;
        unheard = true;
        // Further messages do not restart the hour, unless the earlier ones
        // were read: then this is the next turn of the conversation.
        if (since == 0 || read) {
            since = time;
            next = time + minutes * MINUTE;
            alarms = 0;
            read = false;
        }
        return true;
    }

    void call(long time) {
        lastCall = Math.max(lastCall, time);
    }

    /** The chat was opened, here or on a linked computer. */
    void read(long now) {
        if (since == 0 || read) return;
        read = true;
        unheard = false;
        // The alarm already rang: leave time to write before asking.
        if (alarms > 0) next = now + REPEAT;
    }

    void answered(long time) {
        since = 0;
        next = 0;
        alarms = 0;
        read = false;
        unheard = false;
        lastAnswer = Math.max(lastAnswer, time);
    }

    void snooze(long now) {
        if (since == 0) return;
        next = now + SNOOZE;
        alarms = 0;
    }

    /** What to do now; moves on to the next time. */
    Action due(long now, ZoneId zone) {
        if (since == 0 || next == 0 || now < next) return Action.NONE;
        long awake = awake(now, zone);
        if (awake > now) {
            next = awake;
            return Action.NONE;
        }
        if (read) {
            next = 0; // Asked once.
            return Action.ASK;
        }
        alarms++;
        unheard = false; // The alarm says it.
        next = alarms <= REPEATS ? now + REPEAT : 0;
        return Action.ALARM;
    }

    /** When the phone has to wake up for this person; 0 for never. */
    long wakeUp(ZoneId zone) {
        return since == 0 || next == 0 ? 0 : awake(next, zone);
    }

    /**
     * When to announce the latest message: at once, but not during study time
     * or quiet hours; 0 for nothing to announce.
     */
    long announceAt(long now, long studyUntil, ZoneId zone) {
        return unheard ? awake(Math.max(now, studyUntil), zone) : 0;
    }

    /** `time`, or the end of the quiet hours it falls into. */
    private long awake(long time, ZoneId zone) {
        ZonedDateTime at = Instant.ofEpochMilli(time).atZone(zone);
        int minute = at.getHour() * 60 + at.getMinute();
        boolean quiet = quietFrom < quietTo
                ? minute >= quietFrom && minute < quietTo
                : quietFrom > quietTo && (minute >= quietFrom || minute < quietTo);
        if (!quiet) return time;
        ZonedDateTime end = at.with(LocalTime.of(quietTo / 60, quietTo % 60));
        if (!end.isAfter(at)) end = end.plusDays(1);
        return end.toInstant().toEpochMilli();
    }

    /** Names compare without case, spaces around them and invisible marks. */
    static String key(CharSequence name) {
        return name == null ? "" : name.toString()
                .replaceAll("[\\p{Cf}\\p{Cc}]", "").trim().replaceAll("\\s+", " ")
                .toLowerCase(java.util.Locale.ROOT);
    }
}
