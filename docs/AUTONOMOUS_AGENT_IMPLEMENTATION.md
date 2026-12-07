# MyEarning AI — Autonomous Agent Implementation Plan

## Product rule
The user should not have to invent topics, write titles/descriptions, outline chapters, or manually prepare product files. Agents research and create complete deliverables independently. The user reviews previews and approves or rejects. Publishing, spending, account changes, and financial actions always require separate explicit approval.

## Confirmed operating constraints
- Android is the primary interface.
- Zero-budget by default. No paid API, subscription, cloud host, advertising spend, or marketplace fee without explicit approval.
- One English YouTube Short candidate per day, 40 seconds, mixed but coherent topics.
- Books: no fixed per-day, per-week or per-month production target. The daily demand screen may generate as many distinct book candidates as evidence, quality checks and remaining free-tier job capacity genuinely support.
- Digital products: no fixed per-day, per-week or per-month production target. The daily demand screen may generate as many distinct products as evidence, customer-problem clarity, quality checks and remaining free-tier job capacity genuinely support.
- One Android app opportunity researched and progressed per month; app building/testing is planned monthly, while public Play Store release always requires separate explicit user approval.
- Books and digital products are chosen from evidence, not from a required user prompt.
- Public publishing must remain behind an explicit approval gate.
- No fabricated demand, sales, reviews, citations, or performance claims.
- No automatic money movement or trading execution.

## Architecture target
1. Android app: dashboard, agent status, run history, full previews, approval center, pause/resume and audit history. No manual content-entry forms as the default.
2. Agent service: provider-neutral API; accepts a studio and schedule, returns structured job state and finished artifacts. API keys stay in server-side secrets, never in the APK or Git.
3. Research adapters: permitted search/trend/catalog sources with source URL, retrieval time, and evidence notes. Reject stale, inaccessible, or unsupported evidence.
4. Creation pipeline:
   - Book: demand validation -> outline -> chapter drafting -> references/fact check -> originality review -> proofread -> EPUB/PDF and cover brief.
   - Digital product: customer problem -> demand/competition validation -> complete files -> functional QA -> preview images and listing copy.
   - Shorts: daily trend scan -> channel-fit selection -> factual script -> original visuals/voice/captions -> render -> audio/visual/copyright QA.
5. Artifact storage: private, user-controlled storage; short-lived download links; source/evidence metadata and version history.
6. Approval service: item-level review decisions and audit records. Approve content for review only; publishing requires a separate confirmation showing platform, account, title, price and destination. Emergency stop blocks new scheduled and manual jobs; clearing it does not resume automation.
7. Scheduler: one daily Shorts run, daily demand-screened batches of books and digital products with no arbitrary per-studio quantity cap; the selector chooses only genuinely distinct opportunities and generation stops when evidence is weak, quality is insufficient, or the shared configurable free-tier safety budget is reached (default 20 total jobs/day across all studios). Separately, the Android App Opportunity workflow targets one app per month (research, selection, build and test); this monthly app workflow is not yet implemented in the worker. Apply duplicate-topic screening, daily quota guard, pause switch and emergency stop. Android WorkManager is only a client reminder/sync mechanism, not a 24/7 cloud worker.
8. Publishing adapters: implement only after the target platform's official API and terms support the intended action. Where no supported publishing API exists, prepare a ready-to-upload package and guide the user; do not automate browser workarounds that violate terms.

## Phased implementation
### Phase A — Android autonomy-first experience
Replace manual book/product/Shorts forms with agent status, workflow stages, run history and finished-artifact approvals. Keep integration states honest. This phase must not claim that AI jobs run.

### Phase B — Secure AI/research backend
Choose a genuinely usable free-tier model and permitted search source after checking current quotas, data-use terms and availability. Add a backend interface, secrets handling, structured outputs, retries, rate limits and cost guardrails. Do not put provider keys in Android resources, SharedPreferences, source files or APK.

### Phase C — Creation and QA
Generate complete deliverables and store them with metadata. Run deterministic file checks and independent fact/originality checks. Do not send incomplete artifacts to Approval Center.

### Phase D — Preview and approvals
Display the actual manuscript/product files/video preview, evidence and QA results. Approve/reject/regenerate actions must affect a real job record and be auditable.

### Phase E — Publishing
Connect YouTube and selected selling/publishing platforms only after the user completes OAuth/account authorization. Use official supported APIs. Request a separate final approval for every public release and any price change.

## Current implementation status (2026-12-07)

### Code now added (not yet deployed or fully device-verified)
- Cloudflare Worker API in `agent-worker/src/index.js`: bearer authentication, Google Trends RSS discovery, Google Books catalog lookup, Gemini server-side generation, D1 job/audit records and bounded JSON artifacts, demand-sized book/product batches and daily Short schedule, shared configurable daily quota guard and server-side pause control.
- D1 schema includes job history, audit log, daily limits and an automation pause flag defaulting to paused.
- Android API client stores the Worker access token encrypted with Android Keystore. The credential preference file is excluded from Android cloud backup/device transfer.
- Studios can request jobs, show generated previews and record content approve/reject decisions. Content approval never authorizes publishing.
- Android exports books as Markdown/PDF/EPUB in a ZIP and digital products as a ZIP.
- Android Media3 renderer creates a 9:16 MP4 from five original designed scene slides, captions and English device TTS; it validates the rendered duration around 40 seconds.
- WorkManager polls the backend periodically (15-minute minimum interval) when connected and local automation is unpaused; Android notifications are permission-gated.
- Worker unit/syntax CI has passed.

### Not complete / blocked on setup and verification
- Cloudflare Worker and D1 are not deployed; the D1 ID is a placeholder. R2 was removed so the storage path stays D1-only. No AI job can run until the user completes the later setup walkthrough and supplies the required secrets directly to Cloudflare.
- Gemini API quotas, availability and free-tier data-use terms can change. Only public, non-sensitive topic data may be sent after the user accepts the provider terms. No paid fallback is configured.
- Research sources are limited to trend/catalog signals; they do not establish actual sales or purchase intent.
- The Short renderer uses original typographic/graphic slides, not AI-generated or licensed stock footage. Device export, narration timing, playback and file-share QA are still required.
- Fact-checking, rights/originality review and final human approval remain outstanding for each deliverable.
- Publishing OAuth/API adapters, pricing changes, store listing creation and public uploads are not implemented.
- App Opportunity Studio and actual finance/sales integrations remain separate future work.
- The Android build must pass after the latest commits and the APK must be installed and tested on the user's device before calling this release complete.

No real scheduled or manual agent generation is running until the Worker is deployed and configured. A local screen, job blueprint or placeholder is not evidence of completed generation.

## First required user action later
When the secure backend design and free-tier provider have been verified, give the user a simple Android/Google account setup walkthrough. Never ask them to paste API keys, passwords, OAuth codes or recovery secrets into chat. Store credentials only in the intended secure secret manager and test with a non-publishing dry run first.


## Verified zero-budget integration constraints (checked 2026-12-07)

### Candidate control-plane hosting
Cloudflare Workers Free is a plausible lightweight control plane, not a video-rendering host:
- 100,000 requests/day, 128 MB memory, 10 ms CPU per HTTP/Cron invocation, and up to five Cron Triggers per account.
- Waiting for network fetches does not count toward CPU time, but CPU-heavy processing must stay within the 10 ms Free limit.
- Cron invocation wall-clock duration is capped at 15 minutes.
- D1 Free usage is subject to daily read/write limits; requests fail when those limits are exceeded.
- R2 has included free monthly usage, but onboarding includes an R2 subscription/checkout step. Do not assume unlimited or permanently zero-cost storage.
Sources: Cloudflare Workers limits https://developers.cloudflare.com/workers/platform/limits/ ; D1 FAQ https://developers.cloudflare.com/d1/reference/faq/ ; R2 setup https://developers.cloudflare.com/r2/get-started/

### Candidate text-generation provider
Gemini Developer API currently offers a limited Free tier for selected models, but the official pricing page explicitly says Free-tier content is used to improve Google's products. Paid-tier content is not used for product improvement. Therefore:
- Never send passwords, personal records, account secrets, private customer data or sensitive user content.
- Treat free-tier generation as a provisional option for public-topic research and original draft generation only, after a clear disclosure and user acceptance.
- Do not claim free-tier service is production-grade or guaranteed; quotas and model availability can change.
Source: https://ai.google.dev/gemini-api/docs/pricing

### Shorts media pipeline
- Android Media3 Transformer supports image inputs, overlays, effects and export, so a 9:16 video can be rendered on-device without a paid video-rendering service.
- Android TextToSpeech can synthesize narration to a file, subject to installed engine/voice availability.
- Pexels API is currently not a dependable dependency: its public API page reports new API key issuance is paused. If a key already exists, default limits are 200 requests/hour and 20,000/month, with attribution requirements.
Sources: https://developer.android.com/media/implement/editing-app ; https://developer.android.com/reference/android/speech/tts/TextToSpeech ; https://www.pexels.com/api/

### YouTube publishing
YouTube Data API video uploads require a registered Google Cloud project and OAuth authorization for write operations. Default video upload quota is 100 uploads/day, but this does not remove the separate OAuth, API policy, channel authorization or user-approval requirements.
Sources: https://developers.google.com/youtube/data/getting-started ; https://developers.google.com/youtube/v3/docs/videos/insert

### Implementation consequence
Keep the Android app responsible for final media rendering, preview, local file export and user-facing approvals. Keep any hosted service limited to orchestration, small structured job state, provider calls and signed artifact metadata. Add a strict spend guard, provider quota tracking, retry/backoff and a fail-closed state. Do not begin a paid operation or publish action automatically. The app must clearly mark a deliverable as incomplete if media assets, narration, sources, rendering or QA are missing.


## Demand-based quantity policy (updated 2026-12-07)

- Removed the former fixed candidate caps of 2 books and 3 digital products per daily run.
- Each daily book/product research run asks the selector to return only as many distinct, evidence-supported opportunities as the remaining shared daily job capacity permits.
- The shared safety ceiling defaults to 20 total jobs/day across Shorts, books and products (configurable with `MAX_DAILY_JOBS`). This is a free-tier/cost-protection ceiling, not a promised production quantity or a per-studio quota.
- Low evidence, duplicate topics, weak differentiation, provider quota exhaustion, or incomplete generation can result in fewer items or zero items. The system must never pad output to hit a number.
- Zero-budget mode remains strict: no paid fallback, no automatic upgrade, and no extra spending when free quotas are exhausted.
- Quantity does not bypass review: every finished item still needs quality review and separate explicit user approval before public publishing.
