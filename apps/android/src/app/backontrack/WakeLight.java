package app.backontrack;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.AudioPlaybackConfiguration;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import java.time.ZoneId;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Brightens the flashlight with every morning alarm of the phone. Android tells
 * every app the time of the next alarm, whichever clock app it is set in, and
 * says when that changes; so each alarm, also a snoozed one, is planned after
 * the one before it. The service runs only while the light is on.
 */
public final class WakeLight extends Service {
    private static final int ID = 6;
    private static final String RISE = "rise", STAY = "stay";
    /** The alarm may ring without a sound; then the light ends by itself. */
    private static final long STAY_MS = 10 * 60_000L;
    /** Alarm sounds may pause between two rounds. */
    private static final long SILENCE_MS = 5_000L;
    private static final long TICK_MS = 250L;
    private static volatile boolean running;

    // ---- Settings and planning ---------------------------------------------

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("light", Context.MODE_PRIVATE);
    }

    private static Dawn settings(Context context) {
        SharedPreferences store = store(context);
        Dawn dawn = new Dawn();
        dawn.on = store.getBoolean("on", false);
        dawn.seconds = store.getInt("seconds", dawn.seconds);
        dawn.from = store.getInt("from", dawn.from);
        dawn.to = store.getInt("to", dawn.to);
        return dawn;
    }

    /** The settings, what this phone can do and the next alarm; 0 for none. */
    static synchronized JSONObject state(Context context) {
        Dawn dawn = settings(context);
        long next = next(context);
        try {
            return new JSONObject().put("on", dawn.on).put("seconds", dawn.seconds)
                    .put("from", dawn.from).put("to", dawn.to)
                    .put("levels", levels(context)).put("next", next)
                    .put("lights", next > 0 && dawn.lights(next, ZoneId.systemDefault()));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    static synchronized void save(Context context, String text) {
        try {
            JSONObject row = new JSONObject(text);
            store(context).edit().putBoolean("on", row.getBoolean("on"))
                    .putInt("seconds", Math.max(5, Math.min(3600, row.getInt("seconds"))))
                    .putInt("from", Math.floorMod(row.getInt("from"), 24 * 60))
                    .putInt("to", Math.floorMod(row.getInt("to"), 24 * 60)).commit();
        } catch (JSONException broken) {
            return;
        }
        plan(context);
    }

    private static long next(Context context) {
        AlarmManager.AlarmClockInfo next =
                context.getSystemService(AlarmManager.class).getNextAlarmClock();
        // While an alarm goes off, Android may still name it.
        return next == null || next.getTriggerTime() <= System.currentTimeMillis()
                ? 0 : next.getTriggerTime();
    }

    /** Wakes the app at the next alarm, if that one gets the light. */
    static synchronized void plan(Context context) {
        // The alarm rings this moment and Android already names the one after
        // it: the light for this one is on its way and plans on.
        if (Dawn.due(store(context).getLong("at", 0), System.currentTimeMillis())) return;
        follow(context);
    }

    private static void follow(Context context) {
        long next = next(context);
        boolean lights = next > 0 && settings(context).lights(next, ZoneId.systemDefault());
        store(context).edit().putLong("at", lights ? next : 0).commit();
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent light = Events.intent(context, Events.LIGHT, "");
        // Not setAlarmClock: the light itself must not count as an alarm.
        if (!lights) alarms.cancel(light);
        else if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms())
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, light);
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, light);
    }

    /** The planned time has come. */
    static synchronized void alarm(Context context) {
        Dawn dawn = settings(context);
        boolean due = Dawn.due(store(context).getLong("at", 0), System.currentTimeMillis());
        if (due && dawn.on) start(context, dawn.seconds * 1000L, STAY_MS);
        follow(context);
    }

    /** The whole way in ten seconds. */
    static void test(Context context) {
        start(context, 10_000L, 3_000L);
    }

    private static void start(Context context, long rise, long stay) {
        if (camera(context) == null) return;
        try {
            context.startForegroundService(new Intent(context, WakeLight.class)
                    .putExtra(RISE, rise).putExtra(STAY, stay));
        } catch (IllegalStateException refused) {
            Log.w("BackOnTrack", "light", refused);
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, WakeLight.class));
    }

    static boolean running() {
        return running;
    }

    // ---- The lamp ------------------------------------------------------------

    /** The camera with the flashlight, the one on the back first; null for none. */
    private static String camera(Context context) {
        CameraManager cameras = context.getSystemService(CameraManager.class);
        String other = null;
        try {
            for (String id : cameras.getCameraIdList()) {
                CameraCharacteristics camera = cameras.getCameraCharacteristics(id);
                if (!Boolean.TRUE.equals(camera.get(CameraCharacteristics.FLASH_INFO_AVAILABLE)))
                    continue;
                Integer facing = camera.get(CameraCharacteristics.LENS_FACING);
                if (facing != null && facing == CameraCharacteristics.LENS_FACING_BACK) return id;
                other = id;
            }
        } catch (CameraAccessException | RuntimeException failure) {
            Log.w("BackOnTrack", "light", failure);
        }
        return other;
    }

    /** 0 without a flashlight, 1 if it knows only on and off. */
    private static int levels(Context context) {
        String id = camera(context);
        if (id == null) return 0;
        if (Build.VERSION.SDK_INT < 33) return 1;
        try {
            Integer most = context.getSystemService(CameraManager.class)
                    .getCameraCharacteristics(id)
                    .get(CameraCharacteristics.FLASH_INFO_STRENGTH_MAXIMUM_LEVEL);
            return most == null ? 1 : Math.max(1, most);
        } catch (CameraAccessException | RuntimeException failure) {
            return 1;
        }
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::tick;
    private final CameraManager.TorchCallback watch = new CameraManager.TorchCallback() {
        @Override
        public void onTorchModeChanged(String id, boolean enabled) {
            if (!id.equals(lamp)) return;
            // Switched off by the user, in the quick settings for example.
            if (lit && !enabled) stopSelf();
            lit = enabled;
        }

        @Override
        public void onTorchModeUnavailable(String id) {
            if (!id.equals(lamp)) return;
            lit = false; // An app uses the camera; afterwards the light returns.
            shown = 0;
        }
    };
    private PowerManager.WakeLock lock;
    private String lamp;
    private int levels;
    private int shown;
    private boolean lit;
    private long started;
    private long rise;
    private long end;
    private boolean test;
    private boolean rang;
    /** When the alarm was last heard. */
    private long heard;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = notification();
        if (Build.VERSION.SDK_INT >= 34)
            startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, notification);
        long now = SystemClock.elapsedRealtime();
        long stay = intent.getLongExtra(STAY, STAY_MS);
        // A second alarm while it is light: go on from here, not from the dark.
        if (!running || test) {
            started = now;
            rise = intent.getLongExtra(RISE, 0);
        }
        test = stay != STAY_MS;
        rang = false;
        end = Math.max(now, started + rise) + stay;
        if (!running) {
            running = true;
            lamp = camera(this);
            levels = levels(this);
            if (lamp == null) {
                stopSelf();
                return START_NOT_STICKY;
            }
            getSystemService(CameraManager.class).registerTorchCallback(watch, main);
        }
        if (lock == null) {
            lock = getSystemService(PowerManager.class)
                    .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "backontrack:light");
            lock.setReferenceCounted(false);
        }
        lock.acquire(end - now + 5_000L);
        main.removeCallbacks(tick);
        tick();
        return START_NOT_STICKY;
    }

    private void tick() {
        long now = SystemClock.elapsedRealtime();
        if (now >= end || !test && silenced(now)) {
            stopSelf();
            return;
        }
        int level = Dawn.level(now - started, rise, levels);
        if (level != shown) {
            CameraManager cameras = getSystemService(CameraManager.class);
            try {
                if (Build.VERSION.SDK_INT >= 33 && levels > 1)
                    cameras.turnOnTorchWithStrengthLevel(lamp, level);
                else cameras.setTorchMode(lamp, true);
                shown = level;
            } catch (CameraAccessException | IllegalArgumentException busy) {
                // The camera is in use: the next tick tries again.
            }
        }
        main.postDelayed(tick, TICK_MS);
    }

    /** The alarm was heard and is over: stopped or snoozed. */
    private boolean silenced(long now) {
        for (AudioPlaybackConfiguration playing
                : getSystemService(AudioManager.class).getActivePlaybackConfigurations())
            if (playing.getAudioAttributes().getUsage() == AudioAttributes.USAGE_ALARM) {
                rang = true;
                heard = now;
            }
        return rang && now - heard > SILENCE_MS;
    }

    private Notification notification() {
        Notification.Builder builder = new Notification.Builder(this, Notices.RUNNING)
                .setSmallIcon(R.drawable.ic_notice)
                .setColor(getColor(R.color.brand))
                .setContentTitle(getString(R.string.light_title))
                .setContentText(getString(R.string.light_text))
                // Touching it anywhere is enough for sleepy fingers.
                .setContentIntent(Events.intent(this, Events.LIGHT_OFF, ""))
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(new Notification.Action.Builder(null, getString(R.string.light_off),
                        Events.intent(this, Events.LIGHT_OFF, "")).build())
                .setOngoing(true);
        if (Build.VERSION.SDK_INT >= 31)
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    @Override
    public void onDestroy() {
        running = false;
        main.removeCallbacks(tick);
        CameraManager cameras = getSystemService(CameraManager.class);
        cameras.unregisterTorchCallback(watch);
        try {
            if (lamp != null) cameras.setTorchMode(lamp, false);
        } catch (CameraAccessException | IllegalArgumentException busy) {
            // Then it is off already.
        }
        if (lock != null && lock.isHeld()) lock.release();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
