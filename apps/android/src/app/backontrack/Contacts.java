package app.backontrack;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import java.time.ZoneId;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The picked people, on this phone only: the alarm has to work while the
 * encrypted vault is locked. Names and times are kept, never a text.
 */
final class Contacts {
    static final String[] MESSENGERS = {"org.thoughtcrime.securesms", "im.molly.app"};
    private static final String PEOPLE = "people";
    /** How soon a pause on another device lets the messages out. */
    private static final long RECHECK = 5 * Reminder.MINUTE;
    private static final int MAX = 50;
    /** Other names seen since the app started, to pick from; never stored. */
    private static final Deque<String> seen = new ArrayDeque<>();

    /** Whom the alarm was tried out for; nothing is waiting then. */
    private static String trial;

    interface Change {
        void apply(Reminder person);
    }

    private Contacts() {}

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("contacts", Context.MODE_PRIVATE);
    }

    /** Everyone picked; who waited when the messenger was opened no longer does. */
    private static List<Reminder> read(Context context) {
        List<Reminder> people = stored(context);
        long first = 0;
        for (Reminder person : people)
            if (person.since > 0 && (first == 0 || person.arrived < first)) first = person.arrived;
        long entered = first == 0 ? 0 : InMessenger.entered(context, first);
        for (Reminder person : people)
            if (person.entered(entered)) {
                Notices.cancelReminder(context, person.name);
                Notices.cancelMessage(context, person.name);
            }
        return people;
    }

    private static List<Reminder> stored(Context context) {
        List<Reminder> people = new ArrayList<>();
        try {
            JSONArray rows = new JSONArray(store(context).getString(PEOPLE, "[]"));
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.getJSONObject(i);
                Reminder person = new Reminder(row.getString("name"));
                settings(person, row);
                person.lastMessage = row.optLong("lastMessage");
                person.lastCall = row.optLong("lastCall");
                person.lastAnswer = row.optLong("lastAnswer");
                person.since = row.optLong("since");
                person.arrived = row.optLong("arrived", person.since);
                person.next = row.optLong("next");
                person.alarms = row.optInt("alarms");
                person.read = row.optBoolean("read");
                person.ask = row.optBoolean("ask");
                times(row.optJSONArray("known"), person.known);
                times(row.optJSONArray("news"), person.unheard);
                // Written before version 8, which knows every message.
                if (row.optBoolean("unheard")) person.unheard.add(person.lastMessage);
                people.add(person);
            }
        } catch (JSONException broken) {
            // Written by this class only.
        }
        return people;
    }

    private static void times(JSONArray stored, List<Long> times) {
        if (stored != null)
            for (int i = 0; i < stored.length(); i++) times.add(stored.optLong(i));
    }

    private static void settings(Reminder person, JSONObject row) {
        person.minutes = Math.max(1, Math.min(24 * 60, row.optInt("minutes", 60)));
        // A page from before this setting leaves it out.
        person.seconds = Math.max(1, Math.min(600, row.optInt("seconds", person.seconds)));
        person.quietFrom = Math.floorMod(row.optInt("quietFrom", 23 * 60), 24 * 60);
        person.quietTo = Math.floorMod(row.optInt("quietTo", 8 * 60), 24 * 60);
    }

    private static JSONArray json(List<Reminder> people) {
        JSONArray rows = new JSONArray();
        try {
            for (Reminder person : people)
                rows.put(new JSONObject()
                        .put("name", person.name).put("minutes", person.minutes)
                        .put("seconds", person.seconds)
                        .put("quietFrom", person.quietFrom).put("quietTo", person.quietTo)
                        .put("lastMessage", person.lastMessage).put("lastCall", person.lastCall)
                        .put("lastAnswer", person.lastAnswer).put("since", person.since)
                        .put("arrived", person.arrived)
                        .put("next", person.next).put("alarms", person.alarms)
                        .put("read", person.read).put("ask", person.ask)
                        .put("known", new JSONArray(person.known))
                        .put("news", new JSONArray(person.unheard)));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return rows;
    }

    /**
     * Announces and reminds of what may be heard now, saves, and sets the alarm
     * for what is due first. Both wait for the end of study time. `alarm`:
     * Android just woke the app, so the network works.
     */
    private static void write(Context context, List<Reminder> people, boolean alarm) {
        ZoneId zone = ZoneId.systemDefault();
        long now = System.currentTimeMillis();
        long studyUntil = StudyTime.until(context);
        boolean elsewhere = StudyTime.elsewhere(context, now);
        boolean stale = StudyTime.stale(context, now);
        boolean missed = StudyTime.missed(context);
        boolean rang = false;
        long first = 0;
        for (Reminder person : people) {
            long wake = person.wakeUp(zone);
            // Only study time can hold these back: is there any right now?
            if (person.announceAt(now, zone) == now || wake > 0 && wake <= now) {
                long again = 0;
                if (stale) {
                    if (alarm || !missed) StudyTime.ask(context);
                    // A sleeping phone has no network outside of alarms.
                    again = now + (missed && !alarm ? 1000 : Reminder.MINUTE);
                } else if (now >= studyUntil) {
                    if (!person.unheard.isEmpty()) {
                        Notices.messages(context, person.name, person.unheard);
                        person.unheard.clear();
                    }
                    Reminder.Action action = person.due(now, studyUntil, zone);
                    if (action != Reminder.Action.NONE)
                        Notices.remind(context, person.name, action == Reminder.Action.ALARM,
                                (now - person.since) / Reminder.MINUTE, person.seconds,
                                InMessenger.now(context));
                    rang |= action == Reminder.Action.ALARM;
                } else again = elsewhere ? Math.min(studyUntil, now + RECHECK) : studyUntil;
                if (again > 0 && (first == 0 || again < first)) first = again;
            }
            for (long at : new long[] {
                person.announceAt(now, zone), person.wakeUp(zone)})
                // Study time is looked at when it is due: it may end early.
                if (at > now && (first == 0 || at < first)) first = at;
        }
        store(context).edit().putString(PEOPLE, json(people).toString()).commit();
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent wake = Events.intent(context, Events.WAKE, "");
        if (first == 0) alarms.cancel(wake);
        else if (android.os.Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms())
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, first, wake);
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, first, wake);
        if (rang) Question.show(context);
    }

    /** Changes one person if they are picked; `name` as the messenger shows it. */
    static synchronized boolean change(Context context, CharSequence name, Change change) {
        List<Reminder> people = read(context);
        String key = Reminder.key(name);
        for (Reminder person : people)
            if (Reminder.key(person.name).equals(key)) {
                change.apply(person);
                // What is shown is out of date once it is answered, the chat
                // was opened, or a new wait has begun.
                if (person.since == 0
                        || (person.read ? person.next > 0 : person.alarms == 0))
                    Notices.cancelReminder(context, person.name);
                if (person.since == 0 || person.read)
                    Notices.cancelMessage(context, person.name);
                write(context, people, false);
                return true;
            }
        return false;
    }

    /** The page's word on study time; 0 when none runs, which lets messages and alarms out. */
    static synchronized void study(Context context, long until, boolean own) {
        StudyTime.told(context, until, own);
        write(context, read(context), false);
    }

    static synchronized void afterAsking(Context context, Runnable keep) {
        keep.run();
        write(context, read(context), false);
    }

    /** Rings as it would for this person. */
    static synchronized void test(Context context, String name) {
        Reminder rings = new Reminder(name);
        for (Reminder person : read(context))
            if (Reminder.key(person.name).equals(Reminder.key(name))) rings = person;
        Notices.remind(context, name, true, 60, rings.seconds, false);
        trial = name;
        Question.show(context);
    }

    /** Whom an alarm rang for since the screen last asked; nobody while studying. */
    static synchronized List<Reminder> toAsk(Context context) {
        List<Reminder> asked = new ArrayList<>();
        if (StudyTime.until(context) <= System.currentTimeMillis())
            for (Reminder person : read(context))
                if (person.ask && person.since > 0) asked.add(person);
        if (trial != null) asked.add(new Reminder(trial));
        return asked;
    }

    /** The question was seen; it comes back with the next alarm. */
    static synchronized void asked(Context context, Reminder person) {
        if (person.since == 0) trial = null;
        else change(context, person.name, now -> now.ask = false);
    }

    static synchronized void saw(CharSequence name) {
        String text = name == null ? "" : name.toString().replaceAll("[\\p{Cf}\\p{Cc}]", "").trim();
        if (text.isEmpty()) return;
        seen.remove(text);
        seen.addFirst(text);
        if (seen.size() > 20) seen.removeLast();
    }

    /** Reminds of everyone who is due, and plans the next time. */
    static synchronized void remind(Context context) {
        Question.watch(context);
        write(context, read(context), true);
    }

    /** The page's list of people with their settings; times are kept. */
    static synchronized void save(Context context, String text) {
        List<Reminder> before = read(context);
        List<Reminder> after = new ArrayList<>();
        try {
            JSONArray rows = new JSONArray(text);
            for (int i = 0; i < Math.min(MAX, rows.length()); i++) {
                JSONObject row = rows.getJSONObject(i);
                String name = row.getString("name").trim();
                String key = Reminder.key(name);
                if (key.isEmpty() || name.length() > 200) continue;
                Reminder person = new Reminder(name);
                for (Reminder old : before)
                    if (Reminder.key(old.name).equals(key)) person = old;
                int minutes = person.minutes;
                settings(person, row);
                // A waiting reminder follows the new time.
                if (person.since > 0 && person.alarms == 0 && person.next > 0
                        && person.minutes != minutes)
                    person.next = person.since + person.minutes * Reminder.MINUTE;
                boolean twice = false;
                for (Reminder other : after) twice |= Reminder.key(other.name).equals(key);
                if (!twice) after.add(person);
            }
        } catch (JSONException broken) {
            return;
        }
        for (Reminder old : before)
            if (!after.contains(old)) {
                Notices.cancelReminder(context, old.name);
                Notices.cancelMessage(context, old.name);
            }
        write(context, after, false);
    }

    static synchronized JSONObject state(Context context) {
        SignalListener.reconnect(context);
        try {
            boolean installed = false;
            for (String messenger : MESSENGERS)
                installed |= context.getPackageManager()
                        .getLaunchIntentForPackage(messenger) != null;
            return new JSONObject()
                    .put("access", SignalListener.allowed(context))
                    .put("listening", SignalListener.listening())
                    .put("nameless", SignalListener.nameless())
                    .put("overlay", android.provider.Settings.canDrawOverlays(context))
                    .put("usage", InMessenger.allowed(context))
                    .put("installed", installed)
                    .put("people", json(read(context)))
                    .put("seen", new JSONArray(seen));
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** Opens the messenger; the app itself if there is none. */
    static Intent messenger(Context context) {
        for (String messenger : MESSENGERS) {
            Intent intent = context.getPackageManager().getLaunchIntentForPackage(messenger);
            if (intent != null) return intent;
        }
        return new Intent(context, MainActivity.class);
    }
}
