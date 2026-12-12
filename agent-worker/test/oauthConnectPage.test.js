import test from "node:test";
import assert from "node:assert/strict";
import { oauthConnectPage } from "../src/oauthConnectPage.js";

test("browser OAuth page uses passphrase login and does not persist session tokens", async () => {
  const response = oauthConnectPage();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  const html = await response.text();
  assert.match(html, /\/v1\/auth\/passphrase\/login/);
  assert.match(html, /\/v2\/publishing\/" \+ platform \+ "\/connect/);
  assert.match(html, /connect\("youtube"/);
  assert.match(html, /connect\("gumroad"/);
  assert.match(html, /session stays only in this page's memory/);
  assert.doesNotMatch(html, /localStorage|sessionStorage/);
});
