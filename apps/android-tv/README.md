# Kino for Android TV

A small Android TV app that opens your Kino server full screen and drives it with the remote.

It is the Kino web app in a WebView, so it is always the same version as your server and needs no updates of its own. Kino sees that it is running in the app and turns on TV mode:
- **Moving around:** the arrows move between items, OK selects, and Back closes what's open or goes back a page.
- **Leaving:** on Home, Back leaves the app.
- **Remote keys:** play/pause, fast-forward, rewind and the channel buttons work in the player and in Live TV.
- **Menu button:** opens Kino's settings, if your remote has one.
- **Screen:** the TV stays awake while something is playing.

## Installing

1. Download `kino-android-tv.apk` from the latest [release](https://github.com/GrantM28/kino/releases/latest).
2. Copy it to the TV and open it. Either:
   - put it on a USB stick and open it with a file manager, or
   - use an app such as *Downloader* or *Send Files to TV*.
3. Allow installing apps from that source when Android TV asks.
4. Open **Kino** from the apps row.
5. Enter your server's address, the one you open in a browser, like `192.168.1.8:8092`, and sign in.

To use a different server later, go to **Settings → Appearance → Kino for Android TV → Change server**.

It runs on Android TV, Google TV and Fire TV, version 7.0 or newer.

## Building

Install the Android SDK, with Android Studio or the command-line tools, and JDK 17 or newer. Then:

```sh
cd apps/android-tv
./gradlew assembleRelease
```

The APK is written to `app/build/outputs/apk/release/app-release.apk`. Release builds are signed with the debug key, so they install as they are. To publish your own build, sign it with your own key: add a `signingConfigs` block in `app/build.gradle`.

GitHub Actions builds the app for every change under `apps/android-tv/`, and attaches the APK to each published release.
