package app.backontrack;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;

/** Alarms, the buttons of reminders, restarts of the phone and updates. */
public final class Events extends BroadcastReceiver {
    static final String WAKE = "app.backontrack.WAKE";
    static final String ANSWERED = "app.backontrack.ANSWERED";
    static final String LATER = "app.backontrack.LATER";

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
        } else {
            // The alarm, a restart of the phone or an update of the app:
            // Android forgets alarms on the last two.
            Notices.createChannels(context);
            Updater.plan(context);
            Contacts.remind(context);
        }
    }
}
