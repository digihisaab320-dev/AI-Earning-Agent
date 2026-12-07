# MyEarning AI — Android Agent Control Center

Android-first control center for autonomous digital publishing workflows.

## Current Android foundation
- Home dashboard, Research and Studios navigation
- Approval Center with local review decisions
- Sales & Finance local ledger for user-entered actual records
- Settings with automation paused by default and a $0 budget cap
- XAUUSD manual trade journal (no order execution)
- Autonomy-first workflow/readiness screens for Book, Digital Product and YouTube Shorts

## Important current limitation
The Book, Digital Product and Shorts screens now describe the intended autonomous workflow, but the AI engine is not connected. The app does not yet perform live research, generate manuscripts/product files/videos, schedule cloud jobs, or publish to external platforms. Do not interpret a workflow stage or local approval item as a completed agent task.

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
