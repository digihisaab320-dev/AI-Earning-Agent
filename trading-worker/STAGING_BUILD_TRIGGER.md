# Isolated Trading Worker staging build trigger

This file records the current pre-merge Cloudflare Workers Builds setup for the isolated Trading staging Worker.

Safety boundary:
- Pull request: #201, branch `integration/trading-phase1-main-sync-v2`, Draft and unmerged.
- Project root: `trading-worker`.
- Worker: `myearning-trading-staging` only.
- D1: `myearning-trading-staging` only (UUID `c236fa4f-912e-4f0c-b150-92c7f9b84315`).
- Agent staging resources are separate; production Agent and Trading Workers, production D1/R2, and the four existing studios must remain untouched.
- Trading execution must remain disabled; validation is DEMO/monitoring-only.

The staging build must prepare the exact D1 ID, apply the base schema, then apply tracked migrations before deployment:

```sh
node scripts/prepare-staging.mjs && npx wrangler@4 d1 execute myearning-trading-staging --config wrangler.staging.toml --remote --file=schema.sql && npx wrangler@4 d1 migrations apply myearning-trading-staging --config wrangler.staging.toml --remote --force
```

Deploy command:

```sh
npx wrangler@4 deploy --config wrangler.staging.toml
```

The explicit `migrations_dir = "migrations"` setting in both staging D1 bindings makes Wrangler apply `0002_telemetry_v2.sql` and `0003_owner_confirmed_risk_profile.sql` through D1's migration ledger. The latter adds the versioned risk-confirmation columns queried by the current Worker API. Running only `schema.sql` is not sufficient for that API.

This document is a staging configuration record only. It does not authorize production deployment, PR merge, release APK creation, or order execution.
