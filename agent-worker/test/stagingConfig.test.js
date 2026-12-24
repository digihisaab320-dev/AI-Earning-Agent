import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const config = await readFile(new URL("../wrangler.staging.toml", import.meta.url), "utf8");

test("Agent Worker staging config targets a distinct Worker, D1 and R2 bucket", () => {
  assert.match(config, /^name = "myearning-ai-backend-staging"$/m);
  assert.match(config, /database_name = "myearning-agent-staging"/);
  assert.match(config, /bucket_name = "myearning-scene-visuals-staging"/);
  assert.match(config, /database_id = "REPLACE_WITH_DEDICATED_STAGING_D1_DATABASE_ID"/);
  assert.doesNotMatch(config, /database_name = "myearning-agent"/);
  assert.doesNotMatch(config, /bucket_name = "myearning-scene-visuals"/);
});

test("Agent Worker staging config has staging-only identity audience and no cron", () => {
  assert.match(config, /APP_ENV = "staging"/);
  assert.match(config, /TRADING_TOKEN_AUDIENCE = "xau-trading-staging"/);
  assert.doesNotMatch(config, /^\[triggers\]/m);
  assert.doesNotMatch(config, /crons\s*=/);
});

test("Agent Worker staging config does not embed credentials or production endpoints", () => {
  assert.doesNotMatch(config, /TRADING_IDENTITY_HMAC_SECRET\s*=/);
  assert.doesNotMatch(config, /USER_CREDENTIALS_ENCRYPTION_KEY\s*=/);
  assert.doesNotMatch(config, /myearning-ai-backend\.digitalhisaab-app\.workers\.dev/);
});
