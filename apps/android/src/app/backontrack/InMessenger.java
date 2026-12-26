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
 * Android tells it only with the user's permission; of other apps nothing is
 * looked at.
 */
final class InMessenger {
    private static final long BACK = 12 * 60 * Reminder.MINUTE;
    /** UsageEvents.Event.ACTIVITY_STOPPED, named since Android 10. */
    private static final int STOPPED = 23;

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
}
