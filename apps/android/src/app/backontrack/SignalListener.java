package app.backontrack;

import android.app.Notification;
import android.app.Person;
import android.content.ComponentName;
import android.content.Context;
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
    static ComponentName component(Context context) {
        return new ComponentName(context, SignalListener.class);
    }

    static boolean allowed(Context context) {
        String enabled = Settings.Secure.getString(
                context.getContentResolver(), "enabled_notification_listeners");
        return enabled != null && Arrays.asList(enabled.split(":"))
                .contains(component(context).flattenToString());
    }

    private static boolean messenger(StatusBarNotification shown) {
        return Arrays.asList(Contacts.MESSENGERS).contains(shown.getPackageName());
    }

    @Override
    public void onListenerConnected() {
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
        long time = shown.getPostTime();
        boolean own = false;
        CharSequence sender = title;
        if (bundles != null) {
            List<Notification.MessagingStyle.Message> messages =
                    Notification.MessagingStyle.Message.getMessagesFromBundleArray(bundles);
            if (!messages.isEmpty()) {
                Notification.MessagingStyle.Message last = messages.get(messages.size() - 1);
                time = last.getTimestamp();
                own = own(last, extras);
                if (!own && last.getSender() != null) sender = last.getSender();
            }
        }
        long at = time;
        boolean answered = own;
        Contacts.Change change = person -> {
            // An answer typed into the notification itself is shown in it.
            if (answered) {
                if (person.since > 0 && at >= person.since) person.answered(at);
            } else person.message(at);
        };
        if (!Contacts.change(this, title, change) && !Contacts.change(this, sender, change))
            Contacts.saw(title);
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
        Contacts.change(this, notification.extras.getCharSequence(Notification.EXTRA_TITLE),
                person -> person.read(now));
    }
}
