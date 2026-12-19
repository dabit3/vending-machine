# Try Devin for Android (archived)

These notes describe the [archived client](../README.md). They are not part of the web development workflow.

Native Kotlin and Jetpack Compose app. It uses the existing Convex functions and Clerk's native Android SDK; it does not run the web app in a WebView.

## Build and run

Install JDK 17 and the Android SDK with platform 36, build-tools, and platform-tools. Set `ANDROID_HOME` or set `sdk.dir` in an untracked `local.properties` file. From this directory:

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n ai.trydevin.app/.MainActivity
```

The minimum device API is 26. The default build (`-PtrydevinBackend=prod`) connects to production. Do not use it for destructive admin smoke tests or live Stripe operations.

### Development backend

Expose the repository's development `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` to Gradle as environment variables using your secret manager. Do not commit those values. The Clerk secret key is not needed to build or run the app.

```sh
./gradlew -PtrydevinBackend=dev :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n ai.trydevin.app.dev/ai.trydevin.app.MainActivity
```

The development build has a separate application ID so it doesn't share production sign-in state or replace the production app.

Clerk **Native API** must be enabled on the selected Clerk instance. Configure the `convex` JWT template with `email` and `email_verified`, and match the Clerk issuer in Convex. To test protected flows, use an approved test account with the relevant participant, organizer, or system-admin permissions.

HTTPS links from `trydevin.ai` can be pasted on Home or scanned in the app. Android's automatic link opening additionally requires the deployed `https://trydevin.ai/.well-known/assetlinks.json` to include `ai.trydevin.app` and the SHA-256 fingerprint of the signing certificate. Until then, exercise the handler explicitly:

```sh
adb shell am start -a android.intent.action.VIEW -d https://trydevin.ai/get-started -n ai.trydevin.app/.MainActivity
```

## Historical web coverage

Android's shared Compose theme lives in `Design.kt` and `Ui.kt`. Android bundles IBM Plex Mono from the web and uses Inter as an open-license substitute for General Sans; Fontshare permits embedding General Sans but not redistribution of the raw font through a public source repository. Font licenses are in `app/src/main/res/raw/`.

| Web routes | Archived Android surface |
| --- | --- |
| `/`, `/sign-in`, `/sign-up` | Home, eligible/starred/managed lists, QR scan, Clerk account and theme menu |
| `/[slug]`, `/[slug]/qr` | Event eligibility, Markdown, email/X/domain claims, one/all blocks, QR display |
| `/claim/[token]`, `/pickup/[token]` | One-time claims, pickup, terminal states and receipts |
| `/my-codes`, `/get-started`, `/privacy`, `/terms` | Claimed codes, onboarding and legal screens |
| `/admin`, `/admin/events/new`, `/admin/events/[id]` | Control room, attendee search, event form, status, attendees, codes, organizers |
| `/admin/events/[id]/walkup`, `/wu/[slug]` | Walk-up dispenser, token status/revocation and pickup QR |
| `/admin/admins`, `/admin/blacklist` | System-admin directory and blacklist |
| `/admin/codes`, `/admin/codes/new` | Stripe library, standalone generation, batch details, attach and retry |
