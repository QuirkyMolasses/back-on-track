package org.thoughtcrime.securesms;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Person;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Shows and removes a message as Signal does: --es who NAME, --es time MS or none. */
public class Post extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(
                "messages", "Messages", NotificationManager.IMPORTANCE_LOW));
        String who = intent.getStringExtra("who");
        String time = intent.getStringExtra("time");
        if (time == null) {
            manager.cancel(who.hashCode());
            return;
        }
        Person me = new Person.Builder().setName("Me").setKey("me").build();
        Person sender = new Person.Builder().setName(who).setKey(who).build();
        manager.notify(who.hashCode(), new Notification.Builder(context, "messages")
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle(who)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setStyle(new Notification.MessagingStyle(me)
                        .addMessage("text", Long.parseLong(time), sender))
                .build());
    }
}
