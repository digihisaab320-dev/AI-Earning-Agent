# MyEarning AI Agent Worker

This is a small orchestration service, not a 24/7 always-on research crawler. It runs scheduled jobs through Cloudflare Cron Triggers and stores job state, audit events and bounded JSON artifacts in D1.

## Safety model
- Server-side secrets only: `GEMINI_API_KEY` and a random `APP_ACCESS_TOKEN`. Never put either in Android resources, Git, app preferences or chat.
- The Android app receives a separate access token through a later secure setup flow.
- Generation creates drafts only. Reviewing/approving content does not publish it.
- Publishing adapters are intentionally absent. Public upload, account changes, price changes and payments require separate explicit user approval and supported official APIs.
- Trend RSS is a weak discovery signal, not evidence of sales or validated customer demand. Output is always marked non-publishable until human fact, rights and final media checks pass.
- Books and digital products have no fixed quantity cap per studio. Daily demand research queues only distinct candidates supported by available evidence and remaining shared capacity. The shared safety ceiling defaults to 20 total jobs/day across Shorts, books and products; it is a ceiling, not a promised output count. Quota errors fail closed; no paid fallback is configured.
- Every daily task is placed in one priority queue and processed sequentially: at most one heavy generation job runs at a time. The AI selector assigns priority to book/product opportunities; the daily Short is also queued. Stale worker leases are recovered only after 60 minutes.
- Shorts produce a five-scene script/plan; Android renders original slide visuals plus device TTS to MP4. This is not photorealistic AI video or stock footage.
- Books are exported by Android as Markdown, PDF and EPUB in a ZIP. Digital product files are packaged in a ZIP.
- The backend is a scaffold until a Cloudflare account, D1 and server-side secrets are configured. No jobs run before deployment.
- A server-side pause flag defaults to paused. Cron triggers do nothing until the user unpauses from Android. The emergency stop blocks scheduled generation; clearing it leaves automation paused until separately resumed. Manual generation endpoints are disabled so the user only reviews finished work.

## Cloudflare setup (later, with the user)
1. Create a Cloudflare account and confirm the Workers Free plan is selected. Do not add a paid plan or billing commitment.
2. Create a D1 database named `myearning-agent` in the Cloudflare dashboard and copy its database ID.
3. Create a Cloudflare API token with the minimum account permissions needed to edit Workers scripts and D1 databases. Do not use the Global API Key.
4. Add these three GitHub repository Actions secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`. The guarded workflow deploys the Worker and applies `schema.sql`; it skips if these are absent.
5. Add `GEMINI_API_KEY` and a newly generated random `APP_ACCESS_TOKEN` as Worker **Secret** values in Cloudflare Dashboard → Workers & Pages → myearning-agent → Settings → Variables and Secrets. Do not add them as plaintext vars or to GitHub.
6. In Worker settings, confirm the single Cron Trigger `*/15 * * * *`. The Worker converts UTC to `Asia/Riyadh` itself: planning and sequential work run from 06:00 through 23:45 Saudi local time, and the daily report is finalized at 00:00. Tasks are not run concurrently; priority is selected from research evidence.
7. Verify `GET /health` reports configured. Then enter the Worker HTTPS URL and the same app access token in the Android Agent Connection screen. Test the connection before enabling automation.

If Cloudflare asks for a paid plan or billing commitment at any stage, stop and ask before proceeding. No YouTube, store or marketplace credentials are needed for this initial generation-only phase.

The Worker + D1 design avoids a separate R2 bucket or paid storage service. Cloudflare Free limits still apply: D1 has a 500 MB per-database size limit, 2 MB maximum row size, and daily read/write quotas. Artifacts are capped below 1.8 MB each. No paid plan or paid fallback should be enabled without explicit consent.

## Multi-user rollout status

- Added email/password registration and login with PBKDF2 password hashing, opaque 30-day sessions, hashed session-token storage and logout revocation.
- Added per-user Gemini/OpenAI provider selection and encrypted API-key storage. The API never returns provider key material.
- Provider-key encryption requires a Worker Secret named `USER_CREDENTIALS_ENCRYPTION_KEY` containing a base64-encoded 32-byte random key. Do not create it until the multi-user migration and deployment are reviewed; losing it makes saved provider keys undecryptable. Back it up securely outside GitHub.
- New accounts currently have separate identity, session, provider credential and default safety-setting rows. Existing jobs/schedules/control endpoints are still on the legacy owner-only shared schema and must NOT be exposed to registered users yet. User-scoped job migration, fair multi-user scheduler, Android login/provider screens, email verification and password recovery are still pending. This branch is not production-ready and must not be deployed yet.
- Registration currently does not verify mailbox ownership and there is no password-reset flow. Add both before public launch, plus abuse/rate-limit protections and security review.

## API
- `POST /v1/auth/register` with `{"email":"...","password":"at-least-12-characters"}` — create account and return session.
- `POST /v1/auth/login` — create a new session.
- `POST /v1/auth/logout` — revoke current session.
- `GET /v1/auth/me` — return current user.
- `GET /v1/providers` — return selected provider and configuration status, never the key.
- `PUT /v1/providers` with `{"provider":"gemini|openai","apiKey":"..."}` — encrypt and save that user's provider key.
- `POST /v1/providers/test` — test the saved provider key without returning it.
- `DELETE /v1/providers` — delete the current user's provider configuration.

- `GET /health` — non-sensitive configuration status.
- `GET /v1/control` and `POST /v1/control` with `{"paused":true|false}` — read/update server-side pause; bearer auth required.
- `GET /v1/jobs` — latest jobs; bearer auth required.
- `GET /v1/schedule` — authenticated Saudi-local schedule, daily queue and completion report.
- `POST /v1/jobs` — intentionally disabled (403); all generation must enter through the autonomous sequential queue.
- `GET /v1/jobs/:id` — job and artifact.
- `POST /v1/jobs/:id/review` with `{"decision":"approve|reject"}` — records content review only; does not publish.

The worker reads Google Trends RSS from the US, UK, Canada, Australia and India, plus Google Books catalog metadata for book research. These are discovery signals only, not verified sales demand. The default model is `gemini-3.8-flash`; Google lists a Free tier, but Free-tier prompts and outputs may be used to improve Google products. Do not connect a paid billing account or enable paid fallback; send only public-topic research and non-sensitive draft material after the user has been informed. Model availability and quotas may change. See https://ai.google.dev/gemini-api/docs/pricing.
