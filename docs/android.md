# Android app

`apps/android` is a small app without libraries that shows the live website in Android's WebView. Website updates therefore appear by themselves; only changes to the app itself need a new installation. It needs Android 8 or newer and no Google services.

## Install

On the phone, open the website, then **Settings → Android app → Download the app** (`/back-on-track.apk`), open the file and allow the browser to install apps. Sign in inside the app; its storage is separate from the phone's browser.

The sign-in link in the e-mail opens in the app when Android has verified the website (`/.well-known/assetlinks.json`). Otherwise copy the link without tapping it and paste it into the sign-in window, or share it to Back on Track.

## What the app adds

`apps/web/src/native-app.ts` gives the page the browser functions a WebView lacks: notifications, saving files and printing. While a Pomodoro phase runs or an answer is being written, a foreground service with a wake lock keeps the page running with the screen off, shown as a permanent notification. Closing the app from the recent apps list ends it.

## Limits

- Web Push goes through Google and does not reach the app. Notifications the page makes itself (timer, answers, daily overview) work.
- Web search and ILIAS import need the browser extension, which runs on a computer.
- The app needs a connection to open.

## Build

`npm run build:android` needs the Android SDK (`build-tools`, one platform) and a JDK 17 or newer, and writes the APK and `assetlinks.json` to `apps/web/public`. The next website build includes them. Raise `code` in `apps/android/version.json` for every release; installed apps then offer the update in Settings.

The signing key is in `~/.config/back-on-track` (`android.keystore` and `android.password`), outside the project. **Back it up.** Android refuses updates signed with another key; without it the app has to be uninstalled and set up again.
