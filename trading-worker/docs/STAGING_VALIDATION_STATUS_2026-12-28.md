# Trading Studio staging validation status — 2026-12-29 latest CI addendum

This is the newest validation record for PR #201. It supersedes the older commit/check references below. It does not authorize merge, production deployment, APK release, or live execution.

## Latest source and automated checks

- PR #201 latest head: `84d5e9a5f648e0f0fba0386942a732d07bce36f4`.
- PR #201 remains Draft, open, and unmerged; GitHub reports mergeable, which is not approval to merge.
- All five workflow runs on this exact head completed successfully:
  - Android Content Studios CI — `52411349364` (Android tests).
  - Trading Worker Tests — `52411349369` (Trading Worker tests, MT5 MetaEditor compile, Android compile).
  - Agent Worker Tests — `52411349373`.
  - Trading Android Compile Check — `52411349390`.
  - Trading Identity Cross-Worker Tests — `52411349432` (Agent issuer to Trading verifier).
- All seven jobs across these five workflows completed with success.
- Latest Android logout regression coverage verifies that UI connection state follows persisted local Agent session state and that the sign-out retry path remains available when Trading revocation is not confirmed.
- Cloudflare also reported a successful Trading STAGING PR-preview deployment for this exact commit (`84d5e9a`). This is a branch preview, not a production deployment. This is CI/deployment evidence only; it does not prove Android physical-device behavior or a real Exness terminal connection.

## Current release blockers remain unchanged

- Android physical-device QA against staging.
- Windows Exness MT5 Standard DEMO pairing and heartbeat/reconnect/revoke validation.
- Broker-verified day-start equity source and independently reconciled daily-loss gate. Until then the daily-risk decision remains fail-closed as `NO_TRADE`.
- Final production configuration, secrets, migration, rollback, and exact release-diff review.
- Explicit owner approval before any production merge/deploy or final APK.

No live execution is authorized. Keep `tradingExecutionEnabled=false`.

---

# Trading Studio staging validation status — 2026-12-29 addendum

This addendum supersedes the earlier commit/check-count references below where newer evidence is available. It does not change the release gates or authorize production deployment.

## Latest reviewed commit and CI

- PR #201 head: `7f500c783940e1dea06faff0f2a08aa57abdf246`.
- PR #201 remains Draft, open, and unmerged. GitHub currently reports it mergeable; this is not approval to merge.
- All five workflow runs on this exact head completed successfully:
  - Agent Worker Tests: `52402350591`.
  - Agent issuer to Trading verifier: `52402350568`.
  - Android Content Studios CI: `52402350566`.
  - Trading Worker Tests, including Android compile and MetaEditor compile jobs: `52402350547`.
  - Trading Android Compile Check: `52402350583`.
- The commit adds inclusive risk-profile boundary tests for both 0.01 and 100.
- Android QA APK workflow is manual-dispatch only; source changes do not automatically create an APK. CI compile jobs do not deliver an APK.

## Additional source audit on this commit

- Identity assertions are HMAC-verified, issuer/audience-bound, short-lived, and one-time via unique JTI consumption. Trading sessions store only token hashes and are revocable.
- Account, risk-profile, device-list, snapshot, telemetry, and daily-risk reads/writes are scoped to the authenticated owner in SQL.
- Pairing codes are hashed at rest, expire after five minutes, are rate-limited, and are consumed with a conditional one-time update.
- Device heartbeats require an active paired device, signed payload, timestamp freshness, and increasing sequence. Telemetry v2 accepts DEMO XAUUSD only and requires a complete positions snapshot.
- Risk profile updates enforce inclusive 0.01–100 percentage limits, invalidate previous owner confirmation, and keep `enabled=0`. Confirmation also leaves it disabled.
- The daily-loss baseline remains first-heartbeat-derived and unverified. The endpoint continues to return `NO_TRADE`; this is not broker-certified day-start equity.
- Static EA review confirms the source remains monitoring-only and its trusted URL allowlist is staging-only. MetaEditor CI compilation is not a live MT5 terminal test.

## Still pending

- Android physical-device QA against staging.
- Actual Windows Exness Standard DEMO terminal pairing and end-to-end heartbeat/reconnect/revoke validation.
- A trustworthy broker-verified day-start equity source and independent daily-loss gate validation.
- Final production configuration, secrets, migration, rollback, and release-diff review.
- Explicit user approval before any production merge/deploy or final APK.

No live execution is authorized. Keep `tradingExecutionEnabled=false`.

---

# Trading Studio staging validation status — 2026-12-28

This document records the verified state of the isolated Trading Studio work on PR #201. It supersedes older historical deployment notes where they say Agent staging identity exchange is not deployed or has not been live-tested.

## Reviewed source and CI

- Integration branch: `integration/trading-phase1-main-sync-v2`.
- Latest reviewed source commit: `989c647518de87e848de1b165e2fcdb249413467`.
- PR #201 remains Draft and unmerged; production `main` is unchanged by this work.
- All eight required checks completed successfully on `989c647`: Trading staging Worker build, Trading Worker tests, both Android compile jobs, Android tests, Agent-to-Trading identity verifier, Agent Worker tests, and MetaEditor EA compilation.
- The latest commit adds an Android navigation regression test that asserts the four existing Book, Product, Shorts, and Long Video Studio routes remain mapped to their original screens while the Exness Trading Studio route is additive.
- Android debug configuration pins both Agent and Trading endpoints to staging. Release configuration pins both to the separate production endpoints. Stored Agent endpoint preferences cannot override the build's environment.
- CI compiles Android source and runs unit tests; it does not claim physical-device QA and does not generate or deliver an APK.

## Verified isolated staging deployment

GitHub Actions workflow run `52204026906` (Deploy isolated Agent STAGING Worker for Trading identity) completed successfully on the reviewed integration source.

- Workflow-dispatch source SHA was checked.
- Staging-only configuration, required secrets, dedicated staging D1 UUID, and staging R2 binding were validated.
- Agent staging Worker deployed successfully; staging runtime secrets were configured.
- Agent staging `/health` and encryption checks passed.
- Schema migration was skipped because the expected staging schema was already present.

Target: `myearning-ai-backend-staging.digitalhisaab-app.workers.dev`, using `myearning-agent-staging` D1 and `myearning-scene-visuals-staging` R2. Production Agent resources were not deployed or modified.

Cloudflare also reported a PR preview deployment for the Trading staging Worker on commit `989c647`. This is a branch preview, not a production release. The normal staging Worker health response previously confirmed `tradingExecutionEnabled:false`.

## Verified live three-owner identity integration

GitHub Actions workflow run `52204254934` (Test PR #196 identity exchange on isolated STAGING) completed successfully.

- Three ephemeral staging users authenticated with the Agent staging Worker.
- Each session received an identity assertion bound to its authenticated owner.
- All three assertions exchanged for distinct opaque Trading staging sessions.
- Replaying a consumed identity assertion was rejected.
- Each Trading session resolved to its matching owner.
- Cross-owner risk-profile access returned 404; owner access returned 200.
- Temporary Agent users, passphrases, settings, sessions, Trading accounts, risk profiles, Trading sessions, and consumed-token rows were removed.
- Final cleanup queries verified zero temporary Agent users, Trading sessions/consumed-token rows, and Trading accounts.

This was a live Agent staging ↔ Trading staging integration test using synthetic users and isolated databases. It was not an Android physical-device test and did not use a real Exness terminal.

## Safety posture

- Trading staging `/health` reports `tradingExecutionEnabled:false`.
- Trading Worker has no order placement, modification, or closing route.
- MT5 EA is DEMO-only, XAUUSD-chart-only, and monitoring/heartbeat-only; MetaEditor compilation passed with zero errors and warnings.
- Daily-loss baseline remains unverified; daily-risk gate stays fail-closed as `NO_TRADE`.
- Android debug targets staging Agent and Trading Workers. Android release targets separate production Workers, which this work has not deployed.
- No APK has been generated or delivered.

## Remaining release gates

1. Re-run and require all checks green after any further source or documentation changes.
2. Perform Android physical-device QA against staging: authenticated connect, account creation, owner-confirmed risk-profile save, account switching, logout/revoke, stale-data presentation, and regression of the existing four studios.
3. Perform actual normal Exness Standard DEMO desktop MT5 validation: one-time pairing, signed v2 heartbeat, telemetry, replay/stale rejection, device revoke, and fresh pairing after terminal restart. This requires a Windows MT5 desktop; it remains pending.
4. Keep daily-loss authorization fail-closed until a trustworthy day-start equity source is designed and validated.
5. Review production Worker/D1 configuration, secrets, migrations, rollback, and exact release diff.
6. Obtain explicit owner approval for one coordinated production release. Do not merge PR #201, deploy the production Trading Worker, or generate/deliver the final APK before that approval.

## Explicit non-claims

Current evidence does not prove Android physical-device end-to-end behavior, real Exness MT5 pairing/heartbeat, broker-certified daily-loss calculation, profitability, trade execution safety, or production readiness.

No step authorizes live trading. Keep `tradingExecutionEnabled=false`.


---

# 2026-12-29 sprint audit addendum

## Latest source and checks

- PR #201 remains Draft/open/unmerged; production `main` and production Workers remain unchanged.
- Source commit `84d5e9a5f648e0f0fba0386942a732d07bce36f4` completed all eight reported checks successfully: Trading Worker tests, Trading Android compile, Android Content Studios tests, separate Trading Android compile, Agent-to-Trading identity integration, Agent Worker tests, MetaEditor compilation, and Cloudflare Trading staging preview build.
- Added owner-confirmation security regression tests in commit `67c1d7b110ae120d905161ce98ef3923adc92e6e`: client-supplied owner identity is rejected, and a session cannot confirm a risk profile belonging to another owner. Five PR workflows were queued for this commit; do not call this new commit green until all five finish successfully.
- The latest documentation/configuration-only follow-up commits are `07c9f67`, `cdaf035`, `e142341`, `813c705`, and `254cf8e`. They add tracked staging migration application, explicit staging `migrations_dir`, correct the Agent STAGING identity deployment description, and fix both runtime/preview D1 placeholder replacement. These follow-ups still require CI validation.

## Staging schema migration gap found and corrected in deployment instructions

A focused schema audit found that `trading-worker/schema.sql` creates the base risk-profile table but does not add the versioned owner-confirmation columns. Those columns are introduced by `migrations/0003_owner_confirmed_risk_profile.sql`. The local schema test correctly applies both migrations, but the prior staging deployment command applied only `schema.sql`. Therefore the remote staging risk-profile GET/PUT/confirm endpoints could fail with missing-column errors if migration 0003 had not already been applied.

Corrections committed on the PR branch:

- `.github/workflows/deploy-trading-staging.yml` now applies tracked D1 migrations after the base schema, using Wrangler's migration ledger and `--force`.
- `wrangler.staging.toml` explicitly sets `migrations_dir = "migrations"` for both runtime and preview D1 bindings.
- `DEPLOYMENT.md` and `STAGING_BUILD_TRIGGER.md` now document the exact build command including `wrangler d1 migrations apply ... --remote --force`.
- The manual staging workflow's D1-ID substitution now requires and replaces exactly two placeholders (runtime and preview), verifying both resolve to the exact staging D1 UUID.

Cloudflare's D1 documentation confirms that `wrangler d1 migrations apply` applies only unapplied migrations and records them in the migration ledger; the `migrations_dir` binding option selects the directory. References: https://developers.cloudflare.com/d1/reference/migrations/ and https://developers.cloudflare.com/workers/wrangler/configuration/ .

**Important operator step:** the existing Cloudflare Workers Builds dashboard command is not changed by a GitHub commit. Before relying on a new preview build to update staging schema, its build command must be updated to:

```sh
node scripts/prepare-staging.mjs && npx wrangler@4 d1 execute myearning-trading-staging --config wrangler.staging.toml --remote --file=schema.sql && npx wrangler@4 d1 migrations apply myearning-trading-staging --config wrangler.staging.toml --remote --force
```

Do not run a schema migration against production. This step is staging-only and must continue to use the exact dedicated staging D1 UUID. After the build, verify the four columns `profile_version`, `confirmed_version`, `confirmed_at`, and `confirmed_by_owner_user_id` exist in `trading_risk_profiles`, then verify owner-scoped risk-profile GET/PUT/confirm behavior.

## Release boundary remains unchanged

- Daily-loss opening equity is still not broker-certified; the daily-risk gate remains `NO_TRADE`.
- Physical Android QA and actual Windows Exness Standard DEMO terminal pairing/reconnect/revoke remain pending.
- No production merge, production deployment, final APK, or live trading is authorized. Keep `tradingExecutionEnabled=false`.
