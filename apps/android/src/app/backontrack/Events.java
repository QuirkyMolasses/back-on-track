package app.backontrack;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

/** Alarms, the buttons of reminders and of the light, restarts of the phone and updates. */
public final class Events extends BroadcastReceiver {
    static final String WAKE = "app.backontrack.WAKE";
    static final String ANSWERED = "app.backontrack.ANSWERED";
    static final String LATER = "app.backontrack.LATER";

    static final String LIGHT = "app.backontrack.LIGHT";
    static final String LIGHT_OFF = "app.backontrack.LIGHT_OFF";

    static PendingIntent intent(Context context, String action, String name) {
        return PendingIntent.getBroadcast(context, 0,
                new Intent(context, Events.class).setAction(action)
                        .setData(Uri.fromParts("person", name, null)),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        String name = intent.getData() == null ? "" : intent.getData().getSchemeSpecificPart();
        long now = System.currentTimeMillis();
        if (ANSWERED.equals(action)) Contacts.change(context, name, person -> person.answered(now));
        else if (LATER.equals(action)) {
            Contacts.change(context, name, person -> person.snooze(now));
            Notices.cancelReminder(context, name);
        } else if (LIGHT.equals(action)) {
            Notices.createChannels(context);
            WakeLight.alarm(context);
        } else if (LIGHT_OFF.equals(action)) WakeLight.stop(context);
        else if (AlarmManager.ACTION_NEXT_ALARM_CLOCK_CHANGED.equals(action))
            WakeLight.plan(context);
        else {
            // The alarm, a restart of the phone or an update of the app:
            // Android forgets alarms on the last two.
            Notices.createChannels(context);
            Updater.plan(context);
            SignalListener.reconnect(context);
            Contacts.remind(context);
            WakeLight.plan(context);
        }
    }
}
