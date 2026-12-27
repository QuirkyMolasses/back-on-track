package app.backontrack;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.util.Base64;
import android.util.Log;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * When the running study time ends, whichever device runs the timer. The page
 * tells it while it is open; otherwise the phone fetches it, encrypted, when
 * a message arrives (see packages/domain/src/study-signal.ts).
 */
final class StudyTime {
    private static final long FRESH = 30_000L;
    /**
     * The device with the timer confirms it every two minutes. Silent for this
     * long it was closed, and nobody is studying with it any more.
     */
    private static final long CLOSED = 5 * 60_000L;
    private static final String UNTIL = "until", CHECKED = "checked", OWN = "own",
            MISSED = "missed", READER = "reader", KEY = "key";
    private static boolean asking;

    private StudyTime() {}

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("study", Context.MODE_PRIVATE);
    }

    static long until(Context context) {
        return store(context).getLong(UNTIL, 0);
    }

    /** What the page knows; `own` if the timer runs in this very app. */
    static void told(Context context, long until, boolean own) {
        store(context).edit().putLong(UNTIL, until).putBoolean(OWN, own)
                .putLong(CHECKED, System.currentTimeMillis()).putBoolean(MISSED, false).commit();
    }

    /** Empty after signing out. */
    static void source(Context context, String reader, String key) {
        SharedPreferences.Editor edit = store(context).edit();
        if (reader.isEmpty()) edit.clear();
        else edit.putString(READER, reader).putString(KEY, key);
        edit.commit();
    }

    /** Another device may start, pause or end the timer without this phone knowing. */
    static boolean elsewhere(Context context, long now) {
        SharedPreferences store = store(context);
        return store.contains(READER)
                && !(store.getBoolean(OWN, false) && store.getLong(UNTIL, 0) > now);
    }

    static boolean own(Context context) {
        return store(context).getBoolean(OWN, false);
    }

    static boolean stale(Context context, long now) {
        return elsewhere(context, now)
                && Math.abs(now - store(context).getLong(CHECKED, 0)) > FRESH;
    }

    /** The last try failed: the next one waits for an alarm, see Contacts. */
    static boolean missed(Context context) {
        return store(context).getBoolean(MISSED, false);
    }

    /** Fetches the time in the background, then lets Contacts go on. */
    static synchronized void ask(Context any) {
        if (asking) return;
        asking = true;
        Context context = any.getApplicationContext();
        PowerManager.WakeLock awake = context.getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "backontrack:study");
        awake.acquire(30_000L);
        new Thread(() -> {
            SharedPreferences store = store(context);
            long before = store.getLong(CHECKED, 0);
            String reader = store.getString(READER, "");
            Long until = null;
            try {
                until = fetch(reader, store.getString(KEY, ""));
            } catch (IOException | JSONException | GeneralSecurityException
                    | RuntimeException failure) {
                Log.w("BackOnTrack", "study time", failure);
            }
            synchronized (StudyTime.class) {
                asking = false;
            }
            Long answer = until;
            Contacts.afterAsking(context, () -> {
                // The page was faster, or another account signed in.
                if (store.getLong(CHECKED, 0) != before
                        || !reader.equals(store.getString(READER, ""))) return;
                SharedPreferences.Editor edit = store.edit();
                if (answer != null) edit.putLong(UNTIL, answer).putBoolean(OWN, false);
                // Without an answer twice, what was known last has to do.
                boolean again = answer == null && !store.getBoolean(MISSED, false);
                edit.putBoolean(MISSED, again);
                if (!again) edit.putLong(CHECKED, System.currentTimeMillis());
                edit.commit();
            });
            if (awake.isHeld()) awake.release();
        }).start();
    }

    private static long fetch(String reader, String key)
            throws IOException, JSONException, GeneralSecurityException {
        HttpURLConnection connection =
                (HttpURLConnection) new URL(Config.ORIGIN + "/api/study-time").openConnection();
        try {
            // Android grants the network only for seconds after an alarm.
            connection.setConnectTimeout(8_000);
            connection.setReadTimeout(8_000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Authorization", "Bearer " + reader);
            if (connection.getResponseCode() != 200)
                throw new IOException("HTTP " + connection.getResponseCode());
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            try (InputStream in = connection.getInputStream()) {
                byte[] part = new byte[1024];
                for (int n; (n = in.read(part)) > 0; ) text.write(part, 0, n);
            }
            JSONObject answer = new JSONObject(text.toString("UTF-8"));
            return answer.isNull("content") || answer.optLong("age") > CLOSED ? 0
                    : open(answer.getString("content"), key);
        } finally {
            connection.disconnect();
        }
    }

    private static long open(String content, String key) throws GeneralSecurityException {
        byte[] sealed = Base64.decode(content, Base64.URL_SAFE);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,
                new SecretKeySpec(Base64.decode(key, Base64.URL_SAFE), "AES"),
                new GCMParameterSpec(128, Arrays.copyOf(sealed, 12)));
        return Long.parseLong(new String(
                cipher.doFinal(sealed, 12, sealed.length - 12), StandardCharsets.UTF_8));
    }
}
