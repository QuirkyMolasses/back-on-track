package app.backontrack;

import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.List;

/**
 * One picked person and whether an answer to them is due. Only rules, no
 * Android: tested by apps/android/test/ReminderTest.java.
 *
 * The phone sees messages arrive and be read, but never an answer that was
 * written in the messenger. Opening it counts as one, if the phone may see that. An unread message ends in the loud alarm, which
 * comes back sooner each time, a read one in a quiet question.
 */
final class Reminder {
    enum Action { NONE, ALARM, ASK }

    static final long MINUTE = 60_000L;
    /** The alarm comes back after half the wait, a quarter ... down to this. */
    private static final long SOONEST = 5 * MINUTE;
    /** Time to write after the chat was opened. */
    private static final long WRITING = 10 * MINUTE;
    private static final long SNOOZE = 15 * MINUTE;
    /** Messages remembered, to know those shown again. */
    private static final int KNOWN = 50;
    /** Messages can arrive in another order than they were sent. */
    private static final long LATE = 10 * MINUTE;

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
    /** When that one reached the phone, which can be long after it was sent. */
    long arrived;
    /** When something is due next; 0 for nothing. */
    long next;
    int alarms;
    boolean read;
    /** An alarm rang, and the screen has not asked about it yet. */
    boolean ask;
    /** The latest messages, and those of them not announced yet. */
    final List<Long> known = new ArrayList<>();
    final List<Long> unheard = new ArrayList<>();

    /** Not announced when the chat seemed to be read. */
    private List<Long> silenced = new ArrayList<>();

    Reminder(String name) {
        this.name = name;
    }

    boolean message(long time) {
        return message(time, time);
    }

    /** A message arrived. Messengers show the same one several times. */
    boolean message(long time, long now) {
        if (known.contains(time) || time == lastMessage) {
            // Still shown, so its notification went away without being read.
            if (read && time == lastMessage && time > lastAnswer) unread();
            return false;
        }
        if (time <= lastMessage - LATE) return false;
        lastMessage = Math.max(lastMessage, time);
        known.add(time);
        if (known.size() > KNOWN) known.remove(0);
        unheard.add(time);
        // Further messages do not restart the hour, unless the earlier ones
        // were read: then this is the next turn of the conversation.
        if (since == 0 || read) {
            since = time;
            arrived = now;
            next = time + minutes * MINUTE;
            alarms = 0;
            read = false;
            ask = false;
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
        silenced = new ArrayList<>(unheard);
        unheard.clear();
        // The alarm already rang: leave time to write before asking.
        if (alarms > 0) next = now + WRITING;
    }

    /** Taken back: what was not announced before it was read is again. */
    private void unread() {
        read = false;
        unheard.addAll(silenced);
        silenced.clear();
        if (next == 0) next = since + minutes * MINUTE;
    }

    /** The messenger was opened: what had arrived by then counts as answered. */
    boolean entered(long time) {
        if (since == 0 || time <= arrived) return false;
        answered(time);
        return true;
    }

    void answered(long time) {
        since = 0;
        next = 0;
        alarms = 0;
        read = false;
        ask = false;
        unheard.clear();
        silenced.clear();
        lastAnswer = Math.max(lastAnswer, time);
    }

    void snooze(long now) {
        if (since == 0) return;
        next = now + SNOOZE;
        ask = false;
    }

    /** The user says it is not answered: the alarms go on, also when it was read. */
    void notYet(long now) {
        ask = false;
        if (since == 0) return;
        if (read) {
            read = false;
            next = 0;
        }
        if (next <= now) next = now + gap();
    }

    /** From one alarm to the next. */
    private long gap() {
        return Math.max(SOONEST, (minutes * MINUTE) >> Math.min(alarms, 20));
    }

    /** What to do now, not during study time; moves on to the next time. */
    Action due(long now, long studyUntil, ZoneId zone) {
        if (since == 0 || next == 0 || now < Math.max(next, studyUntil)) return Action.NONE;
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
        next = now + gap();
        ask = true;
        return Action.ALARM;
    }

    /** When the phone has to wake up for this person; 0 for never. */
    long wakeUp(ZoneId zone) {
        return since == 0 || next == 0 ? 0 : awake(next, zone);
    }

    /**
     * When to announce the new messages: at once, but not during quiet hours;
     * 0 for nothing to announce. Study time is up to Contacts.
     */
    long announceAt(long now, ZoneId zone) {
        return !unheard.isEmpty() ? awake(now, zone) : 0;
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
