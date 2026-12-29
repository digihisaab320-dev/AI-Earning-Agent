import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest } from "../src/index.js";

const deviceToken = "d".repeat(64);
const signingSecret = "ab".repeat(32);
const env = {
  TRADING_DEVICE_ENCRYPTION_KEY: "01".repeat(32),
  TRADING_DB: null
};

async function encryptedDevice() {
  const key = await crypto.subtle.importKey("raw", Buffer.from(env.TRADING_DEVICE_ENCRYPTION_KEY, "hex"),
    "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, Buffer.from(signingSecret, "hex"));
  return {
    id: "device-1", account_id: "account-1", owner_user_id: "owner-1",
    signing_secret_ciphertext: Buffer.from(ciphertext).toString("hex"),
    signing_secret_iv: Buffer.from(iv).toString("hex")
  };
}

function makeDb(device, { replay = false, dailyFailure = false } = {}) {
  const calls = [];
  const db = {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            first: async () => sql.includes("JOIN trading_accounts") ? device : null,
            run: async () => ({ success: true, meta: { changes: 1 } })
          };
        }
      };
    },
    async batch(statements) {
      calls.push(...statements);
      for (const statement of statements) {
        assert.equal((statement.sql.match(/\?/g) || []).length, statement.args.length,
          "SQL bind count mismatch: " + statement.sql);
      }
      return statements.map((statement, i) => ({
        success: !(dailyFailure && statement.sql.includes("INSERT INTO trading_daily_risk_state")),
        meta: { changes: replay ? 0 : (i === 3 ? 0 : 1) }
      }));
    }
  };
  return db;
}

async function requestFor(body) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const raw = JSON.stringify(body);
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))).toString("hex");
  const canonical = "POST\n/v2/device/heartbeat\n" + timestamp + "\n" + body.sequence + "\n" + digest;
  const key = await crypto.subtle.importKey("raw", Buffer.from(signingSecret, "hex"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical))).toString("hex");
  return new Request("https://trading.test/v2/device/heartbeat", {
    method: "POST",
    headers: {
      authorization: "Bearer " + deviceToken,
      "content-type": "application/json",
      "x-device-timestamp": timestamp,
      "x-device-signature": signature
    },
    body: raw
  });
}


async function signedRequestWithOptions(body, { timestamp = Math.floor(Date.now() / 1000), signatureOverride = null } = {}) {
  const raw = JSON.stringify(body);
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))).toString("hex");
  const canonical = "POST\n/v2/device/heartbeat\n" + timestamp + "\n" + body.sequence + "\n" + digest;
  const key = await crypto.subtle.importKey("raw", Buffer.from(signingSecret, "hex"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const computed = Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical))).toString("hex");
  return new Request("https://trading.test/v2/device/heartbeat", {
    method: "POST",
    headers: {
      authorization: "Bearer " + deviceToken,
      "content-type": "application/json",
      "x-device-timestamp": String(timestamp),
      "x-device-signature": signatureOverride || computed
    },
    body: raw
  });
}

function bodyWith(positions = []) {
  return {
    telemetryVersion: 2, sequence: 1, accountMode: "demo", symbol: "XAUUSD.a",
    currency: "USD", balance: 1000, equity: 1000, margin: 0, freeMargin: 1000,
    positionsComplete: true,
    symbolMetadata: {
      symbol: "XAUUSD.a", digits: 2, tickSize: 0.01, tickValuePerLot: 1,
      volumeMin: 0.01, volumeStep: 0.01, volumeMax: 100, bid: 2500, ask: 2500.03
    },
    positions
  };
}

test("v2 heartbeat accepts and atomically stores an explicit complete empty-position snapshot", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device);
  const response = await handleTradingRequest(await requestFor(bodyWith()), { ...env, TRADING_DB: db });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.accepted, true);
  assert.equal(payload.positionsComplete, true);
  assert.equal(payload.positionsCount, 0);
  assert.equal(payload.tradingExecutionEnabled, false);
  assert.equal(db.calls.length, 6);
  assert.ok(db.calls.some(x => x.sql.includes("DELETE FROM trading_open_positions")));
  const accountStatus = db.calls.find(x => x.sql.includes("UPDATE trading_accounts SET trading_symbol"));
  assert.ok(accountStatus, "accepted v2 heartbeat must mark the paired DEMO account connected");
  assert.match(accountStatus.sql, /owner_user_id = \?/);
  assert.match(accountStatus.sql, /last_sequence = \?/);
  assert.match(accountStatus.sql, /THEN 'demo_connected'/);
  assert.equal(accountStatus.args[0], "XAUUSD.a");
  assert.equal(accountStatus.args[2], "account-1");
  assert.equal(accountStatus.args[3], "owner-1");
  assert.equal(accountStatus.args[4], "device-1");
  assert.equal(accountStatus.args[5], "account-1");
  assert.equal(accountStatus.args[6], 1);
  assert.equal(accountStatus.args[7], accountStatus.args[1]);
  const daily = db.calls.find(x => x.sql.includes("INSERT INTO trading_daily_risk_state"));
  assert.ok(daily, "daily observation must be part of the heartbeat D1 batch");
  assert.match(daily.sql, /WHERE \? > 0 AND EXISTS/);
  assert.match(daily.sql, /last_sequence = \?/);
  assert.equal(daily.args[0], "account-1");
  assert.equal(daily.args[1], 1000);
  assert.equal(daily.args[5], "device-1");
});

test("v2 heartbeat fails closed when atomic daily-risk persistence fails", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device, { dailyFailure: true });
  const response = await handleTradingRequest(await requestFor(bodyWith()), { ...env, TRADING_DB: db });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "HEARTBEAT_PROCESSING_FAILED");
  assert.equal(db.calls.length, 6);
  assert.ok(db.calls.some(x => x.sql.includes("INSERT INTO trading_daily_risk_state")));
});

test("v2 heartbeat stores each validated position under the paired account only", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device);
  const position = {
    positionId: "90001", symbol: "XAUUSD.a", side: "buy", volume: 0.02,
    openPrice: 2499.5, stopLoss: 2498.5, currentPrice: 2500,
    openedAt: "2026-12-24T10:00:00Z"
  };
  const response = await handleTradingRequest(await requestFor(bodyWith([position])), { ...env, TRADING_DB: db });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.positionsCount, 1);
  const insert = db.calls.find(x => x.sql.includes("INSERT INTO trading_open_positions"));
  assert.ok(insert);
  assert.equal(insert.args[1], "account-1");
  assert.equal(insert.args[2], "90001");
  assert.equal(insert.args[6], position.openPrice);
  assert.equal(insert.args[8], position.openedAt);
  assert.equal(insert.args[9], position.currentPrice);
});

test("v2 heartbeat rejects a revoked or inactive device before any telemetry write", async () => {
  // The active-device lookup returns no row after device revocation.
  const db = makeDb(null);
  const response = await handleTradingRequest(await requestFor(bodyWith()), { ...env, TRADING_DB: db });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "DEVICE_UNAUTHORIZED");
  assert.equal(db.calls.length, 0);
});

test("v2 heartbeat rejects replayed sequence without applying snapshot writes", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device, { replay: true });
  const response = await handleTradingRequest(await requestFor(bodyWith()), { ...env, TRADING_DB: db });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "HEARTBEAT_REPLAY_OR_TOO_FREQUENT");
});

test("v2 heartbeat rejects incomplete exposure snapshots before D1 batch", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device);
  const body = { ...bodyWith(), positionsComplete: false };
  const response = await handleTradingRequest(await requestFor(body), { ...env, TRADING_DB: db });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "POSITIONS_SNAPSHOT_INCOMPLETE");
  assert.equal(db.calls.length, 0);
});

test("v2 heartbeat stores missing stop-loss as unknown and marks the snapshot non-risk-evaluable", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device);
  const position = {
    positionId: "90002", symbol: "XAUUSD.a", side: "buy", volume: 0.02,
    openPrice: 2499.5, stopLoss: 0, currentPrice: 2500,
    openedAt: "1798106400"
  };
  const response = await handleTradingRequest(await requestFor(bodyWith([position])), { ...env, TRADING_DB: db });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.positionsComplete, true);
  assert.equal(payload.riskEvaluable, false);
  const insert = db.calls.find(x => x.sql.includes("INSERT INTO trading_open_positions"));
  assert.equal(insert.args[7], null);
});

test("v2 heartbeat preserves a negative free-margin reading during a margin warning", async () => {
  const device = await encryptedDevice();
  const db = makeDb(device);
  const body = { ...bodyWith(), freeMargin: -12.5 };
  const response = await handleTradingRequest(await requestFor(body), { ...env, TRADING_DB: db });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).accepted, true);
});


test("v2 heartbeat rejects a stale signed timestamp before reading device state", async () => {
  const db = makeDb(await encryptedDevice());
  const stale = Math.floor(Date.now() / 1000) - 61;
  const response = await handleTradingRequest(
    await signedRequestWithOptions(bodyWith(), { timestamp: stale }),
    { ...env, TRADING_DB: db }
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "DEVICE_TIMESTAMP_STALE");
  assert.equal(db.calls.length, 0);
});

test("v2 heartbeat rejects a modified HMAC signature without writing telemetry", async () => {
  const db = makeDb(await encryptedDevice());
  const response = await handleTradingRequest(
    await signedRequestWithOptions(bodyWith(), { signatureOverride: "f".repeat(64) }),
    { ...env, TRADING_DB: db }
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "DEVICE_SIGNATURE_INVALID");
  assert.equal(db.calls.some(call => call.sql && /^(INSERT|UPDATE|DELETE)/i.test(call.sql.trim())), false);
});

test("v2 heartbeat rejects a REAL account payload with NO_TRADE and no D1 batch", async () => {
  const db = makeDb(await encryptedDevice());
  const response = await handleTradingRequest(
    await requestFor({ ...bodyWith(), accountMode: "real" }),
    { ...env, TRADING_DB: db }
  );
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "DEMO_ONLY");
  assert.equal(db.calls.length, 0);
});
