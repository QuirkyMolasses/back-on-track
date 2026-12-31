# Android app

`apps/android` is a small app without libraries that shows the live website in Android's WebView. Website updates therefore appear by themselves, and the app updates itself (below). It needs Android 8 or newer and no Google services.

## Install

On the phone, open the website, then **Mobile → Download the app** (`/back-on-track.apk`), open the file and allow the browser to install apps. Sign in inside the app; its storage is separate from the phone's browser.

The sign-in link in the e-mail opens in the app when Android has verified the website (`/.well-known/assetlinks.json`). Otherwise copy the link without tapping it and paste it into the sign-in window, or share it to Back on Track.

## What the app adds

`apps/web/src/native-app.ts` gives the page the browser functions a WebView lacks: notifications, saving files and printing. While a Pomodoro phase runs or an answer is being written, a foreground service with a wake lock keeps the page running with the screen off, shown as a permanent notification. Closing the app from the recent apps list ends it.

## Reading the web

The assistant searches and opens pages in the app without the browser extension (since 1.6). `WebPages.java` downloads them without cookies, only over https and only from public addresses, checked by name and by IP address at every redirect. `packages/domain/src/web-reader.ts` turns them into text and search results, the same code as in the extension. When the search engine answers with a check page, an invisible WebView without access to the app loads its results page, as the extension does in a background tab. `webReaders` in `apps/web/src/web-search.ts` picks the phone or the extension; nothing else in the app knows the difference.

## Updates

Every build writes its number to `/android.json`. The app compares it twice a day and ten minutes after it was used, loads a newer APK and installs it over itself while it is not in use (`Updater.java`). The user allows this once in **Settings → Android app**. Android 12 and newer then install without a question, at most once in 30 seconds; older versions show a notification to confirm. Android checks the signing key. Google Play Protect, on phones that have it, may refuse; such phones need the download.

## Reminders for Signal

`SignalListener` reads the notifications of Signal (and Molly): name, time, and whether it is a message or a call. It never reads the text. Only people picked in **Mobile → Reminders for Signal** are kept, in the app's own storage, not in the vault: the alarm has to work while the vault is locked. `Reminder.java` holds the rules, tested by `apps/android/test/ReminderTest.java`.

- Every new message is announced at once with a notification of its own ("… wrote to you") and the phone's notification sound. `Sound.java` plays all sounds as an alarm clock does, not through the notification: silent mode, the settings of the channel and Android's quieting of repeated notifications do not touch them. The alarm volume is raised while a sound plays if it is too low, and set back afterwards. Only "Do not disturb" with total silence mutes alarms of every app. While Pomodoro study time runs, the announcement waits until the time is up, paused or stopped; overtime no longer holds it back. The page tells the phone when study time ends (`studying`), so the phone keeps to it even if the page is gone. For a timer on another device, that device stores the end on the server, encrypted (`packages/domain/src/study-signal.ts`, table `study_signals`); `StudyTime.java` fetches it when a message arrives or an alarm is due, also while the app is closed, again every minute while a message waits, and when the screen goes on, so the end of studying elsewhere shows within about a minute. The device with the timer confirms it every two minutes; without that for five minutes the phone takes it for closed and lets the messages out. Without a connection the last known end counts. The phone learns the key the first time the app is opened and unlocked. Quiet hours hold announcements back too. Alarms, the quiet question and the question on the screen wait for study time in the same way (`Contacts.write`).
- While Signal is open on the screen, messages and alarms are shown without sound and vibration (`InMessenger.java`). Android tells which app is open only with usage access, which the settings ask for; without it everything sounds as usual.
- Opening a person's chat on this phone counts as answering that person, and nobody else. Android does not tell which chat is open; the app knows it because Signal then takes that chat's notification away, either touched or while Signal is on the screen. With Signal not on the screen it was read on a linked computer. If Signal's notification was swiped away before, opening the chat cannot be seen and the message goes on waiting. Without usage access only touching the notification counts.
- A message waits an hour (adjustable per person); further messages do not restart it.
- Still unread: an alarm with the alarm sound and a strong vibration. It comes back after half the waiting time, then a quarter and so on, and every five minutes once that is shorter (60 → 30, 15, 7.5, 5, 5 …), until the chat is opened or the message counts as answered. It rings for 30 seconds (1 to 600, adjustable per person) or until the notification is opened, swiped away or answered with a button; afterwards the notification stays without a sound.
- The first time the screen is on after an alarm, `Question.java` asks "Did you answer …?" on the whole screen, over the lock screen too: **Yes, answered** ends the reminder, **Open Signal** leaves it as it is, **Not yet** keeps the alarms coming, also when the chat was already opened. It needs Android's permission to appear on top of other apps; without it the question is a notification. It asks once per alarm.
- Read on a linked computer: one quiet question. Swiping a notification away does not count as reading, and a message that Signal shows again counts as unread again.
- **Answered** ends it, as does an answer typed into the notification. The app cannot see answers written in Signal, only that the chat was opened.
- Quiet hours (23:00–08:00 at first) move a reminder to their end.
- After an update Android sometimes does not connect the listener again; the app asks for it whenever it wakes up or opens. The settings say so while it is missing, and when Signal hides names, so that nobody can be recognized.
- Groups, muted chats and messages that arrive in an open chat are not seen.

**Checking it.** `npm run check:android` tries all of this on a running virtual phone, with stand-ins for Signal and the website: messages during and after study time here and on another device, deep sleep, a closed device, the alarm, the question and quiet hours. Run it before releasing a new app.

## Light with morning alarms

**Mobile → Light with your alarm** (off at first) turns on the flashlight when an alarm rings and brightens it to full within 30 seconds to 15 minutes. `WakeLight.java` asks Android for the next alarm (`getNextAlarmClock`), which works for every clock app that shows its alarm in the status bar and needs no permission. Android announces every change, so each alarm and each snooze is planned after the one before it. Only alarms within the chosen times (04:00–12:00 at first) get the light. The settings stay on the phone; the rules are in `Dawn.java`.

- Dimming needs Android 13 and a flashlight with levels. Others turn on at full brightness; the settings say so.
- The light goes off five seconds after the alarm falls silent, by its notification, by the flashlight tile, or ten minutes after full brightness. Another app cannot see that an alarm was stopped, only that no alarm sound plays any more; an alarm that only vibrates therefore needs the notification or the time limit.
- While an app uses the camera, the flashlight is not available.

## Restricted settings

Android blocks notification access for apps installed from a file until **App info → ⋮ → Allow restricted settings**.

## Limits

- Web Push goes through Google and does not reach the app. Notifications the page makes itself (timer, answers, daily overview) work. Touching one while the app is open only changes its page (1.17 or newer), as the service worker does in a browser: loading the address would end what the page is doing.
- Filling in application forms and the ILIAS import need the browser extension, which runs on a computer.
- The app needs a connection to open.

## Build

`npm run build:android` needs the Android SDK (`build-tools`, one platform) and a JDK 17 or newer, and writes the APK and `assetlinks.json` to `apps/web/public`. The next website build includes them. Raise `code` in `apps/android/version.json` for every release; installed apps then update themselves. A device with an older app keeps working with the newer website: `native-app.ts` treats newer bridge functions as optional.

The signing key is in `~/.config/back-on-track` (`android.keystore` and `android.password`), outside the project. **Back it up.** Android refuses updates signed with another key; without it the app has to be uninstalled and set up again.
