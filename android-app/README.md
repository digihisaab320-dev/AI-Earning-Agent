# MyEarning AI — Android Agent Control Center

Android-first control center for autonomous digital publishing workflows.

## Current Android foundation
- Home dashboard, Research and Studios navigation
- Approval Center with local review decisions
- Sales & Finance local ledger for user-entered actual records
- Settings with automation paused by default and a $0 budget cap
- XAUUSD manual trade journal (no order execution)
- Autonomy-first workflow/readiness screens for Book, Digital Product and YouTube Shorts

## Autonomous workflow implementation status
- Agent Worker scaffold is in `agent-worker/`: authenticated API, D1 job/audit schema, D1 artifact storage, Gemini server-side adapter, multi-region trend/catalog research, daily Short + digital-product jobs and monthly book jobs, and server-side pause control.
- Android stores the Worker access token encrypted with Android Keystore and excludes its preferences from Android backup.
- Book exports: Markdown, PDF and EPUB packaged in a ZIP.
- Digital product exports: generated files packaged in a ZIP.
- Shorts export: on-device Media3 slideshow MP4 with English device TTS, captions and 40-second duration validation.
- WorkManager checks for ready drafts periodically (15-minute minimum, not guaranteed exact timing) when the phone has network access and automation is unpaused; notifications require Android notification permission.
- The server-side pause flag defaults to paused and is controlled from Settings. The Android pause switch updates both local state and the Worker when connected. Emergency stop blocks both manual and scheduled generation; clearing it leaves the system paused.
- The backend is not deployed and no provider/account credentials have been configured. Therefore no real AI jobs or scheduled jobs are running yet.
- Trend RSS and book-catalog signals are discovery hints, not proof of sales demand. Fact, rights and quality review remain mandatory.
- The Short renderer currently creates original designed slides, not AI-generated/stock footage. It must pass device-level export tests before being treated as production-ready.
- Content approval is separate from public publishing. No publishing adapter is implemented.

## Autonomy architecture and roadmap
See docs/AUTONOMOUS_AGENT_IMPLEMENTATION.md.

## Safety and budget
- Default budget is $0.
- No paid API, subscription, hosting, promotion or marketplace expense without explicit user approval.
- Publishing, pricing, financial actions and account changes require separate approval.
- No secrets or credentials in source control or the APK.
- No automated trading or broker login.

## Build
Open the android-app folder in Android Studio. Use JDK 17 and Android SDK 35.

Application ID: com.myearning.ai
Version: 0.1.0
Minimum Android: 8.0 (API 26)
