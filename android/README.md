# Try Devin for Android

Native Kotlin and Jetpack Compose app. It uses the existing Convex functions and Clerk's native Android SDK; it does not run the web app in a WebView.

## Build and run

Install JDK 17 and the Android SDK with platform 36, build-tools, and platform-tools. Set `ANDROID_HOME` or set `sdk.dir` in an untracked `android/local.properties` file. From `android/`:

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n ai.trydevin.app/.MainActivity
```

The minimum device API is 26. The default build connects to the production Convex deployment and uses Try Devin's Clerk publishable key. To use a test deployment, supply both `-PconvexUrl=…` and `-PclerkPublishableKey=…`. Do not use production for destructive admin smoke tests or live Stripe operations.

Clerk **Native API** must be enabled on the selected Clerk instance. Configure the `convex` JWT template with `email` and `email_verified`, and match the Clerk issuer in Convex. To test protected flows, use an approved test account with the relevant participant, organizer, or system-admin permissions.

HTTPS links from `trydevin.ai` can be pasted on Home or scanned in the app. Android's automatic link opening additionally requires the deployed `https://trydevin.ai/.well-known/assetlinks.json` to include `ai.trydevin.app` and the SHA-256 fingerprint of the signing certificate. Until then, exercise the handler explicitly:

```sh
adb shell am start -a android.intent.action.VIEW -d https://trydevin.ai/get-started -n ai.trydevin.app/.MainActivity
```

## Parity checklist

When a web route, public backend contract, branding, or claim rule changes, review this table, update both native apps in the same change or linked follow-ups, and run the applicable attendee and admin smoke tests against a test deployment. This checklist is not automated enforcement.

| Web routes | Android surface to review |
| --- | --- |
| `/`, `/sign-in`, `/sign-up` | Home, eligible/starred/managed lists, QR scan, Clerk account and theme menu |
| `/[slug]`, `/[slug]/qr` | Event eligibility, Markdown, email/X/domain claims, one/all blocks, QR display |
| `/claim/[token]`, `/pickup/[token]` | One-time claims, pickup, terminal states and receipts |
| `/my-codes`, `/get-started`, `/privacy`, `/terms` | Claimed codes, onboarding and legal screens |
| `/admin`, `/admin/events/new`, `/admin/events/[id]` | Control room, attendee search, event form, status, attendees, codes, organizers |
| `/admin/events/[id]/walkup`, `/wu/[slug]` | Walk-up dispenser, token status/revocation and pickup QR |
| `/admin/admins`, `/admin/blacklist` | System-admin directory and blacklist |
| `/admin/codes`, `/admin/codes/new` | Stripe library, standalone generation, batch details, attach and retry |
