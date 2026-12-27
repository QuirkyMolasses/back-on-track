package app.backontrack;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.List;

/**
 * "Did you answer Anna?" on the whole screen, over the lock screen too: when an
 * alarm rings on a phone in use, else the first time the screen goes on after it.
 */
public final class Question extends Activity {
    private static BroadcastReceiver watching;

    private Reminder person;
    /** It was off the screen since this person was shown. */
    private boolean left;

    /** Android tells only a running app that the screen goes on. */
    static synchronized void watch(Context any) {
        if (watching != null) return;
        watching = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                Contacts.pickedUp(context);
                show(context);
            }
        };
        IntentFilter screen = new IntentFilter(Intent.ACTION_SCREEN_ON);
        screen.addAction(Intent.ACTION_USER_PRESENT);
        any.getApplicationContext().registerReceiver(watching, screen);
    }

    /** Asks if there is something to ask and someone to see it. */
    static void show(Context context) {
        if (!context.getSystemService(PowerManager.class).isInteractive()) return;
        List<Reminder> people = Contacts.toAsk(context);
        if (people.isEmpty()) return;
        Intent question = new Intent(context, Question.class).addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_USER_ACTION);
        if (Settings.canDrawOverlays(context)) context.startActivity(question);
        else Notices.ask(context, people.get(0).name, question);
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 27) setShowWhenLocked(true);
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
    }

    @Override
    protected void onResume() {
        super.onResume();
        Notices.cancelAsk(this);
        // Seen now; coming back to it keeps the same person.
        if (person == null) next();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        // The screen going on and its unlocking both open it: the second time
        // the person on the screen stays.
        if (left && !Contacts.toAsk(this).isEmpty()) person = null;
    }

    @Override
    protected void onStop() {
        super.onStop();
        left = true;
    }

    /** One person after the other. */
    private void next() {
        List<Reminder> people = Contacts.toAsk(this);
        if (people.isEmpty()) {
            finish();
            return;
        }
        person = people.get(0);
        left = false;
        Contacts.asked(this, person);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setGravity(Gravity.CENTER);
        int space = size(24);
        page.setPadding(space, space, space, space);
        TextView title = new TextView(this);
        title.setText(getString(R.string.question_title, person.name));
        title.setTextSize(28);
        title.setGravity(Gravity.CENTER);
        page.addView(title);
        if (person.since > 0) {
            long minutes = (System.currentTimeMillis() - person.since) / Reminder.MINUTE;
            TextView text = new TextView(this);
            text.setText(getString(R.string.ask_text, minutes < 120
                    ? getString(R.string.minutes, minutes)
                    : getString(R.string.hours, minutes / 60)));
            text.setTextSize(17);
            text.setGravity(Gravity.CENTER);
            text.setPadding(0, size(8), 0, size(16));
            page.addView(text);
        }
        button(page, R.string.ask_yes, () -> {
            long now = System.currentTimeMillis();
            decide(reminder -> reminder.answered(now));
        });
        button(page, R.string.ask_open, this::write);
        button(page, R.string.ask_no, () -> {
            long now = System.currentTimeMillis();
            decide(reminder -> reminder.notYet(now));
        });
        setContentView(page);
    }

    private void button(LinearLayout page, int text, Runnable action) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(18);
        button.setMinHeight(size(60));
        button.setOnClickListener(view -> action.run());
        LinearLayout.LayoutParams wide = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        wide.topMargin = size(12);
        page.addView(button, wide);
    }

    private void decide(Contacts.Change change) {
        if (person.since > 0) Contacts.change(this, person.name, change);
        Notices.cancelReminder(this, person.name);
        next();
    }

    /** Nothing is decided: the alarms go on until the chat was opened. */
    private void write() {
        Notices.cancelReminder(this, person.name);
        Intent messenger = Contacts.messenger(this);
        KeyguardManager lock = getSystemService(KeyguardManager.class);
        if (Build.VERSION.SDK_INT >= 26 && lock.isKeyguardLocked())
            lock.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    startActivity(messenger);
                    finish();
                }
            });
        else {
            startActivity(messenger);
            finish();
        }
    }

    private int size(int dp) {
        return Math.round(dp * getResources().getDisplayMetrics().density);
    }
}
