# Kino for TV

A native TV app for Kino, in React Native ([react-native-tvos](https://github.com/react-native-tvos/react-native-tvos)).
It talks to the Kino server's API and plays video in the TV's own player
(ExoPlayer on Android, AVPlayer on Apple TV), so nothing loads Kino's web pages.

| Platform | Status |
| --- | --- |
| Android TV, Google TV | Builds here and in CI (`kino-tv.apk`) |
| Fire TV (Fire OS) | The same APK; Fire OS is Android |
| Apple TV | Builds in CI for the tvOS simulator (unsigned). A real Apple TV needs it signed with an Apple developer account |
| Fire TV (Vega OS), LG webOS, Samsung Tizen | Planned |

## What it does

- Connects to a server by address, signs in (with two-factor codes), and picks a profile on this TV, with PINs.
- Home: the focused title's artwork and details above Continue watching, recommendations, My list and recently added.
- Search, each movie and TV library, and title pages with seasons and episodes, My list and watched.
- The player: plays the file as it is when the TV can decode it (checked against the TV's own decoders),
  and the server's converted stream when not. Subtitles, audio tracks, resume, skip intro, next episode,
  and the dashboard's Now playing (an admin can message or stop it).
- Live TV: the channel list with what's on, and Up and Down to change channel.

## Building

```sh
npm install            # also patches the TV Gradle plugin for Gradle 9 (scripts/postinstall.mjs)
npx tsc --noEmit
cd android && ./gradlew assembleRelease
```

The APK is `android/app/build/outputs/apk/release/app-release.apk`. It's signed with the
committed debug key, so each build installs over the last.

Needs Node 24 and the Android SDK. Gradle runs on JDK 21, which it downloads if this machine lacks it (`android/gradle/gradle-daemon-jvm.properties`), and installs NDK 27.1.12297006 when the SDK licenses are accepted.
