import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";

const ea = readFileSync(new URL("../mt5/TradingMonitorDemo.mq5", import.meta.url), "utf8");

test("MT5 monitor is demo-only and contains no trade execution APIs", () => {
  assert.match(ea, /ACCOUNT_TRADE_MODE_DEMO/);
  assert.match(ea, /if\(!HmacSelfTest\(\)\)/);
  assert.doesNotMatch(ea, /InpRunHmacSelfTest/);
  assert.match(ea, /Safety stop: attach this monitor only to a broker DEMO account/);
  for (const forbidden of [
    "OrderSend(", "OrderSendAsync(", "CTrade", "MqlTradeRequest",
    "PositionOpen(", "PositionClose(", "OrderModify(", "OrderDelete("
  ]) assert.equal(ea.includes(forbidden), false, "forbidden execution API found: " + forbidden);
});

test("MT5 monitor accepts only the exact staging or production Worker host", () => {
  assert.match(ea, /#define\s+TRUSTED_STAGING_WORKER_BASE_URL "https:\/\/myearning-trading-staging\.digitalhisaab-app\.workers\.dev"/);
  assert.match(ea, /#define\s+TRUSTED_PRODUCTION_WORKER_BASE_URL "https:\/\/myearning-trading-backend\.digitalhisaab-app\.workers\.dev"/);
  assert.match(ea, /input string InpTradingWorkerUrl = "https:\/\/myearning-trading-staging\.digitalhisaab-app\.workers\.dev"/);
  assert.match(ea, /bool IsTrustedWorkerUrl\(const string url\)/);
  assert.match(ea, /url == TRUSTED_STAGING_WORKER_BASE_URL \|\| url == TRUSTED_PRODUCTION_WORKER_BASE_URL/);
  assert.match(ea, /if\(!IsTrustedWorkerUrl\(g_worker_base_url\)\)/);
  assert.doesNotMatch(ea, /StringFind\(g_worker_base_url|workers\.dev\*|http:\/\//);
  assert.match(ea, /exact allowlisted isolated Trading Worker HTTPS host/);
});

test("MT5 monitor only reports an XAUUSD chart symbol", () => {
  assert.match(ea, /bool IsXauUsdSymbol\(const string symbol\)/);
  assert.match(ea, /StringToUpper\(normalized\)/);
  assert.match(ea, /StringFind\(normalized, "XAUUSD"\) == 0/);
  assert.match(ea, /if\(!IsXauUsdSymbol\(Symbol\(\)\)\)/);
});

test("MT5 monitor sends complete signed v2 broker telemetry", () => {
  assert.match(ea, /\/v1\/device\/heartbeat/);
  assert.match(ea, /\/v2\/device\/heartbeat/);
  assert.match(ea, /telemetryVersion/);
  assert.match(ea, /positionsComplete/);
  assert.match(ea, /SYMBOL_TRADE_TICK_SIZE/);
  assert.match(ea, /SYMBOL_TRADE_TICK_VALUE_LOSS/);
  assert.match(ea, /SYMBOL_VOLUME_MIN/);
  assert.match(ea, /POSITION_IDENTIFIER/);
  assert.match(ea, /POSITION_PRICE_OPEN/);
  assert.match(ea, /POSITION_SL/);
  assert.match(ea, /x-device-timestamp/);
  assert.match(ea, /x-device-signature/);
  assert.match(ea, /CRYPT_HASH_SHA256/);
  assert.match(ea, /b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7/);
  assert.match(ea, /EventSetTimer\(g_timer_seconds\)/);
  assert.match(ea, /if\(g_timer_seconds < 35\) g_timer_seconds = 35/);
});

test("MT5 monitor never contains broker password or order-entry inputs", () => {
  assert.doesNotMatch(ea, /InpBrokerPassword|InpTradingPassword|ACCOUNT_PASSWORD/i);
  assert.match(ea, /InpOneTimePairingCode/);
  assert.match(ea, /Credentials remain memory-only/);
  assert.match(ea, /Each MT5 process start must claim a fresh, one-time pairing code/);
  assert.doesNotMatch(ea, /FileOpen\s*\(/);
  assert.doesNotMatch(ea, /GlobalVariable( set|get|del)/i);
  assert.doesNotMatch(ea, /SaveDevice|LoadDevice|TradingDevice\.dat/);
});

test("MT5 UTF-8 conversion uses MQL5 uchar arrays at conversion API boundaries", () => {
  assert.match(ea, /uchar temp\[\];\s*int copied = StringToCharArray\(value, temp/);
  assert.match(ea, /uchar response_bytes\[\];[\s\S]*CharArrayToString\(response_bytes, 0, -1, CP_UTF8\)/);
});

test("MT5 legacy HMAC known-answer vector remains unchanged while runtime uses v2", () => {
  const vectorBody = '{"sequence":7,"accountMode":"demo","symbol":"XAUUSDc","currency":"USC","balance":500.00,"equity":501.25,"margin":12.50,"freeMargin":488.75}';
  const canonical = "POST\n/v1/device/heartbeat\n1797960000\n7\n" + requireHash(vectorBody);
  const key = Buffer.from("1f".repeat(32), "hex");
  const actual = createHmacVector(key, canonical);
  assert.equal(actual, "dab34b9374698c4315413462f20a822f00e1c082e0cd46faa0e4223dfa4b0c12");
  const expectedBodyLine = '   string vector_body = "{\\"sequence\\":7,\\"accountMode\\":\\"demo\\",\\"symbol\\":\\"XAUUSDc\\",\\"currency\\":\\"USC\\",\\"balance\\":500.00,\\"equity\\":501.25,\\"margin\\":12.50,\\"freeMargin\\":488.75}";';
  const expectedCanonicalLine = '   string canonical = "POST\\n" + HEARTBEAT_V1_PATH + "\\n1797960000\\n7\\n" + BytesToHex(body_hash);';
  assert.ok(ea.includes(expectedBodyLine));
  assert.ok(ea.includes(expectedCanonicalLine));
  assert.match(ea, /string canonical = "POST\\n" \+ HEARTBEAT_PATH/);
});

function requireHash(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function createHmacVector(key, value) {
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

test("Cloudflare branch preview uses the isolated Agent staging identity namespace", () => {
  const config = readFileSync(new URL("../wrangler.staging.toml", import.meta.url), "utf8");
  const preview = config.split("[previews.vars]")[1] || "";
  assert.match(preview, /TRADING_TOKEN_ISSUER = "myearning-ai"/);
  assert.match(preview, /TRADING_TOKEN_AUDIENCE = "xau-trading-staging"/);
  assert.doesNotMatch(preview, /xau-trading(?!-staging)/);
});
