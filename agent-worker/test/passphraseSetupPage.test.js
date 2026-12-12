import test from "node:test";
import assert from "node:assert/strict";
import { passphraseSetupPage } from "../src/passphraseSetupPage.js";

test("one-time setup page accepts the three existing phrases and never asks for email login", async () => {
  const response = passphraseSetupPage();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await response.text();
  assert.match(html, /PASSPHRASE_BOOTSTRAP_TOKEN|One-time setup key/);
  assert.match(html, /\/v1\/auth\/passphrase\/setup/);
  assert.match(html, /bootstrapToken/);
  assert.match(html, /passphrases/);
  assert.doesNotMatch(html, /\/v1\/auth\/login|Owner email|Owner password|crypto\.getRandomValues|localStorage|sessionStorage/);
});
