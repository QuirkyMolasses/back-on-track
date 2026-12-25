package app.backontrack;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.Settings;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.OutputStream;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Shows the web app and lends it what a WebView lacks, see apps/web/src/native-app.ts. */
public final class MainActivity extends Activity {
    private static final int PICK = 1, SAVE = 2, MICROPHONE = 3, NOTIFICATIONS = 4;
    private static final Pattern LINK = Pattern.compile("https?://[^\\s<>\"]+");
    private static final Uri ORIGIN = Uri.parse(Config.ORIGIN);

    /** In front of the user; updates wait for it to go. */
    static volatile boolean visible;

    private FrameLayout root;
    private WebView web;
    private View offline;
    private ValueCallback<Uri[]> picking;
    private PermissionRequest microphone;
    private byte[] saving;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Notices.createChannels(this);
        Updater.plan(this);
        WakeLight.plan(this);
        WebView.setWebContentsDebuggingEnabled(Config.DEBUG);
        root = new FrameLayout(this);
        // The page stays clear of the status bar, the cutout and the keyboard.
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            }
            view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                    insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(root);
        bars((getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES);
        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        createWeb();
        String target = target(getIntent());
        web.loadUrl(target != null ? target : Config.ORIGIN + "/");
    }

    private void createWeb() {
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false); // The phase chime.
        settings.setUserAgentString(settings.getUserAgentString()
                + " BackOnTrackAndroid/" + Config.VERSION);
        // A hidden page is not the first to go while the timer runs.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.addJavascriptInterface(new Bridge(), "BackOnTrackAndroid");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        root.addView(web, 0, new FrameLayout.LayoutParams(-1, -1));
    }

    // ---- Addresses -------------------------------------------------------

    private static boolean ours(Uri uri) {
        return ORIGIN.getScheme().equals(uri.getScheme())
                && ORIGIN.getEncodedAuthority().equals(uri.getEncodedAuthority());
    }

    /** The first hop of the sign-in link; it sends the browser back to the app. */
    private static boolean signIn(Uri uri) {
        return "https".equals(uri.getScheme()) && !Config.AUTH_HOST.isEmpty()
                && Config.AUTH_HOST.equals(uri.getEncodedAuthority())
                && "/auth/v1/verify".equals(uri.getPath());
    }

    /** The address an intent asks for, or null. Other apps can send intents too. */
    private String target(Intent intent) {
        if (intent == null) return null;
        String path = intent.getStringExtra(Notices.PATH);
        if (path != null) return path.startsWith("/") ? checked(Config.ORIGIN + path) : null;
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null)
            return checked(intent.getDataString());
        if (Intent.ACTION_SEND.equals(intent.getAction())) {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            Matcher links = LINK.matcher(text == null ? "" : text);
            while (links.find()) {
                String link = checked(links.group());
                if (link != null) return link;
            }
            toast(R.string.not_a_link);
        }
        return null;
    }

    private static String checked(String address) {
        Uri uri = Uri.parse(address);
        return ours(uri) || signIn(uri) ? address : null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String target = target(intent);
        if (target == null) return;
        String current = web.getUrl();
        boolean tokens = target.contains("access_token=") || target.contains("error");
        web.loadUrl(target);
        // Only the part after # changed: the page has to start again to read it.
        if (tokens && current != null && ours(Uri.parse(current)))
            web.evaluateJavascript("location.reload()", null);
    }

    private void openOutside(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)
                && !"mailto".equals(scheme) && !"tel".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri)
                    .addCategory(Intent.CATEGORY_BROWSABLE)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (ActivityNotFoundException none) {
            toast(R.string.no_app);
        }
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            String path = uri.getPath();
            if (signIn(uri) || ours(uri) && (path == null || !path.endsWith(".apk"))) return false;
            if (request.isForMainFrame()) openOutside(uri);
            return true;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap icon) {
            // The page that asked for it is gone; the new one asks again.
            KeepAliveService.stop(MainActivity.this);
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) showOffline();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            KeepAliveService.stop(MainActivity.this);
            root.removeView(web);
            web.destroy();
            createWeb();
            web.loadUrl(Config.ORIGIN + "/");
            return true;
        }
    }

    private void showOffline() {
        if (offline != null) return;
        TextView title = new TextView(this);
        title.setText(R.string.offline_title);
        title.setTextSize(22);
        title.setGravity(Gravity.CENTER);
        TextView text = new TextView(this);
        text.setText(R.string.offline_text);
        text.setTextSize(16);
        text.setGravity(Gravity.CENTER);
        Button retry = new Button(this);
        retry.setText(R.string.retry);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        int space = Math.round(24 * getResources().getDisplayMetrics().density);
        box.setPadding(space, space, space, space);
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(-2, -2);
        gap.topMargin = space / 2;
        box.addView(title);
        box.addView(text, gap);
        box.addView(retry, gap);
        box.setClickable(true);
        web.setVisibility(View.INVISIBLE);
        root.addView(box, new FrameLayout.LayoutParams(-1, -1));
        offline = box;
        retry.setOnClickListener(view -> {
            root.removeView(offline);
            offline = null;
            web.setVisibility(View.VISIBLE);
            web.reload();
        });
    }

    // ---- What the page asks the phone for ----------------------------------

    private final class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                FileChooserParams params) {
            if (picking != null) picking.onReceiveValue(null);
            picking = callback;
            // File name endings such as .md have no known type everywhere: show all files.
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                            params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(intent, PICK);
            } catch (ActivityNotFoundException none) {
                picking = null;
                toast(R.string.no_app);
                return false;
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            String[] wanted = request.getResources();
            if (!ours(request.getOrigin()) || wanted.length != 1
                    || !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(wanted[0])) {
                request.deny();
                return;
            }
            if (granted(Manifest.permission.RECORD_AUDIO)) request.grant(wanted);
            else {
                if (microphone != null) microphone.deny();
                microphone = request;
                requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, MICROPHONE);
            }
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (request == microphone) microphone = null;
        }
    }

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        if (code == MICROPHONE && microphone != null) {
            if (granted(Manifest.permission.RECORD_AUDIO))
                microphone.grant(new String[] {PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            else microphone.deny();
            microphone = null;
        } else if (code == NOTIFICATIONS) tell("notification-permission");
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == PICK && picking != null) {
            Uri[] files = null;
            if (result == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    files = new Uri[data.getClipData().getItemCount()];
                    for (int i = 0; i < files.length; i++)
                        files[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) files = new Uri[] {data.getData()};
            }
            picking.onReceiveValue(files);
            picking = null;
        } else if (code == SAVE) {
            byte[] content = saving;
            saving = null;
            if (result != RESULT_OK || data == null || data.getData() == null) return;
            if (content == null) {
                toast(R.string.save_failed);
                return;
            }
            try (OutputStream out = getContentResolver().openOutputStream(data.getData(), "wt")) {
                out.write(content);
                toast(R.string.saved);
            } catch (Exception failure) {
                toast(R.string.save_failed);
            }
        }
    }

    /** Every method is called on a thread of the WebView. */
    private final class Bridge {
        @JavascriptInterface
        public int version() {
            return Config.VERSION;
        }

        /** granted, default (can be asked) or denied. */
        @JavascriptInterface
        public String notificationPermission() {
            if (Notices.manager(MainActivity.this).areNotificationsEnabled()) return "granted";
            boolean asked = getPreferences(MODE_PRIVATE).getBoolean("asked", false);
            return Build.VERSION.SDK_INT >= 33 && (!asked
                    || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
                    ? "default" : "denied";
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                if (!"default".equals(notificationPermission())) {
                    tell("notification-permission");
                    return;
                }
                getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
                requestPermissions(
                        new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATIONS);
            });
        }

        @JavascriptInterface
        public void notify(String tag, String title, String body, String path) {
            Notices.show(MainActivity.this, tag, title, body, path);
        }

        @JavascriptInterface
        public void cancelNotification(String tag) {
            Notices.cancel(MainActivity.this, tag);
        }

        @JavascriptInterface
        public void keepAlive(String title, String body, String path, double time) {
            runOnUiThread(() -> KeepAliveService.start(
                    MainActivity.this, title, body, path, (long) time));
        }

        @JavascriptInterface
        public void rest() {
            runOnUiThread(() -> KeepAliveService.stop(MainActivity.this));
        }

        @JavascriptInterface
        public void save(String name, String type, String base64) {
            byte[] content = Base64.decode(base64, Base64.DEFAULT);
            runOnUiThread(() -> {
                saving = content;
                try {
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(type).putExtra(Intent.EXTRA_TITLE, name), SAVE);
                } catch (ActivityNotFoundException none) {
                    saving = null;
                    toast(R.string.no_app);
                }
            });
        }

        /** People, their times and whether the app may see notifications. */
        @JavascriptInterface
        public String contacts() {
            return Contacts.state(MainActivity.this).toString();
        }

        @JavascriptInterface
        public void saveContacts(String people) {
            Contacts.save(MainActivity.this, people);
        }

        @JavascriptInterface
        public void answered(String name) {
            long now = System.currentTimeMillis();
            Contacts.change(MainActivity.this, name, person -> person.answered(now));
        }

        /** The end of the running study time; 0 when none runs. */
        @JavascriptInterface
        public void studying(double until, boolean own) {
            Contacts.study(MainActivity.this, (long) until, own);
        }

        /** How to ask for the study time of other devices; empty after signing out. */
        @JavascriptInterface
        public void studySource(String reader, String key) {
            StudyTime.source(MainActivity.this, reader, key);
        }

        @JavascriptInterface
        public void testAlarm(String name) {
            Contacts.test(MainActivity.this, name);
        }

        /** The light with morning alarms: settings, abilities and the next alarm. */
        @JavascriptInterface
        public String light() {
            return WakeLight.state(MainActivity.this).toString();
        }

        @JavascriptInterface
        public void saveLight(String settings) {
            WakeLight.save(MainActivity.this, settings);
        }

        @JavascriptInterface
        public void testLight() {
            WakeLight.test(MainActivity.this);
        }

        /** notifications, app or install: a screen of the phone's settings. */
        @JavascriptInterface
        public void openSettings(String screen) {
            Uri self = Uri.fromParts("package", getPackageName(), null);
            Intent intent;
            if ("install".equals(screen))
                intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, self);
            else if ("app".equals(screen))
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, self);
            else intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            runOnUiThread(() -> {
                try {
                    startActivity(intent);
                } catch (ActivityNotFoundException none) {
                    toast(R.string.no_app);
                }
            });
        }

        @JavascriptInterface
        public boolean updatesAllowed() {
            return Updater.allowed(MainActivity.this);
        }

        @JavascriptInterface
        public void update() {
            new Thread(() -> {
                try {
                    Updater.update(MainActivity.this, true);
                } catch (java.io.IOException | RuntimeException failure) {
                    runOnUiThread(() -> toast(R.string.update_failed));
                }
            }).start();
        }

        @JavascriptInterface
        public void print(String name) {
            runOnUiThread(() -> getSystemService(PrintManager.class).print(name,
                    new Print(web.createPrintDocumentAdapter(name)),
                    new PrintAttributes.Builder().build()));
        }

        /** The bars around the page take the colour of its background. */
        @JavascriptInterface
        public void colors(String background, boolean dark) {
            int color;
            try {
                color = Color.parseColor(background);
            } catch (IllegalArgumentException unknown) {
                return;
            }
            runOnUiThread(() -> {
                root.setBackgroundColor(color);
                bars(dark);
            });
        }
    }

    /** Dark or light symbols in the status and navigation bar. */
    private void bars(boolean dark) {
        if (Build.VERSION.SDK_INT >= 30) {
            int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            getWindow().getInsetsController().setSystemBarsAppearance(dark ? 0 : light, light);
        } else getWindow().setStatusBarColor(Color.BLACK);
    }

    /** Tells the page when printing is over, as `afterprint` does in a browser. */
    private final class Print extends PrintDocumentAdapter {
        private final PrintDocumentAdapter page;

        Print(PrintDocumentAdapter page) {
            this.page = page;
        }

        @Override
        public void onStart() {
            page.onStart();
        }

        @Override
        public void onLayout(PrintAttributes before, PrintAttributes after,
                CancellationSignal cancel, LayoutResultCallback callback, Bundle extras) {
            page.onLayout(before, after, cancel, callback, extras);
        }

        @Override
        public void onWrite(PageRange[] pages, ParcelFileDescriptor file,
                CancellationSignal cancel, WriteResultCallback callback) {
            page.onWrite(pages, file, cancel, callback);
        }

        @Override
        public void onFinish() {
            page.onFinish();
            web.evaluateJavascript("window.dispatchEvent(new Event('afterprint'))", null);
        }
    }

    private void tell(String event) {
        web.evaluateJavascript(
                "window.dispatchEvent(new Event('back-on-track:" + event + "'))", null);
    }

    private void toast(int text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    // ---- Life of the app ---------------------------------------------------

    /** Back on the first page hides the app; the timer and answers go on. */
    private void back() {
        if (offline == null && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @Override
    @SuppressWarnings("deprecation") // Android 12 and older.
    public void onBackPressed() {
        back();
    }

    @Override
    protected void onStart() {
        super.onStart();
        visible = true;
        Updater.afterUse(this, false);
        tell("shown"); // Permissions may have changed in the settings.
    }

    @Override
    protected void onStop() {
        visible = false;
        Updater.afterUse(this, true);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        KeepAliveService.stop(this);
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }
}
