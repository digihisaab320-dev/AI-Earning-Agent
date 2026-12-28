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
