package app.backontrack;

import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.util.Log;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONObject;

/**
 * Keeps the app itself up to date. A newer version is loaded from the website
 * and installed over this one while the app is not in use. Android accepts it
 * only with the same signing key, and from version 12 on without a question.
 */
public final class Updater extends JobService {
    private static final int REGULAR = 1, AFTER_USE = 2;
    private static final long HOUR = 60 * 60_000L;

    private static JobInfo.Builder job(Context context, int id) {
        return new JobInfo.Builder(id, new ComponentName(context, Updater.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY);
    }

    /** Looks for updates twice a day, also when the app is not opened. */
    static void plan(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs.getPendingJob(REGULAR) == null)
            jobs.schedule(job(context, REGULAR).setPeriodic(12 * HOUR).build());
    }

    /** And some minutes after the app was used. */
    static void afterUse(Context context, boolean left) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (left) jobs.schedule(job(context, AFTER_USE)
                .setMinimumLatency(10 * 60_000L).build());
        else jobs.cancel(AFTER_USE);
    }

    static boolean allowed(Context context) {
        return context.getPackageManager().canRequestPackageInstalls();
    }

    private static boolean inUse() {
        return MainActivity.visible || KeepAliveService.running() || WakeLight.running();
    }

    @Override
    public boolean onStartJob(JobParameters parameters) {
        new Thread(() -> {
            boolean again = false;
            try {
                again = !update(this, false);
            } catch (IOException | RuntimeException failure) {
                // Offline or an unfinished upload: the next run tries again.
                Log.w("BackOnTrack", "update", failure);
            }
            jobFinished(parameters, again && parameters.getJobId() == AFTER_USE);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters parameters) {
        return false;
    }

    /** Updates if there is something newer; false if the app is in use. */
    static boolean update(Context context, boolean asked) throws IOException {
        if (!asked && !allowed(context)) return true;
        int newest;
        try (InputStream in = open("/android.json")) {
            ByteArrayOutputStream text = new ByteArrayOutputStream();
            copy(in, text);
            newest = new JSONObject(text.toString("UTF-8")).getInt("code");
        } catch (org.json.JSONException broken) {
            return true;
        }
        if (newest <= Config.VERSION) return true;
        if (!asked && inUse()) return false;
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo old : installer.getMySessions())
            installer.abandonSession(old.getSessionId());
        PackageInstaller.SessionParams parameters = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        parameters.setAppPackageName(context.getPackageName());
        if (Build.VERSION.SDK_INT >= 31)
            parameters.setRequireUserAction(
                    PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        try (PackageInstaller.Session session =
                installer.openSession(installer.createSession(parameters))) {
            try (InputStream in = open("/back-on-track.apk");
                    OutputStream out = session.openWrite("app", 0, -1)) {
                copy(in, out);
                session.fsync(out);
            }
            if (!asked && inUse()) {
                session.abandon();
                return false;
            }
            session.commit(PendingIntent.getBroadcast(context, 0,
                    new Intent(context, Result.class).putExtra("asked", asked),
                    PendingIntent.FLAG_UPDATE_CURRENT
                            | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0))
                    .getIntentSender());
        }
        return true;
    }

    private static InputStream open(String path) throws IOException {
        HttpURLConnection connection =
                (HttpURLConnection) new URL(Config.ORIGIN + path).openConnection();
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(30_000);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        if (connection.getResponseCode() != 200) throw new IOException(path);
        return connection.getInputStream();
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] part = new byte[16_384];
        for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
    }

    /** What Android says about the installation. */
    public static final class Result extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1);
            if (status != PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Log.w("BackOnTrack", "update " + status + " "
                        + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                if (status != PackageInstaller.STATUS_SUCCESS
                        && intent.getBooleanExtra("asked", false))
                    Toast.makeText(context, R.string.update_failed, Toast.LENGTH_LONG).show();
                return;
            }
            // Android wants to ask: at once if the user started it.
            Intent question = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (question == null) return;
            if (intent.getBooleanExtra("asked", false) && MainActivity.visible)
                context.startActivity(question.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            else Notices.update(context, question);
        }
    }
}
