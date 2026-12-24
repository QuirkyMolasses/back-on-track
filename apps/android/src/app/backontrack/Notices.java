package app.backontrack;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** System notifications, made on the phone itself: no Google service is involved. */
final class Notices {
    static final String PATH = "app.backontrack.PATH";
    private static final String NOTICES = "notices";
    static final String RUNNING = "running";
    private static final int ID = 1;

    private Notices() {}

    static NotificationManager manager(Context context) {
        return context.getSystemService(NotificationManager.class);
    }

    static void createChannels(Context context) {
        manager(context).createNotificationChannel(new NotificationChannel(
                NOTICES, context.getString(R.string.channel_notices),
                NotificationManager.IMPORTANCE_HIGH));
        manager(context).createNotificationChannel(new NotificationChannel(
                RUNNING, context.getString(R.string.channel_running),
                NotificationManager.IMPORTANCE_LOW));
    }

    static PendingIntent open(Context context, String path) {
        Intent intent = new Intent(context, MainActivity.class)
                .setAction("open:" + path) // Tells the pending intents apart.
                .putExtra(PATH, path)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    static void show(Context context, String tag, String title, String body, String path) {
        manager(context).notify(tag, ID, new Notification.Builder(context, NOTICES)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(context.getColor(R.color.brand))
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(open(context, path))
                .setAutoCancel(true)
                .build());
    }

    static void cancel(Context context, String tag) {
        manager(context).cancel(tag, ID);
    }
}
