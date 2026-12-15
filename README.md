# MyEarning AI

Private Android-first digital business assistant backed by a Cloudflare Worker and D1 database. This is a personal-use app for up to three separate accounts, not a public Play Store release project.

## Components
- `android-app/` — Android app source. Application ID: `com.digihisaab.aiearningagent`; Kotlin namespace: `com.myearning.ai`.
- `agent-worker/` — Cloudflare Worker API, scheduler, Gemini orchestration, account isolation, research feeds, approval and publishing safeguards.
- `.github/workflows/android-build.yml` — permanent signed release APK build and package/signature verification.
- `.github/workflows/deploy-agent-worker.yml` — manual-only Worker deployment and additive D1 migrations.

## Current content sequence
- Two digital products.
- One YouTube Short.
- One YouTube long video.
- Repeat, one heavy task at a time.
- Two eBooks per account every 30 days, outside the main sequence.
- Worker Cron runs every 15 minutes; the Android app does not need to stay open for server-side scheduled work.

## Research and monitoring
- Research tab uses public Google Trends RSS signals from US, UK, Canada, Australia and India.
- Research signals are discovery clues only; they do not prove buyer intent, competitor sales or income.
- Gemini quota monitor distinguishes quota errors from transient 5xx errors and estimates the next daily reset at midnight Pacific, displayed in Saudi local time.
- The Worker cannot inspect Google Cloud Billing status or guarantee free-tier eligibility. Confirm billing is disabled and the project is eligible for Free Tier in Google AI Studio before enabling generation.

## Safety
- Gemini Free Tier only; OpenAI generation and paid fallback are blocked.
- Never enable Cloud Billing to solve a quota issue.
- Each account has its own passphrase/session, Gemini key, jobs, settings and publishing connections.
- Generated content requires human review. Approval and publishing are separate actions; no automatic public publishing.
- No income or sales are guaranteed.

## Release and rollout
- Keep the same application ID and permanent signing certificate for in-place Android updates.
- Increase versionCode for each release.
- PR CI must pass before merge. The signed release workflow then builds and verifies the APK.
- Worker production deployment is manual-only. Merging a PR does not deploy or apply production D1 migrations.
- Verify the deployed Worker, Cron, D1 migrations, OAuth connections and real-device media output before considering a release complete.

See [Android app documentation](android-app/README.md) and [Worker documentation](agent-worker/README.md) for details.
