# Trading Studio staging validation status — 2026-12-28

This document records the current verified state of the isolated Trading Studio work on PR #201. It supersedes older staging-dependency statements in this repository's historical deployment notes where those statements say the Agent staging identity route is not deployed or that identity exchange is still awaiting its first live staging test.

## Verified source and CI

- Reviewed integration branch: `integration/trading-phase1-main-sync-v2`.
- Latest reviewed source commit: `7d3aefca30b07714b406222cb169ca7596508ce6`.
- PR #201 remains Draft and unmerged. No production `main` update was made.
- All eight checks on the latest commit completed successfully: Trading staging Worker build, Trading Worker tests, both Android compile jobs, Android tests, Agent-to-Trading identity verifier, Agent Worker tests, and MetaEditor EA compilation.
- The latest CI also validates the Android Agent endpoint pairing: debug builds pin both Agent and Trading endpoints to staging, release builds pin both to production, and stored endpoint preferences cannot override the build's Agent environment.

## Verified isolated staging deployment

GitHub Actions workflow run `52204026906` (Deploy isolated Agent STAGING Worker for Trading identity) completed successfully on the reviewed commit.

Verified steps:
- Workflow-dispatch source SHA matched the reviewed commit.
- Staging-only configuration and required secrets validated.
- Dedicated staging D1 UUID and staging R2 binding validated.
- Agent staging Worker deployed successfully.
- Staging-only runtime secrets configured.
- Agent staging `/health` and encryption checks passed.
- Schema migration step was skipped because the expected staging schema was already present.

The target is `myearning-ai-backend-staging.digitalhisaab-app.workers.dev`, with the dedicated `myearning-agent-staging` D1 and `myearning-scene-visuals-staging` R2. This does not deploy or modify the production Agent Worker.

## Verified live three-owner identity integration

GitHub Actions workflow run `52204254934` (Test PR #196 identity exchange on isolated STAGING) completed successfully.

The run verified:
- Three ephemeral staging users could authenticate with the Agent staging Worker.
- Each authenticated session received an identity assertion for its own subject.
- All three assertions exchanged for distinct opaque Trading staging sessions.
- Reuse of a consumed identity assertion was rejected.
- Each Trading session resolved to the matching owner.
- A different owner received 404 when attempting to read the temporary owner's risk profile; the owning session received 200.
- Temporary Trading account, risk profile, sessions, consumed-token records, Agent users, passphrases, settings, and sessions were cleaned up.
- Final cleanup queries confirmed zero temporary Agent users, zero temporary Trading sessions/consumed-token rows, and zero temporary Trading accounts.

This is a real Agent staging ↔ Trading staging integration test with synthetic users and isolated staging databases. It is not an Android device test and does not validate a real Exness terminal.

## Current safety posture

- Trading Worker `/health` reports `tradingExecutionEnabled:false`.
- Trading routes do not expose order placement, modification, or closing.
- The MT5 EA is DEMO-only, XAUUSD-chart-only, monitoring/heartbeat-only, and contains no order-execution calls.
- The daily-loss baseline is still unverified: the first heartbeat of a UTC day is informational only, and the daily-risk gate remains `NO_TRADE`.
- Android debug configuration targets both staging Agent and Trading Workers. Android release configuration targets the separate production Agent and Trading Workers, neither of which has been deployed as part of this work.
- No release APK has been generated or delivered.

## Remaining release gates

1. Re-run and require all checks green after this status-document update (the currently reviewed code commit `7d3aefca...` has all eight checks green).
2. Perform Android device QA against the staging Agent and Trading Workers: authenticated connect, account creation, risk-profile save/owner confirmation, account switching, logout/revoke behavior, stale-data presentation, and existing four-studio regression.
3. Perform the actual normal Exness Standard DEMO desktop MT5 test: one-time pairing, signed v2 heartbeat, telemetry display, replay/stale rejection, device revoke, and fresh pairing after terminal restart. The current owner has Android-only access, so this gate is pending until a Windows MT5 desktop is available.
4. Continue to keep daily-loss authorization fail-closed until a trustworthy day-start equity source is designed and validated.
5. Review production Worker/D1 configuration, secrets, migration plan, rollback plan, and the exact release diff.
6. Obtain explicit owner approval for one coordinated production release. Do not merge PR #201, deploy the production Trading Worker, or generate/deliver the final APK before that approval.

## Explicit non-claims

The successful staging workflows prove identity handoff, replay protection, owner separation, cleanup, and staging deployment. They do not prove:
- Real Exness MT5 desktop pairing or heartbeat.
- Android physical-device end-to-end behavior.
- Broker-certified daily-loss calculations.
- Profitability or trade execution safety.
- Production deployment readiness.

No step in this status report authorizes live trading. Keep `tradingExecutionEnabled=false`.
