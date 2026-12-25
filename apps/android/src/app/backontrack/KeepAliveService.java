package app.backontrack;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Runs while the page has something to finish: a Pomodoro phase or an answer.
 * Without it Android freezes the app soon after the screen is off, and phase
 * ends, overtime and answers would stop. It ends with the work.
 */
public final class KeepAliveService extends Service {
    private static final int ID = 2;
    /** Longer than any phase with its overtime; the page renews it. */
    private static final long LIMIT_MS = 4 * 60 * 60_000L;
    private static final String TITLE = "title";
    private static final String BODY = "body";
    private static final String PATH = "path";
    private static final String TIME = "time";
    private static KeepAliveService running;
    /** Asked for, but not up yet: stopping it now would crash the app. */
    private static boolean starting;
    private static boolean unwanted;
    private PowerManager.WakeLock lock;

    /** `time` is the end of a countdown, or the start of a count up; 0 for none. */
    static void start(Context context, String title, String body, String path, long time) {
        Intent intent = new Intent(context, KeepAliveService.class)
                .putExtra(TITLE, title).putExtra(BODY, body)
                .putExtra(PATH, path).putExtra(TIME, time);
        unwanted = false;
        if (running != null) {
            running.update(intent);
            return;
        }
        try {
            context.startForegroundService(intent);
            starting = true;
        } catch (IllegalStateException refused) {
            // Started from the background: Android allows it only in front.
        }
    }

    static boolean running() {
        return running != null || starting;
    }

    static void stop(Context context) {
        if (starting) unwanted = true;
        else context.stopService(new Intent(context, KeepAliveService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        running = this;
        Notification notification = notification(intent);
        if (Build.VERSION.SDK_INT >= 34)
            startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, notification);
        starting = false;
        if (unwanted) stopSelf();
        else hold();
        return START_NOT_STICKY; // Without the page there is nothing to keep.
    }

    private void update(Intent intent) {
        Notices.manager(this).notify(ID, notification(intent));
        hold();
    }

    private void hold() {
        if (lock == null) {
            lock = getSystemService(PowerManager.class)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "backontrack:running");
            lock.setReferenceCounted(false);
        }
        lock.acquire(LIMIT_MS);
    }

    private Notification notification(Intent intent) {
        long time = intent.getLongExtra(TIME, 0);
        Notification.Builder builder = new Notification.Builder(this, Notices.RUNNING)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(getColor(R.color.brand))
                .setContentTitle(intent.getStringExtra(TITLE))
                .setContentText(intent.getStringExtra(BODY))
                .setContentIntent(Notices.open(this, intent.getStringExtra(PATH)))
                .setOnlyAlertOnce(true)
                .setOngoing(true);
        if (time > 0)
            builder.setWhen(time).setShowWhen(true).setUsesChronometer(true)
                    .setChronometerCountDown(time > System.currentTimeMillis());
        if (Build.VERSION.SDK_INT >= 31)
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (StudyTime.own(this)) Contacts.study(this, 0, false);
        stopSelf(); // The user closed the app.
    }

    @Override
    public void onDestroy() {
        running = null;
        if (lock != null && lock.isHeld()) lock.release();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
