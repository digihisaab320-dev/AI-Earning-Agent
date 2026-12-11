# MyEarning AI — Product & Delivery Blueprint

## Product goal
Build an Android-first personal earning-workflow agent that researches opportunities, creates original digital assets, prepares listings, tracks real results, and asks the owner before public or financial actions. This is an assistant and workflow system, not a promise of income.

## Owner-approved operating constraints
- Android is the primary interface.
- Start with a $0 / ₹0 operating budget. Never start a paid trial, subscription, API charge, ad campaign, hosting upgrade, or purchase without explicit approval.
- Prefer free/open-source tools and local processing where practical. Explain limitations of free tiers and quotas.
- English is the initial output language for books and digital products.
- Research audience and demand globally; do not assume India-only or Saudi-only targeting.
- Never fabricate demand, search volume, sales, reviews, competitor data, citations, or earnings.
- Keep the existing web project and Android package `com.myearning.ai` intact.
- Publishing, purchases, pricing changes, paid promotion, refunds, withdrawals, legal/tax declarations, and account-security changes require explicit owner approval.
- Never ask for passwords, OTPs, PINs, full card/bank credentials, or unrestricted account tokens. Use official OAuth and least-privilege scopes.
- Automation is paused by default and must have visible pause/resume and an activity log.

## Product modules

### 1. Opportunity Research (shared engine)
- Daily research jobs collect dated evidence from permitted public sources and approved connectors.
- Save source URL, retrieval date, geography, keyword/topic, evidence excerpt/summary, confidence, and limitations for every claim.
- Score opportunities on demand evidence, unmet need, competition intensity, monetization fit, build effort, policy/IP risk, and maintenance burden.
- Distinguish measured evidence from estimates and hypotheses.
- Deduplicate similar opportunities and track changes over time.

### 2. Books Publishing Studio
- English, demand-led books across categories; do not lock the product to survival or any single niche.
- Validate reader problem, buyer intent, competing titles, review complaints, differentiation, and platform policy before drafting.
- Produce original outline, manuscript, fact-check notes, references where needed, editing/proofreading checklist, interior/cover brief, metadata, and listing draft.
- Check plagiarism/copyright risk and avoid derivative imitation of living authors or copyrighted works.
- Human approval before account upload, pricing, and publication.

### 3. Digital Product Studio
- Discover and validate practical downloadable products (templates, workbooks, spreadsheets, guides, kits).
- Create complete files plus preview images, instructions, compatibility notes, and listing copy.
- Test calculations, formulas, links, accessibility, and file integrity before release.
- Human approval before uploading, pricing, delivery configuration, or publication.

### 4. YouTube Shorts Studio
- Exactly one candidate Short per day, target duration about 40 seconds, English, mixed trending topics with a coherent channel identity.
- Research topic freshness and verify factual claims; produce original script, storyboard, narration plan, captions, visuals plan, title, description, and thumbnail concept.
- Run copyright, safety, misinformation, and quality checks.
- Show preview and request approval before public upload.
- Track actual views, retention, engagement, and lessons; do not claim growth or monetization without data.

### 5. Android App Opportunity Studio
- Target market: Global only.
- Research app-market signals daily: public store listings/reviews, category changes, search/trend evidence where legally and technically available, competitor feature gaps, user complaints, policy constraints, and monetization fit.
- At month-end, rank the evidence-backed opportunities and recommend only one best candidate. If none clears the quality threshold, recommend no launch.
- Provide evidence, competitor matrix, target user/problem, differentiators, MVP scope, effort/risk estimate, AdMob fit, privacy/data requirements, and Play policy checklist.
- Only after explicit approval: create a development specification, build and test the Android app, integrate AdMob with test ads first, prepare release AAB/store assets/privacy disclosures, and request approval for Play Console submission/public release.
- Never promise AdMob revenue. Do not place intrusive ads in core workflows or misrepresent ad behavior.

### 6. Sales & Finance
- Import or manually record actual orders, refunds, fees, taxes, payouts, and currency.
- Clearly label estimates separately from actual transactions.
- Never initiate withdrawals, refunds, purchases, or financial transfers.

### 7. Approval Center & Audit Log
- Approval requests must show exact action, destination/account, content/amount, consequences, and expiry.
- Record who approved, when, what changed, and execution result.
- Approval is one-time and action-specific; no blanket consent for future transactions.
- Provide cancel, pause, and emergency stop.


### 8. XAUUSD Trading Assistant (owner-approved)
- User trades XAUUSD through Exness MT5 on Android and wants one evidence-backed candidate setup per day at most.
- TradingView Basic/Free is the preferred charting companion. Its current plan table lists 3 active price alerts but no active technical alerts or webhook notifications; do not promise automatic TradingView-to-agent ingestion on this plan.
- Add a read-only, provider-agnostic market-data adapter only when the source terms permit automated use and quote freshness/coverage are adequate. Do not scrape TradingView charts or assume free spot-gold APIs are real-time.
- Analyse H4/H1 context and M15/M5 confirmation; account for source differences, spread, volatility, sessions, high-impact news, and stale data.
- Output BUY / SELL / NO TRADE with timestamp/source, entry zone, invalidation/SL, targets, risk/reward, rationale, and data-quality warnings. At most one candidate setup daily; NO TRADE is acceptable.
- Validate with realistic backtests including spread, slippage, commissions, sample size, drawdown, expectancy, and out-of-sample results. Never claim a guaranteed or high win rate without statistically defensible evidence.
- Android notifications only after a reliable data source and scheduled worker are implemented. Mobile background execution alone is not continuous monitoring.
- No MT5 order execution, account login, trade modification/closure, withdrawal, or financial transaction. User independently executes trades and checks broker quote, spread, margin, contract size, and order parameters.
- Start in paper/research mode; store no broker passwords, OTPs, master/investor passwords, or trading API secrets in source control.

## Recommended architecture
- Android client: Kotlin + Jetpack Compose, local encrypted database for drafts/preferences, offline-first UI.
- Backend/scheduler: add only after the Android foundation is stable; use a free-tier-compatible, replaceable service or self-hosted runner with explicit quota/cost monitoring.
- Worker pipeline: scheduled research → normalize sources → evidence store → scoring → draft generation → quality gates → approval queue → approved execution → analytics.
- Integrations: official APIs/OAuth only; separate connector modules and least-privilege scopes. Never scrape or automate in ways that violate platform terms.
- AI provider abstraction: provider-neutral interface; begin with free/manual workflows and optional free-tier models. No paid API calls without approval.
- File storage: user-controlled Drive or local export first; no hidden cloud storage.
- Observability: job status, retries, rate limits, source timestamps, errors, and cost ledger.

## Reliability and security gates
- Unit tests for scoring, scheduling, finance arithmetic, approvals, and persistence.
- UI tests for primary navigation, offline states, pause/resume, and approval flows.
- CI must build APK and run tests before a release artifact is called ready.
- Test AdMob IDs in development; production ad IDs only after app/account readiness and explicit configuration.
- Secrets only in GitHub Actions secrets or secure OAuth storage; never commit secrets or print them in logs.
- Data minimization, export/delete controls, privacy policy, consent, and platform-specific disclosures before launch.
- No auto-publishing, auto-spending, or irreversible financial/legal actions.

## Delivery sequence
1. Stabilize CI, compile, test, produce a debug APK, and phone-test the existing Android foundation.
2. Refactor into maintainable modules; add Room persistence, job status/history, source evidence model, approval records, and robust error states.
3. Implement daily research ingestion and evidence-backed scoring with a manual/free-first path.
4. Add monthly Global App Opportunity report and approval workflow.
5. Add book and digital-product creation pipelines, exports, and quality checks.
6. Add one-Short-per-day studio, preview, approval, and analytics.
7. Add official marketplace/social integrations only when terms, permissions, and user approval are clear.
8. Prepare release signing, privacy/data disclosures, AdMob production configuration, Play listing, closed testing, and production submission.

## Current implementation truth
The Android Phase 1 branch is a local UI foundation. The YouTube Shorts Studio now supports one locally saved candidate per local calendar day, with fields for topic, hook, English voiceover script, title and description plus a basic quality checklist. This is draft storage only: trend research, AI generation, video rendering, source verification automation, approval-queue integration, YouTube OAuth and public upload are not connected. The user must approve the final video before any future public upload.
The XAUUSD screen remains a not-connected UI foundation; it has no live feed, verified strategy, scheduled monitoring or broker connection. No MT5 order execution is implemented.
The app does not yet perform live AI research, scheduled jobs, marketplace uploads, AdMob integration, or revenue tracking from connected accounts. CI must pass for the latest code and the new APK must be installed and tested before this increment is considered verified.
