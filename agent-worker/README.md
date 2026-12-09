# MyEarning AI Agent Worker

A Cloudflare Worker + D1 orchestration service for autonomous draft generation. It is not a 24/7 always-on crawler. Cron runs every 15 minutes, uses the Saudi local schedule, and processes one heavy generation task globally at a time.

## Safety and operating model

- New accounts use verified email/password registration and opaque 30-day sessions. Passwords are PBKDF2-hashed; session tokens are stored hashed in D1 and revoked on logout or password reset. Unverified accounts cannot sign in or call authenticated APIs.
- Every user's jobs, schedules, limits, audit records, controls and provider credentials are scoped by their account ID. Android local workspaces, finance records, ideas, trade journal, pause settings and sync notification history use a per-account preference namespace.
- Strict zero-cost generation policy: Gemini Free Tier only. OpenAI API generation is blocked, OpenAI keys cannot be saved or selected, and there is no paid fallback, auto-recharge or paid-credit path. Each account can save its own Gemini key, encrypted with a Worker Secret; keys are never returned to Android and are never shared with another account.
- Gemini generation and provider connection tests remain fail-closed unless `GEMINI_FREE_TIER_ONLY=true`. Set that flag only after verifying the key belongs to a Google project with Cloud Billing disabled and free-tier-only access. If the free quota is exhausted or the provider returns a quota error, work pauses/queues; it must not switch to a paid tier. Cloudflare/Brevo infrastructure still has separate service limits and may have costs, so the entire ecosystem is not guaranteed permanently free.
- Generation creates drafts only. Approving a draft does not publish it. Publishing adapters are intentionally absent; uploads, account changes, price changes and payments require separate explicit user approval and supported official APIs.
- Trend RSS and Google Books catalog metadata are discovery signals, not verified sales demand. Output remains non-publishable until human fact, rights and final media checks pass.
- The user queue schedules one 40-second five-scene Short daily, books on a three-day cadence, and demand-based digital product opportunities. Each user has a daily job ceiling (MAX_DAILY_JOBS, default 20); a shared sequential queue and fair account rotation avoid concurrent heavy jobs. Actual output depends on evidence, provider quota and free Worker capacity.
- The server-side automation pause defaults to paused. The user must configure a provider and explicitly unpause from Android. Emergency stop blocks scheduled generation; clearing it leaves automation paused until separately resumed.
- The legacy owner queue and data remain in place until the owner migration is explicitly run. The migration copies data into the owner's account, preserves legacy rows, preserves the existing Gemini key, and pauses legacy automation to prevent duplicate processing. The migration is idempotent and requires a private one-time token.
- Android renders Short slide visuals plus device TTS to MP4. Books are exported as Markdown, PDF and EPUB in a ZIP; digital product files are packaged in a ZIP. This is not photorealistic AI video or stock footage.

## Private owner-first access

- Registration is invite-only. For the initial launch, set the Worker Secret `TRUSTED_ACCOUNT_EMAILS` to only the owner's email address. Later, add up to two friends' email addresses to the same secret; no app redesign or database change is needed. The Worker rejects registration when this secret is missing or malformed, rejects every non-allowlisted address, and enforces a hard maximum of three total accounts.
- Existing account login is not affected by the allowlist. Keep this list private in Cloudflare Worker Secrets; never put it in the Android app or repository.
- The global duplicate guard is active from the first account and checks Shorts, books and digital products across accounts. It backfills up to the 150 most recent historical drafts once, then stores only one-way fingerprints and hashed text shingles. Raw content is not copied between accounts or returned by the duplicate-check service. Similarity checks are heuristic, so human review remains necessary.

## Required Cloudflare configuration

The production deployment workflow is manual-only (`workflow_dispatch`); merging a pull request does not deploy or run production D1 migrations. Before production rollout, the following must be configured in Cloudflare Dashboard → Workers & Pages → myearning-ai-backend → Settings → Variables and Secrets:

1. TRUSTED_ACCOUNT_EMAILS — Worker Secret containing one comma-separated email address for the owner at launch. Add up to two friends later. Both registration and sign-in are restricted to this allowlist.
2. GEMINI_FREE_TIER_ONLY — plain-text Worker variable set to `true` only after the selected Google project is verified to have Cloud Billing disabled and free-tier-only access. Leave unset/false until that check is complete; the Worker otherwise blocks Gemini generation and provider tests.
3. USER_CREDENTIALS_ENCRYPTION_KEY — Worker Secret, base64 encoding of exactly 32 random bytes. Back it up securely outside GitHub. Losing it makes saved user provider keys undecryptable.
4. OWNER_MIGRATION_TOKEN — Worker Secret, random value of at least 32 characters. Enter it only in the app's owner migration screen when copying the original owner's data.
5. BREVO_API_KEY — Worker Secret for transactional verification and password-reset emails. Use a Brevo API key; never put it in the app or repository.
6. AUTH_EMAIL_FROM — plain-text email address registered and verified as a sender in Brevo. Optional AUTH_EMAIL_NAME defaults to "MyEarning AI"; optional AUTH_PUBLIC_URL sets the public Worker origin used in email links.
7. Keep the existing GEMINI_API_KEY Worker Secret until the owner migration has been completed and verified.
8. APP_ACCESS_TOKEN is legacy-only. New account APIs use user sessions and do not require a new global token.

Email delivery uses Brevo's transactional email API. A Brevo sender must be registered and verified; domain authentication is recommended for reliable delivery. The Worker refuses new registrations when the email service is not configured. Only token hashes are stored in D1. Verification links expire after 24 hours; reset links expire after 1 hour; both are single-use. Password reset revokes every active session for that account.

Also required:
- D1 database named myearning-agent.
- GitHub Actions repository secrets: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID.
- Cloudflare API token with minimum Workers Scripts Edit and D1 Edit permissions; never use the Global API Key.
- Cron Trigger */15 * * * *.

The deployment workflow applies schema.sql and migrations/0002_user_scoped_data.sql plus the repeat-safe migrations/0003_email_verification_password_recovery.sql before deploying. Do not manually run the deployment workflow or apply production migrations until the feature branch is reviewed and the owner has explicitly approved the rollout.

## Current rollout status

- Implemented on feature/multi-user-ai-providers: account registration/login/logout, rate limits, PBKDF2 password hashing, per-user session auth, encrypted multiple provider keys, primary/fallback selection, provider tests, per-user v2 jobs/schedule/control APIs, per-user daily limits, fair sequential scheduling, owner-data migration and Android account/provider screens.
- Android local workspaces and history are namespaced by account; first sign-in claims existing local-only preferences once, then clears the unscoped preference file so another account cannot inherit them.
- Automated checks cover schema and migration isolation, repeat-safe owner migration, authentication/rate limits, provider-key privacy, Gemini/OpenAI generation and fallback, user job isolation and scheduler fairness.
- Email ownership verification and password recovery are implemented on the feature branch. New registrations require a verified Brevo transactional sender; password reset uses one-time, expiring links and revokes existing sessions. Do not advertise unrestricted public registration until the email provider is configured and end-to-end delivery and security checks pass.
- The feature branch has not been merged or deployed. Production D1 data and the live Worker have not been changed. Do not publish the APK until Android tests/build and deployed end-to-end checks pass.

## API

### Account and provider APIs

- POST /v1/auth/register with {"email":"...","password":"at-least-12-characters"} — create an unverified account and send a verification email; no session is issued yet.
- GET /v1/auth/verify?token=... (email link) — show an explicit confirmation form; POST /v1/auth/verify consumes the token so email link scanners cannot verify accounts just by prefetching the URL. The link expires after 24 hours and is single-use.
- POST /v1/auth/resend-verification with {"email":"..."} — request another verification email.
- POST /v1/auth/login — create a new session only after email verification.
- POST /v1/auth/forgot-password with {"email":"..."} — request a one-hour password reset link (generic response avoids account enumeration).
- GET /v1/auth/reset?token=... (email link) — show the password reset form; form submission updates password and revokes all sessions.
- POST /v1/auth/logout — revoke the current session.
- GET /v1/auth/me — return current user.
- GET /v1/providers — return selected provider, optional fallback and available provider names; never returns keys.
- PUT /v1/providers with {"provider":"gemini","apiKey":"..."} — encrypt and save that user's Gemini Free Tier key. OpenAI is rejected.
- PUT /v1/providers/selection accepts Gemini only; OpenAI primary/fallback selection is rejected. No paid provider fallback is allowed.
- POST /v1/providers/test — test the saved Gemini key only when `GEMINI_FREE_TIER_ONLY=true`; otherwise the request is blocked without making a provider call.
- DELETE /v1/providers?provider=gemini — delete the user's Gemini key. DELETE /v1/providers deletes all keys for the current user.
- POST /v2/owner-migration — owner-session only, requires the private X-Owner-Migration-Token header; copies legacy owner data additively and pauses the legacy queue.

### Sales and actual revenue APIs

- GET /v2/sales — return only this account's actual sales ledger entries and per-currency totals (sales minus refunds, fees and expenses).
- POST /v2/sales — record an actual manual or imported entry in integer minor currency units. Imported entries require an external reference and are deduplicated per account/channel/reference. No estimated revenue is accepted.
- Marketplace webhooks and Android sales dashboard are not yet implemented. See docs/SELLING_CHANNEL_RESEARCH.md for the first-channel assessment; Payhip is the leading zero-monthly-fee candidate, but its documented API does not currently create/upload products.

### User-scoped automation APIs

All /v2/* endpoints require the current user's bearer session.

- GET /v2/control and POST /v2/control with {"paused":true|false} — read/update that user's automation pause.
- GET /v2/jobs — list only that user's jobs.
- GET /v2/jobs/:id — read only a job owned by that user.
- POST /v2/jobs/:id/review with {"decision":"approve|reject"} — records content review only; does not publish.
- GET /v2/schedule — that user's Saudi-local schedule, queue and daily report.
- POST /v2/jobs — intentionally disabled (403); generation enters only through the autonomous queue.

### Health and legacy routes

- GET /health — non-sensitive status; configured is true only when D1 and a valid 32-byte credential-encryption secret are present.
- Legacy /v1/jobs, /v1/control and /v1/schedule remain for the owner-only queue during staged migration. New Android builds use the account-session /v2/* routes.

The Worker reads Google Trends RSS from the US, UK, Canada, Australia and India, plus Google Books catalog metadata for book research. These are discovery signals only, not verified sales demand. Gemini defaults to gemini-2.5-flash. Model availability and free-tier quotas may change. Generation must pause when free quota is unavailable; never enable a paid tier to continue. Send only public-topic research and non-sensitive draft material.
