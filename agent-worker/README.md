# MyEarning AI Agent Worker

This is a small orchestration service, not a 24/7 always-on research crawler. It runs scheduled jobs through Cloudflare Cron Triggers and stores job state, audit events and bounded JSON artifacts in D1.

## Safety model
- Server-side secrets only: `GEMINI_API_KEY` and a random `APP_ACCESS_TOKEN`. Never put either in Android resources, Git, app preferences or chat.
- The Android app receives a separate access token through a later secure setup flow.
- Generation creates drafts only. Reviewing/approving content does not publish it.
- Publishing adapters are intentionally absent. Public upload, account changes, price changes and payments require separate explicit user approval and supported official APIs.
- Trend RSS is a weak discovery signal, not evidence of sales or validated customer demand. Output is always marked non-publishable until human fact, rights and final media checks pass.
- The daily job cap is deliberately small. Quota errors fail closed; no paid fallback is configured.
- Shorts produce a five-scene script/plan; Android renders original slide visuals plus device TTS to MP4. This is not photorealistic AI video or stock footage.
- Books are exported by Android as Markdown, PDF and EPUB in a ZIP. Digital product files are packaged in a ZIP.
- The backend is a scaffold until a Cloudflare account, D1 and server-side secrets are configured. No jobs run before deployment.
- A server-side pause flag defaults to paused. Cron triggers do nothing until the user unpauses from Android.

## Cloudflare setup (later, with the user)
1. Create a Worker named `myearning-agent`.
2. Create a D1 database named `myearning-agent`; run `schema.sql`.
3. Replace the D1 `database_id` in `wrangler.toml` with the actual ID.
4. Configure Worker secrets `GEMINI_API_KEY` and `APP_ACCESS_TOKEN`. Generate the access token randomly; do not reuse a password.
5. Deploy with Wrangler. Configure Cron Triggers for 05:00 UTC daily (08:00 Saudi Arabia) and 06:00 UTC on the first day of each month.
6. Verify `GET /health` reports configured, then connect the Android client in a dry-run. No publishing credentials are requested.

The Worker + D1 design avoids a separate R2 bucket or paid storage service. Cloudflare Free limits still apply: D1 has a 500 MB per-database size limit, 2 MB maximum row size, and daily read/write quotas. Artifacts are capped below 1.8 MB each. No paid plan or paid fallback should be enabled without explicit consent.

## API
- `GET /health` — non-sensitive configuration status.
- `GET /v1/control` and `POST /v1/control` with `{"paused":true|false}` — read/update server-side pause; bearer auth required.
- `GET /v1/jobs` — latest jobs; bearer auth required.
- `POST /v1/jobs` with `{"studio":"shorts|book|product"}` — create a draft job; agent selects the topic.
- `GET /v1/jobs/:id` — job and artifact.
- `POST /v1/jobs/:id/review` with `{"decision":"approve|reject"}` — records content review only; does not publish.

The worker reads Google Trends RSS from the US, UK, Canada, Australia and India, plus Google Books catalog metadata for book research. These are discovery signals only, not verified sales demand. The default model is `gemini-3.8-flash`; Google lists a Free tier, but Free-tier prompts and outputs may be used to improve Google products. Do not connect a paid billing account or enable paid fallback; send only public-topic research and non-sensitive draft material after the user has been informed. Model availability and quotas may change. See https://ai.google.dev/gemini-api/docs/pricing.
