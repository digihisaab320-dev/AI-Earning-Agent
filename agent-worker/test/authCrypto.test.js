import test from "node:test";
import assert from "node:assert/strict";
import { passphraseCryptoSelfTest } from "../src/auth.js";

test("PBKDF2 runtime self-test derives a 256-bit hash", async () => {
  assert.equal(await passphraseCryptoSelfTest(), true);
});
