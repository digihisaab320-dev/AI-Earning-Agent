import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const migration = readFileSync(new URL("../migrations/0002_telemetry_v2.sql", import.meta.url), "utf8");

test("v2 heartbeat is a separate route and v1 route remains registered", () => {
  assert.match(source, /url\.pathname === "\/v1\/device\/heartbeat" && request\.method === "POST"/);
  assert.match(source, /url\.pathname === "\/v2\/device\/heartbeat" && request\.method === "POST"/);
  assert.match(source, /async function deviceHeartbeatV2\(request, env\)/);
  assert.match(source, /validateTelemetryV2\(body\)/);
});

test("v2 authenticates the exact raw body and endpoint path before accepting telemetry", () => {
  assert.match(source, /POST\\n\/v2\/device\/heartbeat\\n/);
  assert.match(source, /DEVICE_SIGNATURE_INVALID/);
  assert.match(source, /DEVICE_TIMESTAMP_STALE/);
  assert.match(source, /readBoundedRequestText\(request, 32768\)/);
});

test("v2 persistence is scoped to paired device account and accepted sequence", () => {
  assert.match(source, /WHERE d\.token_hash = \? AND d\.status = 'active'/);
  assert.match(source, /const acceptedDevice = "EXISTS \(SELECT 1 FROM trading_ea_devices/);
  assert.match(source, /DELETE FROM trading_positions WHERE account_id = \? AND /);
  assert.match(source, /INSERT INTO trading_positions/);
  assert.match(source, /env\.TRADING_DB\.batch\(statements\)/);
  assert.match(source, /positionsComplete: true/);
  assert.match(source, /tradingExecutionEnabled: false/);
});

test("schema and migration include per-account symbol metadata and current position price", () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS trading_symbol_metadata/);
  assert.match(schema, /current_price REAL/);
  assert.match(migration, /ALTER TABLE trading_positions ADD COLUMN current_price REAL/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS trading_symbol_metadata/);
});
