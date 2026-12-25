package app.backontrack;

import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/** When the light goes with an alarm, and how bright. Only rules, no Android. */
final class Dawn {
    /** An alarm this long ago is over: the phone was off, for example. */
    private static final long LATE = 60_000L;

    boolean on;
    /** Until the light is at its brightest. */
    int seconds = 120;
    /** Minutes of the day, the morning; equal values mean the whole day. */
    int from = 4 * 60;
    int to = 12 * 60;

    /** Whether an alarm at this time gets the light. */
    boolean lights(long time, ZoneId zone) {
        if (!on) return false;
        ZonedDateTime at = Instant.ofEpochMilli(time).atZone(zone);
        int minute = at.getHour() * 60 + at.getMinute();
        if (from == to) return true;
        return from < to ? minute >= from && minute < to : minute >= from || minute < to;
    }

    /** The planned alarm rings now, or did a moment ago. */
    static boolean due(long planned, long now) {
        return planned > 0 && now >= planned && now < planned + LATE;
    }

    /**
     * Brightness from 1 to `levels`. The eye notices small steps in the dark
     * most, so the light grows slowly at first.
     */
    static int level(long elapsed, long rise, int levels) {
        if (elapsed >= rise) return levels;
        double part = Math.max(0, elapsed) / (double) rise;
        return Math.max(1, (int) Math.ceil(levels * part * part));
    }
}
