# Isolated Trading Worker staging build trigger

This documentation-only file was added to trigger the first Cloudflare Workers Build for the separately configured `myearning-trading-staging` Worker.

Safety boundary:
- Target branch: `feature/trading-isolated-phase1`.
- Worker and D1 target: `myearning-trading-staging` only.
- Do not merge draft PR #191 as part of this trigger.
- Do not deploy the existing production Agent Worker or modify production D1/R2.
- Trading execution must remain disabled; staging validation is DEMO/test-only.

No application source code or runtime behavior is changed by this file.
