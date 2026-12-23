# MT5 DEMO validation checklist

This checklist is for a future controlled test only. It does not authorize deployment or live trading. Staging Cloudflare Worker/D1 creation requires separate explicit owner approval. Important Exness constraint: Exness currently states that demo accounts are not available for Standard Cent. Therefore, a supported Exness MT5 DEMO account can validate the monitoring protocol only; it cannot validate an exact Standard Cent account, cent-lot contract values, or cent-currency risk calculations. Never connect a live account to this demo-only EA. Never enter broker credentials into ChatGPT, Android, or the Worker.

## A. MetaEditor source validation

- [ ] Open `trading-worker/mt5/TradingMonitorDemo.mq5` in MetaEditor.
- [ ] Confirm the EA input uses the exact staging host by default: https://myearning-trading-staging.digitalhisaab-app.workers.dev. The EA permits only this exact staging host or the exact production host; do not edit the source allowlist.
- [ ] Confirm staging identity assertions use the separate staging-only HMAC secret and audience xau-trading-staging. Production identity assertions must use a different secret and audience.
- [ ] Compile with the current MT5 MetaEditor build.
- [ ] Record compiler build, compile date, error count, and warning count.
- [ ] Require zero compiler errors. Investigate every warning; do not waive warnings involving cryptography, arrays, HTTP, string encoding, or trade APIs.
- [ ] Run the EA's built-in HMAC known-answer self-test; require PASS.
- [ ] Inspect compiled source/API usage: monitoring and signed heartbeat only. There must be no `OrderSend`, `CTrade`, `MqlTradeRequest`, `PositionOpen`, close/modify order calls, or order-command polling.

## B. DEMO terminal setup

- [ ] Sign in to a dedicated Exness DEMO account in MT5 desktop.
- [ ] Confirm account mode is DEMO in the terminal before attaching the EA.
- [ ] Open the broker's actual gold symbol chart and record the exact symbol. Exness documents the Standard Cent gold symbol as `XAUUSDc`; a regular Standard demo symbol is not proof of a Cent account.
- [ ] Record the DEMO account type shown by Exness. Do not label a non-Cent DEMO account as Standard Cent in test results.
- [ ] In MT5 Expert Advisors settings, allow WebRequest only to the exact staging HTTPS Worker host for this DEMO test.
- [ ] Do not enable broad URL wildcards or unrelated hosts.
- [ ] Attach the EA to the XAUUSD chart and confirm initialization succeeds.
- [ ] Attach the EA to a non-XAUUSD chart in a separate test; initialization must fail closed.

## C. Pairing and heartbeat

- [ ] Create an account in the Android Exness Trading Studio using the correct MyEarning user account.
- [ ] Generate a one-time pairing code. Confirm the displayed expiry is approximately five minutes.
- [ ] Pair the DEMO terminal once. Confirm the code is rejected on a second attempt.
- [ ] Confirm device token and signing secret are not printed in MT5 Experts/Journal logs or saved to plaintext files/terminal global variables.
- [ ] Confirm a signed heartbeat is accepted and Android shows the expected DEMO balance, equity, margin, free margin, currency, and fresh timestamp.
- [ ] Confirm a stale timestamp is rejected.
- [ ] Confirm a replayed or non-increasing sequence is rejected.
- [ ] Confirm a heartbeat sent less than the server minimum interval is rejected.
- [ ] Confirm a modified payload with the old signature is rejected.
- [ ] Confirm a missing/malformed device encryption key causes a safe server error and never accepts pairing.
- [ ] Revoke the device from Android. Confirm the next heartbeat is rejected.
- [ ] Before restarting MT5, revoke its previous active device in Android, then generate a fresh pairing code. The terminal fingerprint is unique while active; attempting to pair the same terminal again without revoking the old device is expected to be rejected by the database uniqueness guard.
- [ ] Restart MT5. Confirm the EA requires a fresh one-time pairing because device credentials are memory-only.

## D. Account and privacy isolation

- [ ] Sign in as each of the three separate MyEarning users, one at a time.
- [ ] Verify each user sees only their own account, risk profile, devices, and snapshot.
- [ ] Verify changing accounts clears the previous account's displayed snapshot and devices.
- [ ] Verify signing out and switching MyEarning user accounts clears the locally stored Trading session.
- [ ] Attempt to request another user's account ID from the API; require a not-found/unauthorized response with no private data.

## E. Hard stop criteria

Stop the test immediately if any of the following occurs:
- Any real-account heartbeat is accepted.
- Any non-XAUUSD chart initializes successfully.
- Any order/trade action is exposed or sent.
- Any secret appears in logs, plaintext files, app backup, or an untrusted endpoint request.
- Any user can view another user's account data.
- A replayed heartbeat or reused pairing code is accepted.
- Existing MyEarning studios, login, saved settings, or publishing behavior regress.

Do not move to live-account support after this checklist. Demo validation only proves the monitoring path; it does not validate profitability, execution quality, or live trading safety.

## F. Daily-loss monitoring validation

- [ ] Confirm the first positive-equity signed heartbeat for a UTC date is labelled `first_heartbeat_unverified`; it is only an observed reference point, not verified day-start equity.
- [ ] Confirm the API reports the observed drawdown check separately from the primary daily-risk gate.
- [ ] Confirm the primary daily-risk decision remains `NO_TRADE` with reason `DAILY_RISK_BASELINE_UNVERIFIED`, even when the observed drawdown is below the configured limit.
- [ ] Confirm an observed drawdown at or above the configured limit is reported as `DAILY_LOSS_LIMIT_REACHED` in the separate observed-drawdown result, while the primary gate remains `NO_TRADE`.
- [ ] Confirm a missing baseline returns `NO_TRADE` / `DAILY_RISK_BASELINE_UNAVAILABLE`.
- [ ] Confirm a stale heartbeat returns `NO_TRADE` / `DAILY_RISK_DATA_STALE`.
- [ ] Confirm changing one account's daily-loss limit does not alter another owner's or another account's limit.
- [ ] Confirm no endpoint or EA command can use this unverified baseline to authorize an order.

**Release limitation:** this DEMO checklist can validate fail-closed reporting and account-specific configuration only. It cannot validate a trustworthy day-start loss limit using the current first-heartbeat baseline. Daily-loss authorization remains unavailable until a broker-trustworthy UTC opening-equity source or independently validated day-start snapshot is implemented and tested, including missed snapshots, terminal outages, deposits/withdrawals, commissions, and swaps. The first heartbeat must never be treated as a verified day-start baseline. Order execution remains absent and disabled.

## Broker account-type verification limitation

The Android account record is configured as Exness Standard Cent by the user, but the current MT5 EA does **not** independently prove the broker's account group/type. More importantly, Exness currently states that demo accounts are not available for Standard Cent. Its help pages describe Standard Cent as using cent lots, `-c` symbol suffixes (including `XAUUSDc`), and cent account currencies such as USC, EUC, GBC, CHC, AUC, and CAC (with additional currencies/platform or region qualifications). This means a normal Exness DEMO account can validate the protocol and fail-closed monitoring behavior, but cannot validate Standard Cent contract specifications or cent-denominated risk calculations.

Do not try to work around this by attaching the demo-only EA to a live Standard Cent account: `OnInit` deliberately rejects non-DEMO accounts. Before any future Standard Cent-specific validation, confirm current availability and conditions directly in the user's Exness Personal Area and obtain a broker-supported test method for the exact account type. Record the observed account type, server/company, exact symbol, and account currency. Do not infer account type solely from the Android label, currency, or symbol suffix. No order execution is enabled.

Official Exness references: https://get.exness.help/hc/en-us/articles/4408633634322-How-to-create-trading-accounts (demo availability); https://get.exness.help/hc/en-us/articles/17537782786588-Standard-Cent-account/ (cent lots, currencies, and `XAUUSDc`); https://get.exness.help/hc/en-us/articles/360014560220-Account-type-suffixes (account-type suffixes).
