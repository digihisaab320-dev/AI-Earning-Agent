import test from "node:test";
import assert from "node:assert/strict";
import { passphraseSetupPage } from "../src/passphraseSetupPage.js";

test("first-time setup page uses existing owner login and never exposes migration secret", async () => {
  const response = passphraseSetupPage();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await response.text();
  assert.match(html, /\/v1\/auth\/login/);
  assert.match(html, /\/v1\/auth\/passphrase\/setup/);
  assert.match(html, /crypto\.getRandomValues/);
  assert.match(html, /Save these passphrases now/);
  assert.doesNotMatch(html, /OWNER_MIGRATION_TOKEN|x-owner-migration-token/);
  assert.doesNotMatch(html, /localStorage|sessionStorage/);
});
