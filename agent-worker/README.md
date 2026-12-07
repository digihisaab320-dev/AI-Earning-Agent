# MyEarning AI Agent Worker

This is a small orchestration service, not a 24/7 always-on research crawler. It runs scheduled jobs through Cloudflare Cron Triggers and stores job state in D1 and JSON artifacts in R2.

## Safety model
- Server-side secrets only: `GEMINI_API_KEY` and a random `APP_ACCESS_TOKEN`. Never put either in Android resources, Git, app preferences or chat.
- The Android app receives a separate access token through a later secure setup flow.
- Generation creates drafts only. Reviewing/approving content does not publish it.
- Publishing adapters are intentionally absent. Public upload, account changes, price changes and payments require separate explicit user approval and supported official APIs.
- Trend RSS is a weak discovery signal, not evidence of sales or validated customer demand. Output is always marked non-publishable until human fact, rights and final media checks pass.
- The daily job cap is deliberately small. Quota errors fail closed; no paid fallback is configured.
- Shorts currently produce a script and scene plan, not a playable video. Book/product outputs are structured text artifacts; final EPUB/PDF/CSV/ZIP packaging and QA remain app-side work.

## Cloudflare setup (later, with the user)
1. Create a Worker named `myearning-agent`.
2. Create a D1 database named `myearning-agent`; run `schema.sql`.
3. Create an R2 bucket named `myearning-agent-artifacts`.
4. Replace the D1 `database_id` in `wrangler.toml` with the actual ID.
5. Configure Worker secrets `GEMINI_API_KEY` and `APP_ACCESS_TOKEN`. Generate the access token randomly; do not reuse a password.
6. Deploy with Wrangler. Configure Cron Triggers for 05:00 UTC daily (08:00 Saudi Arabia) and 06:00 UTC on the first day of each month.
7. Verify `GET /health` reports configured, then connect the Android client in a dry-run. No publishing credentials are requested.

The free tier has limits and provider quotas may change. No paid plan or paid fallback should be enabled without explicit consent. R2 setup may ask for account billing details even when usage remains within included free allowances; stop and ask the user before any paid commitment.

## API
- `GET /health` — non-sensitive configuration status.
- `GET /v1/jobs` — latest jobs; bearer auth required.
- `POST /v1/jobs` with `{"studio":"shorts|book|product"}` — create a draft job; agent selects the topic.
- `GET /v1/jobs/:id` — job and artifact.
- `POST /v1/jobs/:id/review` with `{"decision":"approve|reject"}` — records content review only; does not publish.

The worker reads Google Trends RSS and Google Books catalog metadata. Neither is sufficient alone to claim demand. The Gemini free tier may use submitted prompts/content to improve provider products; send only public-topic research and non-sensitive draft material, after the user has been informed.
