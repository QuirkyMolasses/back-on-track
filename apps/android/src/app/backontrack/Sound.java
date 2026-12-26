package app.backontrack;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;
import android.util.Log;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/**
 * Plays and shakes as an alarm clock does. The sound of a notification obeys
 * the silent mode, its channel and how many came before; this one only obeys
 * the volume of alarms, which is raised while it plays when it is too low.
 */
final class Sound {
    private static final AudioAttributes ALARM = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    /** What plays now, by who asked for it. */
    private static final Map<String, MediaPlayer> playing = new HashMap<>();
    /** The volume before it was raised, and what it was raised to; -1 for not. */
    private static int before = -1;
    private static int raised;

    private Sound() {}

    /** Until stop(); false if this phone has no sound that can be played. */
    static boolean alarm(Context context, String key, long[] shake) {
        return start(context, key, true, shake, 3, Settings.System.DEFAULT_ALARM_ALERT_URI);
    }

    /** Once. */
    static boolean message(Context context, String key, long[] shake) {
        return start(context, key, false, shake, 2,
                Settings.System.DEFAULT_NOTIFICATION_URI);
    }

    private static synchronized boolean start(Context any, String key, boolean loop,
            long[] shake, int quarters, Uri wanted) {
        Context context = any.getApplicationContext();
        stop(context, key);
        Uri[] sounds = {wanted, Settings.System.DEFAULT_ALARM_ALERT_URI,
            Settings.System.DEFAULT_RINGTONE_URI, RingtoneManager.getValidRingtoneUri(context)};
        for (Uri sound : sounds) {
            // "None" may be chosen, or the file may be gone: then the next one.
            if (sound == null) continue;
            MediaPlayer player = new MediaPlayer();
            try {
                player.setAudioAttributes(ALARM);
                player.setDataSource(context, sound);
                player.setLooping(loop);
                player.prepare();
                player.setOnCompletionListener(done -> ended(context, key, done));
                player.setOnErrorListener((broken, what, extra) -> {
                    ended(context, key, broken);
                    return true;
                });
                raise(context, quarters);
                playing.put(key, player);
                player.start();
                shake(context, shake, loop);
                return true;
            } catch (IOException | RuntimeException unusable) {
                Log.w("BackOnTrack", "sound " + sound, unusable);
                playing.remove(key);
                player.release();
                restore(context);
            }
        }
        shake(context, shake, loop);
        return false;
    }

    private static synchronized void ended(Context context, String key, MediaPlayer player) {
        // A newer sound may have taken its place.
        if (playing.get(key) == player) stop(context, key);
    }

    static synchronized void stop(Context context, String key) {
        MediaPlayer player = playing.remove(key);
        if (player == null) return;
        boolean looped = player.isLooping();
        player.release();
        if (looped) context.getSystemService(Vibrator.class).cancel();
        restore(context);
    }

    @SuppressWarnings("deprecation")
    private static void shake(Context context, long[] pattern, boolean loop) {
        Vibrator vibrator = context.getSystemService(Vibrator.class);
        VibrationEffect effect = VibrationEffect.createWaveform(pattern, loop ? 0 : -1);
        if (Build.VERSION.SDK_INT >= 33)
            vibrator.vibrate(effect,
                    VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM));
        else vibrator.vibrate(effect, ALARM);
    }

    private static void raise(Context context, int quarters) {
        AudioManager audio = context.getSystemService(AudioManager.class);
        int now = audio.getStreamVolume(AudioManager.STREAM_ALARM);
        int least = (audio.getStreamMaxVolume(AudioManager.STREAM_ALARM) * quarters + 3) / 4;
        if (now >= least) return;
        if (before < 0) before = now;
        audio.setStreamVolume(AudioManager.STREAM_ALARM, least, 0);
        raised = audio.getStreamVolume(AudioManager.STREAM_ALARM);
    }

    /** Back to the user's volume, unless they changed it meanwhile. */
    private static void restore(Context context) {
        if (before < 0 || !playing.isEmpty()) return;
        AudioManager audio = context.getSystemService(AudioManager.class);
        if (audio.getStreamVolume(AudioManager.STREAM_ALARM) == raised)
            audio.setStreamVolume(AudioManager.STREAM_ALARM, before, 0);
        before = -1;
    }
}
