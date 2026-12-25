package app.backontrack;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import java.util.HashMap;
import java.util.Map;

/** System notifications, made on the phone itself: no Google service is involved. */
final class Notices {
    static final String PATH = "app.backontrack.PATH";
    private static final String NOTICES = "notices";
    static final String RUNNING = "running";
    /** Loud, with the alarm sound; and the quiet question. */
    private static final String ALARM = "alarm";
    private static final String QUESTION = "question";
    /** What stays of an alarm that has finished ringing. */
    private static final String RANG = "rang";
    /** Heard on a muted phone too. Android never changes the sound of a channel: a new one needs a new name. */
    private static final String MESSAGES = "messages-heard";
    private static final int ID = 1;
    private static final int REMINDER = 3;
    private static final int UPDATE = 4;
    private static final int MESSAGE = 5;
    private static final long[] SHAKE = {0, 900, 250, 900, 250, 900, 600, 400, 150, 400, 150,
        400, 150, 400, 600, 900, 250, 900, 250, 900, 600, 400, 150, 400, 150, 400, 150, 400};

    /** Ends the ringing, by the key of the person. */
    private static final Map<String, Ringing> ringing = new HashMap<>();
    private static final Handler main = new Handler(Looper.getMainLooper());

    private record Ringing(Runnable stop, PowerManager.WakeLock awake) {}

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
        manager(context).createNotificationChannel(new NotificationChannel(
                RANG, context.getString(R.string.channel_rang),
                NotificationManager.IMPORTANCE_LOW));
        manager(context).deleteNotificationChannel("messages"); // Version 1.3, silent when muted.
        NotificationChannel messages = new NotificationChannel(
                MESSAGES, context.getString(R.string.channel_messages),
                NotificationManager.IMPORTANCE_HIGH);
        // The usual short sound, but at the volume of alarms. With "no sound"
        // chosen on the phone there is none to play, so any other one is taken.
        boolean none = RingtoneManager.getActualDefaultRingtoneUri(
                context, RingtoneManager.TYPE_NOTIFICATION) == null;
        messages.setSound(none ? RingtoneManager.getValidRingtoneUri(context)
                : Settings.System.DEFAULT_NOTIFICATION_URI, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
        messages.enableVibration(true);
        messages.setVibrationPattern(new long[] {0, 300, 150, 300});
        messages.setBypassDnd(true);
        manager(context).createNotificationChannel(messages);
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

    private static PendingIntent messenger(Context context) {
        return PendingIntent.getActivity(context, 1,
                Contacts.messenger(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** A picked person wrote at this time. */
    static void message(Context context, String name, long time) {
        String key = Reminder.key(name);
        manager(context).notify(key, MESSAGE, new Notification.Builder(context, MESSAGES)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(context.getColor(R.color.brand))
                .setContentTitle(context.getString(R.string.message_title, name))
                .setContentText(context.getString(R.string.message_text))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setWhen(time)
                .setShowWhen(true)
                .setContentIntent(messenger(context))
                .setAutoCancel(true)
                .setGroup("message:" + key)
                .addAction(action(context, R.string.answered, Events.ANSWERED, name))
                .build());
    }

    static void cancelMessage(Context context, String name) {
        manager(context).cancel(Reminder.key(name), MESSAGE);
    }

    /** Someone waits for an answer. Touching it opens the messenger. */
    static void remind(Context context, String name, boolean loud, long minutes,
            int seconds) {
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
                .setContentIntent(messenger(context))
                .setAutoCancel(true)
                // Android would fold several people into one line without buttons.
                .setGroup("person:" + Reminder.key(name))
                .addAction(action(context, R.string.answered, Events.ANSWERED, name))
                .addAction(action(context, R.string.later, Events.LATER, name));
        // A repeated alarm has to ring again, not only change its text.
        cancelReminder(context, name);
        if (loud) ring(context.getApplicationContext(), Reminder.key(name), builder, seconds);
        else manager(context).notify(Reminder.key(name), REMINDER, builder.build());
    }

    /** Repeats sound and vibration for this long; then the notification stays, silent. */
    private static synchronized void ring(
            Context context, String key, Notification.Builder builder, int seconds) {
        // Should the app be ended meanwhile, Android itself ends the ringing.
        Notification alarm = builder.setTimeoutAfter((seconds + 5) * 1000L).build();
        alarm.flags |= Notification.FLAG_INSISTENT;
        // The timer stands still while the processor sleeps.
        PowerManager.WakeLock awake = context.getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "backontrack:alarm");
        awake.acquire((seconds + 5) * 1000L);
        Runnable stop = () -> {
            synchronized (Notices.class) {
                ringing.remove(key);
                // Touched or swiped away while it rang: it does not come back.
                boolean shown = false;
                for (StatusBarNotification other : manager(context).getActiveNotifications())
                    shown |= other.getId() == REMINDER && key.equals(other.getTag());
                if (shown) {
                    manager(context).cancel(key, REMINDER);
                    manager(context).notify(key, REMINDER,
                            builder.setChannelId(RANG).setTimeoutAfter(0).build());
                }
            }
            if (awake.isHeld()) awake.release();
        };
        ringing.put(key, new Ringing(stop, awake));
        manager(context).notify(key, REMINDER, alarm);
        main.postDelayed(stop, seconds * 1000L);
    }

    private static Notification.Action action(Context context, int text, String event, String name) {
        return new Notification.Action.Builder(
                null, context.getString(text), Events.intent(context, event, name)).build();
    }

    static synchronized void cancelReminder(Context context, String name) {
        Ringing alarm = ringing.remove(Reminder.key(name));
        if (alarm != null) {
            main.removeCallbacks(alarm.stop());
            if (alarm.awake().isHeld()) alarm.awake().release();
        }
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
