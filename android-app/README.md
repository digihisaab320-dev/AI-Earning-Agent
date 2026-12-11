# MyEarning AI — Android Agent Control Center

Android-first control center for the MyEarning AI Worker. Application ID: `com.myearning.ai`.

## Current Android foundation
- Home dashboard, Research, Studios, More and Approval Center navigation
- Email account registration/sign-in, email verification, password reset and resend verification UI
- Per-account encrypted session token storage using Android Keystore; account-scoped local workspace preferences
- Per-user Gemini/OpenAI provider setup and server-side credential encryption
- Server readiness, pause/resume and emergency-stop controls
- Account-scoped Sales & Finance ledger for manually recorded or imported actual entries
- XAU/USD indicative market snapshot screen, manual trade journal and strict NO TRADE state unless future broker-grade validation is implemented
- Book, Digital Product, Shorts and App Opportunity studio screens

## Backend status
- Cloudflare Worker is deployed at `https://myearning-ai-backend.digitalhisaab-app.workers.dev`.
- D1-backed authenticated account API, email verification/password reset, per-user provider credentials, readiness, account-scoped jobs/settings/sales, audit trail and legacy-owner migration endpoint are implemented.
- Registration is allowlisted through `TRUSTED_ACCOUNT_EMAILS` and capped at three total accounts. Keep that variable private and add only intended addresses.
- Server-side provider keys are encrypted with `USER_CREDENTIALS_ENCRYPTION_KEY`; the app never receives plaintext keys.
- The worker test suite passed in the latest recorded CI run. Android unit tests passed in the latest recorded Android build job; APK packaging was still running when this status was recorded.

## Automation and content limitations
- Automation defaults to paused. Enabling it is an explicit account action.
- The Worker uses the Asia/Riyadh schedule and serial queue controls; Android WorkManager is only a periodic client-side sync helper (15-minute minimum interval, network and battery constraints apply). It is not a guarantee of continuous background execution.
- Daily Shorts, digital-product and book schedule planners/jobs exist, but every output still needs fact, rights, originality and quality review.
- Shorts export uses an on-device Media3 slideshow with English device TTS and captions; it is not AI-generated video footage. Device-level MP4 export validation is still required before production claims.
- Book and digital-product files can be generated/exported, but marketplace publishing is not automated. No Payhip/Etsy/Gumroad listing, payment processor or payout integration is claimed.
- App Opportunity Studio is a research/workflow surface; automated Android project generation, build verification and Play publishing are not yet a completed end-to-end capability.
- Sales & Finance includes actual entries recorded in the app/Worker ledger. No payment processor/webhook import is currently claimed.
- XAUS market data is indicative spot/intraday context, not Exness tradable bid/ask or broker OHLC. The trading screen deliberately remains NO TRADE; no strategy has passed realistic backtesting, spread validation or broker feed validation. No MT5 login or order execution exists.
- No guaranteed earnings, guaranteed trades, 24/7 execution, or automatic public publishing is promised.

## Owner data migration
- Legacy owner data migration is explicit and must be performed only after signing in to the intended owner account.
- The Worker requires the server-side `OWNER_MIGRATION_TOKEN` secret. The Android migration screen asks for the matching token; do not share it in chat.
- Migration copies legacy data into the owner account and preserves the legacy source records. Verify the migration report before enabling automation.

## Safety and budget
- No paid API, subscription, promotion, marketplace expense, publishing, pricing, refund, withdrawal or legal declaration without the user's explicit approval.
- AI provider API usage may incur charges under the user's own provider account; the app does not promise free model inference.
- No secrets or credentials are stored in source control or the APK.
- No automated trading or broker login.

## Build
Open `android-app` in Android Studio with JDK 17 and Android SDK 35.

- Application ID: `com.myearning.ai`
- Version: `0.3.0` (version code 3)
- Minimum Android: 8.0 (API 26)
