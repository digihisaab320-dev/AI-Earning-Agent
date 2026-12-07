# MyEarning AI — Autonomous Agent Implementation Plan

## Product rule
The user should not have to invent topics, write titles/descriptions, outline chapters, or manually prepare product files. Agents research and create complete deliverables independently. The user reviews previews and approves or rejects. Publishing, spending, account changes, and financial actions always require separate explicit approval.

## Confirmed operating constraints
- Android is the primary interface.
- Zero-budget by default. No paid API, subscription, cloud host, advertising spend, or marketplace fee without explicit approval.
- One English YouTube Short candidate per day, 40 seconds, mixed but coherent topics.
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
6. Approval service: item-level approval tokens. Approve content for the next named action only; publishing requires a separate confirmation showing platform, account, title, price and destination.
7. Scheduler: one daily Shorts run; periodic book/product opportunity research; retries with limits; pause switch and emergency stop. Android WorkManager is only a client reminder/sync mechanism, not a 24/7 cloud worker.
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
- Android navigation and local Approval Center exist.
- The three studio screens have been changed to an autonomy-first workflow/readiness view.
- Secure AI backend, live research, media rendering, artifact storage, background agent scheduling and platform publishing are NOT connected.
- No content is being generated in the background yet.
- Existing local drafts and queue items are not proof of an autonomous agent run.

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
