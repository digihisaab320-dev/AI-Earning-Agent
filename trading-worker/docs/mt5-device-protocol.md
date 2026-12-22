# MT5 device request protocol (phase 1)

This protocol is for the isolated Trading Worker only. It does not enable order execution.

## Pairing

1. An authenticated account owner requests `POST /v1/accounts/{accountId}/device-pairings` with an optional terminal label.
2. The API returns a random 128-bit pairing code that expires after five minutes.
3. The MT5 monitor claims it once using `POST /v1/device/pair` with the pairing code and a 64-character SHA-256 terminal fingerprint.
4. The response contains a random bearer device token and a random 256-bit signing secret. Both are returned once. The worker stores only the token hash and an AES-256-GCM encrypted copy of the signing secret.
5. The isolated Trading Worker must have `TRADING_DEVICE_ENCRYPTION_KEY` configured as exactly 64 hexadecimal characters (32 random bytes). This key must be unique to the Trading Worker and must never be reused from the existing MyEarning Worker.

The terminal must store the device token and signing secret locally, protect the file with the operating-system/user profile where possible, and never log either value.

## Signed heartbeat

Endpoint: `POST /v1/device/heartbeat`

Headers:
- `Authorization: Bearer <deviceToken>`
- `x-device-timestamp: <Unix seconds, 10 digits>`
- `x-device-signature: <lowercase hex HMAC-SHA256>`
- `Content-Type: application/json`

The body is compact JSON and includes an increasing integer `sequence`, account mode, actual broker symbol, currency, balance, equity, margin and free margin.

Compute:
1. `bodyHash = lowercase_hex(SHA256(UTF8(exact_raw_body_bytes)))`
2. `canonical = "POST" + LF + "/v1/device/heartbeat" + LF + timestamp + LF + sequence + LF + bodyHash`
3. `signature = lowercase_hex(HMAC-SHA256(signingSecretBytes, UTF8(canonical)))`

LF means one byte 0x0A. Do not add a trailing newline. The exact transmitted body bytes must be the bytes hashed.

The server rejects missing/invalid signatures, timestamps more than 60 seconds from server time, invalid account snapshots, non-increasing sequences, and heartbeats arriving more frequently than the configured 30-second interval. The device token alone is not sufficient.

## Current safety boundary

- Heartbeat is monitoring-only.
- The API response explicitly reports `tradingExecutionEnabled: false`.
- There is no command polling endpoint and no order submission endpoint.
- Real-mode devices remain locked; initial forward testing must use a broker demo account.
- Revoking a device invalidates its stored bearer token.

## MT5 implementation gate

MQL5 must produce the same HMAC-SHA256 test vectors as the Worker before the EA is accepted. MQL5's built-in hash API does not by itself establish HMAC compatibility; the EA must implement and verify the standard HMAC construction using a trusted SHA-256 primitive. Do not treat source-level review as a successful MetaEditor compile or terminal test.
