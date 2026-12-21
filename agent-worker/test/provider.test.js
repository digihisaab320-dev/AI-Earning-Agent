import test from "node:test";
import assert from "node:assert/strict";
import { callModel } from "../src/index.js";
import { routeUserAuth } from "../src/auth.js";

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

test("zero-cost mode blocks OpenAI API calls even when a user key is configured", async () => {
  const apiKey = "sk-user-private-test-key-123456789012345";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  let requested = false;
  globalThis.fetch = async () => { requested = true; throw new Error("OpenAI must not be called in zero-cost mode"); };
  try {
    await assert.rejects(
      callModel({
        DB: userDb("openai", encrypted.stored),
        USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret,
        GEMINI_FREE_TIER_ONLY: "true"
      }, "Return JSON", 128, "user-private-123"),
      /PAID_PROVIDER_DISABLED_ZERO_COST/
    );
    assert.equal(requested, false);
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


test("Gemini API calls fail closed unless free-tier-only billing is explicitly verified", async () => {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  let requested = false;
  globalThis.fetch = async () => { requested = true; throw new Error("Gemini must not be called without free-tier confirmation"); };
  try {
    await assert.rejects(
      callModel({
        DB: userDb("gemini", encrypted.stored),
        USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret
      }, "Return JSON", 128, "user-private-123"),
      /FREE_TIER_NOT_CONFIRMED_ZERO_COST/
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
      USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret,
      GEMINI_FREE_TIER_ONLY: "true",
      GEMINI_MODEL: "gemini-2.5-flash"
    }, "Return JSON", 128, "user-private-123");
    assert.deepEqual(result, { title: "Gemini", summary: "Private" });
    assert.match(captured.url, /generativelanguage\.googleapis\.com/);
    assert.match(captured.url, /models\/gemini-3\.5-flash-lite:generateContent/);
    assert.equal(captured.options.headers["x-goog-api-key"], apiKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gemini quota exhaustion does not fall back to potentially billable OpenAI", async () => {
  const primaryKey = "AIza-primary-user-key-123456789012345";
  const fallbackKey = "sk-fallback-user-key-123456789012345";
  const primary = await encryptedKey(primaryKey);
  const fallback = await encryptedKey(fallbackKey, primary.secret);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return new Response("quota", { status: 429 });
  };
  try {
    await assert.rejects(
      callModel({
        DB: userDb("gemini", primary.stored, "openai", fallback.stored),
        USER_CREDENTIALS_ENCRYPTION_KEY: primary.secret,
        GEMINI_FREE_TIER_ONLY: "true"
      }, "Return JSON", 128, "user-private-123"),
      /PROVIDER_QUOTA_EXCEEDED/
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /generativelanguage/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


async function providerTestFixture() {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const token = "test-session-token-private";
  const tokenHash = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
  const DB = {
    prepare(sql) {
      if (sql.includes("SELECT u.id,u.email FROM user_sessions")) {
        return { bind(hash) {
          assert.equal(hash, tokenHash);
          return { first: async () => ({ id: "user-private-123", email: "private@example.test" }) };
        } };
      }
      if (sql.includes("INSERT INTO auth_rate_limits")) {
        return { bind() { return { first: async () => ({ attempts: 1 }) }; } };
      }
      if (sql.includes("SELECT selected_provider FROM user_agent_settings")) {
        return { bind(userId) {
          assert.equal(userId, "user-private-123");
          return { first: async () => ({ selected_provider: "gemini" }) };
        } };
      }
      if (sql.includes("SELECT provider,encrypted_api_key FROM provider_credentials")) {
        return { bind(userId, provider) {
          assert.equal(userId, "user-private-123");
          assert.equal(provider, "gemini");
          return { first: async () => ({ provider: "gemini", encrypted_api_key: encrypted.stored }) };
        } };
      }
      throw new Error("Unexpected provider-test SQL: " + sql);
    }
  };
  return {
    apiKey, token,
    env: { DB, USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret, GEMINI_FREE_TIER_ONLY: "true" }
  };
}

test("provider connection test pins the free-tier model and ignores a legacy model override", async () => {
  const fixture = await providerTestFixture();
  fixture.env.GEMINI_MODEL = "gemini-2.5-flash";
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  globalThis.fetch = async (url, options) => {
    requestedUrl = String(url);
    assert.equal(options.headers["x-goog-api-key"], fixture.apiKey);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "OK" }] } }] }), { status: 200 });
  };
  try {
    const request = new Request("https://worker.example/v1/providers/test", {
      method: "POST",
      headers: { authorization: "Bearer " + fixture.token, "content-type": "application/json" },
      body: "{}"
    });
    const response = await routeUserAuth(request, fixture.env, new URL(request.url));
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.model, "gemini-3.5-flash-lite");
    assert.match(requestedUrl, /models\/gemini-3\.5-flash-lite:generateContent/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider connection test returns a safe network diagnostic without exposing the key", async () => {
  const fixture = await providerTestFixture();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("network unavailable"); };
  try {
    const request = new Request("https://worker.example/v1/providers/test", {
      method: "POST",
      headers: { authorization: "Bearer " + fixture.token, "content-type": "application/json" },
      body: "{}"
    });
    const response = await routeUserAuth(request, fixture.env, new URL(request.url));
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.error, "PROVIDER_NETWORK_ERROR");
    assert.equal(JSON.stringify(body).includes(fixture.apiKey), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("YouTube generation falls back once to the secondary free-tier Gemini model after HTTP 503", async () => {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async (url, options) => {
    requestedUrls.push(String(url));
    assert.equal(options.headers["x-goog-api-key"], apiKey);
    if (requestedUrls.length <= 2) {
      return new Response(JSON.stringify({ error: { code: 503, message: "temporarily unavailable" } }), {
        status: 503, headers: { "content-type": "application/json" }
      });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "Recovered", summary: "Fallback succeeded" }) }] } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await callModel({
      DB: userDb("gemini", encrypted.stored),
      USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret,
      GEMINI_FREE_TIER_ONLY: "true",
      GEMINI_503_RETRY_DELAY_MS: "0"
    }, "Return JSON", 128, "user-private-123", "gemini-3.1-flash-lite");
    assert.deepEqual(result, { title: "Recovered", summary: "Fallback succeeded" });
    assert.equal(requestedUrls.length, 3);
    assert.ok(requestedUrls[0].includes("/models/gemini-3.5-flash-lite:generateContent"));
    assert.ok(requestedUrls[1].includes("/models/gemini-3.5-flash-lite:generateContent"));
    assert.ok(requestedUrls[2].includes("/models/gemini-3.1-flash-lite:generateContent"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("model failover is opt-in and does not change non-YouTube provider calls", async () => {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async url => {
    requestedUrls.push(String(url));
    return new Response("temporarily unavailable", { status: 503 });
  };
  try {
    await assert.rejects(
      callModel({
        DB: userDb("gemini", encrypted.stored),
        USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret,
        GEMINI_FREE_TIER_ONLY: "true"
      }, "Return JSON", 128, "user-private-123"),
      /PROVIDER_REQUEST_FAILED_503/
    );
    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].includes("/models/gemini-3.5-flash-lite:generateContent"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("YouTube Gemini fallback retries once after a secondary-model HTTP 503", async () => {
  const apiKey = "AIza-user-private-test-key-1234567890";
  const encrypted = await encryptedKey(apiKey);
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  globalThis.fetch = async (url, options) => {
    requestedUrls.push(String(url));
    assert.equal(options.headers["x-goog-api-key"], apiKey);
    if (requestedUrls.length <= 3) {
      return new Response(JSON.stringify({ error: { code: 503, message: "temporarily unavailable" } }), {
        status: 503, headers: { "content-type": "application/json" }
      });
    }
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ title: "Recovered", summary: "Retry succeeded" }) }] } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await callModel({
      DB: userDb("gemini", encrypted.stored),
      USER_CREDENTIALS_ENCRYPTION_KEY: encrypted.secret,
      GEMINI_FREE_TIER_ONLY: "true",
      GEMINI_503_RETRY_DELAY_MS: "0"
    }, "Return JSON", 128, "user-private-123", "gemini-3.1-flash-lite");
    assert.deepEqual(result, { title: "Recovered", summary: "Retry succeeded" });
    assert.equal(requestedUrls.length, 4);
    assert.ok(requestedUrls[0].includes("/models/gemini-3.5-flash-lite:generateContent"));
    assert.ok(requestedUrls[1].includes("/models/gemini-3.5-flash-lite:generateContent"));
    assert.ok(requestedUrls[2].includes("/models/gemini-3.1-flash-lite:generateContent"));
    assert.ok(requestedUrls[3].includes("/models/gemini-3.1-flash-lite:generateContent"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
