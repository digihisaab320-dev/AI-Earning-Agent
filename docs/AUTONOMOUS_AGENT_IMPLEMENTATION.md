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
