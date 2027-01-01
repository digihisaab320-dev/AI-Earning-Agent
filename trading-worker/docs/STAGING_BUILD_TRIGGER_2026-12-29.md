# Trading staging build trigger

Date: 2026-12-29

This documentation-only commit is intended to trigger the Cloudflare Workers Builds integration for the dedicated `myearning-trading-staging` Worker from `integration/trading-phase1-main-sync-v2`.

Scope: staging only. Do not deploy to production, merge PR #201, or enable trading execution.

The staging build must run the configured preparation, base schema, and tracked D1 migration commands before deploying the staging Worker.
