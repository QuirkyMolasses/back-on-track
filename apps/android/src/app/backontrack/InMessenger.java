package app.backontrack;

import android.app.AppOpsManager;
import android.app.KeyguardManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.os.PowerManager;
import android.os.Process;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Whether the messenger is on the screen right now: then nothing has to sound.
 * And when it was last opened: then what waited counts as answered.
 * Android tells it only with the user's permission; of other apps nothing is
 * looked at.
 */
final class InMessenger {
    private static final long BACK = 12 * 60 * Reminder.MINUTE;
    /** UsageEvents.Event.ACTIVITY_STOPPED, named since Android 10. */
    private static final int STOPPED = 23;

    /** UsageEvents.Event.KEYGUARD_SHOWN and _HIDDEN, told since Android 9. */
    private static final int LOCKED = 17;
    private static final int UNLOCKED = 18;

    private InMessenger() {}

    @SuppressWarnings("deprecation")
    static boolean allowed(Context context) {
        return context.getSystemService(AppOpsManager.class).checkOpNoThrow(
                AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(),
                context.getPackageName()) == AppOpsManager.MODE_ALLOWED;
    }

    static boolean now(Context context) {
        if (!allowed(context)
                || !context.getSystemService(PowerManager.class).isInteractive()
                || context.getSystemService(KeyguardManager.class).isKeyguardLocked())
            return false;
        long now = System.currentTimeMillis();
        UsageEvents events = context.getSystemService(UsageStatsManager.class)
                .queryEvents(now - BACK, now);
        if (events == null) return false;
        Set<String> open = new HashSet<>();
        UsageEvents.Event event = new UsageEvents.Event();
        while (events.getNextEvent(event)) {
            if (!Arrays.asList(Contacts.MESSENGERS).contains(event.getPackageName())) continue;
            String screen = event.getPackageName() + "/" + event.getClassName();
            int type = event.getEventType();
            if (type == UsageEvents.Event.MOVE_TO_FOREGROUND) open.add(screen);
            else if (type == UsageEvents.Event.MOVE_TO_BACKGROUND || type == STOPPED)
                open.remove(screen);
        }
        return !open.isEmpty();
    }

    /**
     * When it was last opened after `since`; 0 for not at all or not known. A
     * call that shows over the lock screen is not opening it.
     */
    static long entered(Context context, long since) {
        if (!allowed(context)) return 0;
        UsageEvents events = context.getSystemService(UsageStatsManager.class)
                .queryEvents(since, System.currentTimeMillis());
        if (events == null) return 0;
        long entered = 0;
        boolean told = false;
        boolean locked = false;
        boolean open = false;
        UsageEvents.Event event = new UsageEvents.Event();
        while (events.getNextEvent(event)) {
            int type = event.getEventType();
            if (type == LOCKED || type == UNLOCKED) {
                // The first word is that it is unlocked: until then it was not.
                if (type == UNLOCKED && !told) entered = 0;
                told = true;
                locked = type == LOCKED;
                if (!locked && open) entered = event.getTimeStamp();
            } else if (Arrays.asList(Contacts.MESSENGERS).contains(event.getPackageName())) {
                if (type == UsageEvents.Event.MOVE_TO_FOREGROUND) {
                    open = true;
                    if (!locked) entered = event.getTimeStamp();
                } else if (type == UsageEvents.Event.MOVE_TO_BACKGROUND || type == STOPPED)
                    open = false;
            }
        }
        if (!told && context.getSystemService(KeyguardManager.class).isKeyguardLocked()) return 0;
        return entered;
    }
}
