import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const screen = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/ExnessTradingStudioScreen.kt", import.meta.url), "utf8");

test("Android sends Trading identity assertions only to the pinned Trading Worker", () => {
  assert.match(screen, /private const val TRUSTED_TRADING_WORKER_URL = "https:\/\/myearning-trading-backend\.digitalhisaab-app\.workers\.dev"/);
  assert.match(screen, /fun workerUrl\(\): String = TRUSTED_TRADING_WORKER_URL/);
  assert.doesNotMatch(screen, /fun setWorkerUrl|OutlinedTextField\(workerUrl/);
});

test("Android Trading API refuses redirect-following for bearer credentials", () => {
  assert.equal((screen.match(/instanceFollowRedirects = false/g) || []).length, 2);
});

test("switching or creating an Exness account clears prior account snapshots and devices", () => {
  assert.equal((screen.match(/accountSnapshot = null; devices = emptyList\(\); pairingCode = ""/g) || []).length, 2);
  assert.match(screen, /Waiting for its own MT5 heartbeat/);
});
