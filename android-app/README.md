# MyEarning AI — Android App

Android control center for the private MyEarning AI Cloudflare Worker.

## App identity
- Android application ID: `com.digihisaab.aiearningagent`
- Kotlin namespace: `com.myearning.ai`
- Current planned release: `0.10.4` (version code 14)
- Minimum Android: 8.0 (API 26)
- Updates must retain the same application ID and permanent signing certificate.

## Main navigation
- Home dashboard
- Research — authenticated public trend discovery from Google Trends RSS (US, UK, Canada, Australia and India), with timestamp/source labels and explicit limitations.
- Studios — Digital Product, YouTube Shorts/Long Video, and monthly eBook workflows.
- More — Account & AI, Approval Center, Published History, Sales & Finance, settings and other utilities.

## Automation behavior
- Shared generation order: two digital products, one YouTube Short, one YouTube long video; then repeat.
- Only one heavy generation task runs at a time. The next task starts only after the active task reaches review-ready or a terminal outcome.
- Two eBooks per account are scheduled every 30 days, outside the main sequence.
- Worker Cron runs every 15 minutes. The Android app does not need to remain open for server-side scheduled work, but actual progress depends on a deployed Worker, enabled Cron, valid account session/provider setup and available free quota.
- Gemini Free Tier only. No OpenAI generation, paid fallback, billing activation or auto-recharge.
- Quota monitor distinguishes recorded quota errors from transient 5xx errors. Daily reset is an estimate based on midnight Pacific Time and is shown in Saudi local time; exact RPM/TPM/RPD remaining quota is not reliably exposed by Gemini.

## Accounts and privacy
- Three private accounts are supported. Each account has its own passphrase/session, Gemini key, jobs, schedules, research access, publishing integrations and local workspace.
- The Android session token is protected by Android Keystore. Plaintext provider keys are never returned to the app; Worker-side credentials are encrypted.
- API keys from the same Google Cloud project share that project's quota even if separate keys are used.
- Cross-account duplicate protection stores fingerprints/signatures, not other accounts' raw drafts.

## Review and publishing
- Generated content enters the Approval Center. Approval records the review decision; it is not itself a publish action.
- YouTube and Gumroad integrations are implemented in the app/Worker code. Real use requires valid per-account OAuth connections and correctly configured Cloudflare secrets.
- Publishing requires a separate explicit user action. Verify final facts, copyright, rights, pricing, privacy setting and media quality before publishing.
- YouTube videos are assembled locally from scenes, graphics/captions and device TTS; this is not photorealistic generative video footage.
- Ready-to-review media/export files are prepared on the Android device when Approval Center or the matching Studio loads the jobs. Long-video rendering then runs in a foreground service and can continue if the app is backgrounded; WorkManager currently handles result notifications, not unattended media rendering before the user opens the app.
- Digital product exports are packaged files; successful export verification does not prove marketplace demand or sales.

## Known limitations / remaining verification
- Public trend feeds are discovery signals only; they do not prove buyer intent, competitor sales, conversion or income.
- Research feed availability and regional coverage can vary; the UI must show source-unavailable or evergreen fallback states rather than inventing live trends.
- Marketplace sales webhooks and automatic payout reconciliation are not claimed; the Sales & Finance ledger is based on recorded/imported actual entries.
- Long-video and Shorts media output must be inspected on a real Android device before any public upload.
- Production end-to-end verification is required after manual Worker deployment and the signed APK installation. CI success alone does not prove Cloudflare secrets, OAuth callbacks, D1 state or provider quotas are correct.

## Build and release
Open `android-app` in Android Studio with JDK 17 and Android SDK 35.

The signed release workflow verifies:
- Package ID remains `com.digihisaab.aiearningagent`.
- Version code increments for in-place updates.
- APK signature matches the permanent upload keystore.
- Unit tests pass before release packaging.

Do not install debug QA APKs over the personal-use release app. Use only the permanent signed release APK for normal updates.
