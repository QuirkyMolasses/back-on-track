package app.backontrack;

import android.app.Notification;
import android.app.Person;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Parcelable;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.Arrays;
import java.util.List;

/**
 * Sees Signal's notifications: who wrote or called, and when. Notifications of
 * other apps are passed over, and the text of a message is never looked at.
 */
public final class SignalListener extends NotificationListenerService {
    private static volatile boolean connected;
    /** Signal shows notifications without names, so nobody can be recognized. */
    private static volatile boolean nameless;

    static ComponentName component(Context context) {
        return new ComponentName(context, SignalListener.class);
    }

    static boolean allowed(Context context) {
        String enabled = Settings.Secure.getString(
                context.getContentResolver(), "enabled_notification_listeners");
        return enabled != null && Arrays.asList(enabled.split(":"))
                .contains(component(context).flattenToString());
    }

    static boolean listening() {
        return connected;
    }

    static boolean nameless() {
        return nameless;
    }

    /** Android sometimes does not connect it again, for example after an update. */
    static void reconnect(Context context) {
        if (!connected && allowed(context)) requestRebind(component(context));
    }

    @Override
    public void onListenerDisconnected() {
        connected = false;
        reconnect(this);
    }

    @Override
    public void onDestroy() {
        connected = false;
        super.onDestroy();
    }

    private static boolean messenger(StatusBarNotification shown) {
        return Arrays.asList(Contacts.MESSENGERS).contains(shown.getPackageName());
    }

    @Override
    public void onListenerConnected() {
        connected = true;
        Question.watch(this);
        // The screen may have gone on while Android had ended the app.
        Question.show(this);
        // What arrived while the app was not listening, e.g. after an update.
        StatusBarNotification[] active = getActiveNotifications();
        if (active != null) for (StatusBarNotification shown : active) onNotificationPosted(shown);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification shown) {
        if (shown == null || !messenger(shown)) return;
        Notification notification = shown.getNotification();
        Bundle extras = notification.extras;
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0
                || extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)) return;
        CharSequence title = extras.getCharSequence(Notification.EXTRA_TITLE);
        if (Notification.CATEGORY_CALL.equals(notification.category)) {
            // Ringing offers two choices; a call that is going on, or that
            // the user started, only one.
            boolean ringing = extras.containsKey("android.callType")
                    ? extras.getInt("android.callType") == 1
                    : notification.actions != null && notification.actions.length > 1;
            if (ringing) {
                long time = shown.getPostTime();
                if (!Contacts.change(this, title, person -> person.call(time)))
                    Contacts.saw(title);
            }
            return;
        }
        Parcelable[] bundles = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (!Notification.CATEGORY_MESSAGE.equals(notification.category) && bundles == null) return;
        nameless = title != null && title.toString().equals(label(shown.getPackageName()));
        List<Notification.MessagingStyle.Message> messages = bundles == null ? List.of()
                : Notification.MessagingStyle.Message.getMessagesFromBundleArray(bundles);
        if (messages.isEmpty()) {
            long time = shown.getPostTime();
            if (!Contacts.change(this, title, person -> person.message(time)))
                Contacts.saw(title);
            return;
        }
        // Signal shows all unread messages of a chat, each with its own time.
        Contacts.Change change = person -> {
            for (Notification.MessagingStyle.Message message : messages) {
                long time = message.getTimestamp();
                // An answer typed into the notification itself is shown in it.
                if (!own(message, extras)) person.message(time);
                else if (person.since > 0 && time >= person.since) person.answered(time);
            }
        };
        Notification.MessagingStyle.Message last = messages.get(messages.size() - 1);
        CharSequence sender = own(last, extras) || last.getSender() == null
                ? title : last.getSender();
        if (!Contacts.change(this, title, change) && !Contacts.change(this, sender, change))
            Contacts.saw(title);
    }

    private String label(String messenger) {
        try {
            return getPackageManager().getApplicationLabel(
                    getPackageManager().getApplicationInfo(messenger, 0)).toString();
        } catch (PackageManager.NameNotFoundException gone) {
            return "";
        }
    }

    private static boolean own(Notification.MessagingStyle.Message message, Bundle extras) {
        if (Build.VERSION.SDK_INT < 28) return message.getSender() == null;
        Person sender = message.getSenderPerson();
        if (sender == null) return true;
        Person self = extras.getParcelable(Notification.EXTRA_MESSAGING_PERSON);
        return self != null && self.getKey() != null && self.getKey().equals(sender.getKey());
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification shown, RankingMap ranking, int reason) {
        // Signal takes it away when the chat is opened or read elsewhere.
        // Swiping it away is not reading.
        if (shown == null || !messenger(shown) || reason != REASON_CLICK
                && reason != REASON_APP_CANCEL && reason != REASON_APP_CANCEL_ALL) return;
        Notification notification = shown.getNotification();
        if (Notification.CATEGORY_CALL.equals(notification.category)
                || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0
                || notification.extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION)) return;
        long now = System.currentTimeMillis();
        // The chat was opened on this phone, not on a linked computer: that
        // counts as answered, for this person only.
        boolean here = reason == REASON_CLICK || InMessenger.now(this);
        Contacts.change(this, notification.extras.getCharSequence(Notification.EXTRA_TITLE),
                person -> {
                    if (here && person.since > 0) person.answered(now);
                    else person.read(now);
                });
    }
}
