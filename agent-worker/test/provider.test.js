import test from "node:test";
import assert from "node:assert/strict";
import { callModel } from "../src/index.js";

const encoder = new TextEncoder();
function b64(bytes) {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary);
}
async function encryptedKey(apiKey, existingSecret = null) {
  const rawKey = existingSecret ? Uint8Array.from(atob(existingSecret), char => char.charCodeAt(0)) : crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt"]);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(apiKey));
  return {
    secret: b64(rawKey),
    stored: b64(iv) + "." + b64(new Uint8Array(cipher))
  };
}
function userDb(provider, stored, fallback = null, fallbackStored = null) {
  return {
    prepare(sql) {
      if (sql.includes("FROM user_agent_settings")) {
        return { bind(userId) {
          assert.equal(userId, "user-private-123");
          return { first: async () => ({ selected_provider: provider, fallback_provider: fallback }) };
        } };
      }
      assert.match(sql, /FROM provider_credentials WHERE user_id=\? AND provider=\?/);
      return { bind(userId, requestedProvider) {
        assert.equal(userId, "user-private-123");
        const selected = requestedProvider === provider ? stored : requestedProvider === fallback ? fallbackStored : null;
        return { first: async () => selected ? ({ provider: requestedProvider, encrypted_api_key: selected }) : null };
      } };
    }
  };
}

test("OpenAI generation uses only the authenticated user's decrypted key", async () => {
  const apiKey = "sk-user-private-test-key-123456789012345";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ title: "Hello", summary: "World" }) }] }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await callModel({
      DB: userDb("openai", encrypted.stored),
      USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret
    }, "Return JSON", 128, "user-private-123");
    assert.deepEqual(result, { title: "Hello", summary: "World" });
    assert.equal(captured.url, "https://api.openai.com/v1/responses");
    assert.equal(captured.options.headers.authorization, "Bearer " + apiKey);
    assert.equal(JSON.parse(captured.options.body).model, "gpt-5-mini");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a user without saved credentials cannot fall back to the owner's global Gemini key", async () => {
  let requested = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { requested = true; throw new Error("unexpected provider call"); };
  try {
    await assert.rejects(
      callModel({
        GEMINI_API_KEY: "owner-global-key-must-not-be-shared",
        DB: { prepare() { return { bind() { return { first: async () => null }; } }; } }
      }, "Return JSON", 64, "user-private-123"),
      /AI_PROVIDER_NOT_CONFIGURED/
    );
    assert.equal(requested, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini generation uses the authenticated user's encrypted provider key", async () => {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "Gemini", summary: "Private" }) }] } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await callModel({
      DB: userDb("gemini", encrypted.stored),
      USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret
    }, "Return JSON", 128, "user-private-123");
    assert.deepEqual(result, { title: "Gemini", summary: "Private" });
    assert.match(captured.url, /generativelanguage\.googleapis\.com/);
    assert.equal(captured.options.headers["x-goog-api-key"], apiKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("configured fallback provider is used after primary quota failure", async () => {
  const primaryKey = "AIza-primary-user-key-123456789012345";
  const fallbackKey = "sk-fallback-user-key-123456789012345";
  const primary = await encryptedKey(primaryKey);
  const fallback = await encryptedKey(fallbackKey, primary.secret);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.includes("generativelanguage.googleapis.com")) return new Response("quota", { status: 429 });
    return new Response(JSON.stringify({
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ title: "Fallback", summary: "Used" }) }] }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await callModel({
      DB: userDb("gemini", primary.stored, "openai", fallback.stored),
      USER_CREDENTIALS_ENCRYPTION_KEY: primary.secret
    }, "Return JSON", 128, "user-private-123");
    assert.deepEqual(result, { title: "Fallback", summary: "Used" });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.headers["x-goog-api-key"], primaryKey);
    assert.equal(calls[1].options.headers.authorization, "Bearer " + fallbackKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
