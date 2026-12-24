package app.backontrack;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.provider.Settings;

/** System notifications, made on the phone itself: no Google service is involved. */
final class Notices {
    static final String PATH = "app.backontrack.PATH";
    private static final String NOTICES = "notices";
    static final String RUNNING = "running";
    /** Loud, with the alarm sound; and the quiet question. */
    private static final String ALARM = "alarm";
    private static final String QUESTION = "question";
    private static final int ID = 1;
    private static final int REMINDER = 3;
    private static final int UPDATE = 4;
    private static final long[] SHAKE = {0, 900, 250, 900, 250, 900, 600, 400, 150, 400, 150,
        400, 150, 400, 600, 900, 250, 900, 250, 900, 600, 400, 150, 400, 150, 400, 150, 400};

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
        NotificationChannel alarm = new NotificationChannel(
                ALARM, context.getString(R.string.channel_alarm),
                NotificationManager.IMPORTANCE_HIGH);
        // As an alarm it is also heard when the ringer is silent.
        alarm.setSound(Settings.System.DEFAULT_ALARM_ALERT_URI, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        alarm.enableVibration(true);
        alarm.setVibrationPattern(SHAKE);
        alarm.enableLights(true);
        alarm.setBypassDnd(true);
        manager(context).createNotificationChannel(alarm);
        manager(context).createNotificationChannel(new NotificationChannel(
                QUESTION, context.getString(R.string.channel_question),
                NotificationManager.IMPORTANCE_DEFAULT));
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

    /** Someone waits for an answer. Touching it opens the messenger. */
    static void remind(Context context, String name, boolean loud, long minutes) {
        String waited = minutes < 120
                ? context.getString(R.string.minutes, minutes)
                : context.getString(R.string.hours, minutes / 60);
        String text = context.getString(
                loud ? R.string.remind_text : R.string.question_text, waited);
        Notification.Builder builder = new Notification.Builder(context, loud ? ALARM : QUESTION)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(context.getColor(R.color.brand))
                .setContentTitle(context.getString(
                        loud ? R.string.remind_title : R.string.question_title, name))
                .setContentText(text)
                .setCategory(loud ? Notification.CATEGORY_ALARM : Notification.CATEGORY_REMINDER)
                .setContentIntent(PendingIntent.getActivity(context, 1,
                        Contacts.messenger(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setAutoCancel(true)
                // Android would fold several people into one line without buttons.
                .setGroup("person:" + Reminder.key(name))
                .addAction(action(context, R.string.answered, Events.ANSWERED, name))
                .addAction(action(context, R.string.later, Events.LATER, name));
        // A repeated alarm has to ring again, not only change its text.
        cancelReminder(context, name);
        manager(context).notify(Reminder.key(name), REMINDER, builder.build());
    }

    private static Notification.Action action(Context context, int text, String event, String name) {
        return new Notification.Action.Builder(
                null, context.getString(text), Events.intent(context, event, name)).build();
    }

    static void cancelReminder(Context context, String name) {
        manager(context).cancel(Reminder.key(name), REMINDER);
    }

    static void update(Context context, Intent question) {
        manager(context).notify(UPDATE, new Notification.Builder(context, QUESTION)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(context.getColor(R.color.brand))
                .setContentTitle(context.getString(R.string.update_title))
                .setContentText(context.getString(R.string.update_text))
                .setContentIntent(PendingIntent.getActivity(context, 2, question,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setAutoCancel(true)
                .build());
    }

    static void cancel(Context context, String tag) {
        manager(context).cancel(tag, ID);
    }
}
