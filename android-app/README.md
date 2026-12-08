# MyEarning AI — Android Phase 1

Android-first control center for a personal digital publishing business.

## Included
- Home dashboard with honest zero-state metrics
- Research Center with locally saved opportunity ideas
- Book Publishing Studio workflow preview
- Digital Product Studio workflow preview
- Approval Center and Sales & Finance empty states
- Settings with automation paused by default and a $0 budget cap
- Local preferences for saved research ideas and pause state

## Not connected yet
- No Gemini API or other AI service
- No background cloud automation
- No Google Drive or Sheets connection
- No Amazon KDP, Payhip or Gumroad integration
- No automatic publishing, purchases, paid promotion, refunds or withdrawals

Public publishing and financial actions must always require the user's confirmation.

## Build
Open the android-app folder in Android Studio. Use JDK 17 and Android SDK 35. Gradle plugin and Kotlin versions are declared in the project build files.

Application ID: com.myearning.ai
Version: 0.1.0
Minimum Android: 8.0 (API 26)

## Privacy
Phase 1 requests no network permission and stores only research ideas and the automation pause preference locally. Do not add secrets or credentials to source control.
