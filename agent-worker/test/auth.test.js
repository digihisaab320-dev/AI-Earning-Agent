import test from "node:test";
import assert from "node:assert/strict";
import { authenticateUser, routeUserAuth as routeUserAuthForTest } from "../src/auth.js";

function fakeDb(row) {
  let sql = "";
  let values = [];
  return {
    prepare(query) {
      sql = query;
      return {
        bind(...args) { values = args; return this; },
        async first() { return row; }
      };
    },
    inspect() { return { sql, values }; }
  };
}

test("session authentication requires an active, unexpired session and enabled account", async () => {
  const db = fakeDb({ id: "user-1", email: "owner@example.com" });
  const request = new Request("https://agent.example/v1/auth/me", {
    headers: { authorization: "Bearer valid-session-token" }
  });
  const user = await authenticateUser(request, { DB: db });
  assert.deepEqual(user, { id: "user-1", email: "owner@example.com" });
  const { sql, values } = db.inspect();
  assert.ok(sql.includes("s.revoked_at IS NULL"));
  assert.ok(sql.includes("s.expires_at>?"));
  assert.ok(sql.includes("u.disabled_at IS NULL"));
  assert.equal(values.length, 2);
});

test("requests without bearer session are rejected before database access", async () => {
  let touched = false;
  const DB = { prepare() { touched = true; throw new Error("DB should not be queried"); } };
  const user = await authenticateUser(new Request("https://agent.example/v1/auth/me"), { DB });
  assert.equal(user, null);
  assert.equal(touched, false);
});

test("malformed bearer token is rejected", async () => {
  let touched = false;
  const DB = { prepare() { touched = true; throw new Error("DB should not be queried"); } };
  const user = await authenticateUser(new Request("https://agent.example/v1/auth/me", {
    headers: { authorization: "Bearer token with spaces" }
  }), { DB });
  assert.equal(user, null);
  assert.equal(touched, false);
});


test("account endpoints reject oversized JSON bodies even without Content-Length", async () => {
  const { routeUserAuth } = await import("../src/auth.js");
  let touched = false;
  const DB = { prepare() { touched = true; throw new Error("DB should not be queried"); } };
  const body = JSON.stringify({ email: "user@example.com", password: "x".repeat(9000) });
  const response = await routeUserAuth(new Request("https://agent.example/v1/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body
  }), { DB }, new URL("https://agent.example/v1/auth/register"));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "INVALID_JSON" });
  assert.equal(touched, false);
});

test("provider status returns available provider names but never encrypted credentials", async () => {
  const { routeUserAuth } = await import("../src/auth.js");
  const response = await routeUserAuth(new Request("https://agent.example/v1/providers", {
    headers: { authorization: "Bearer valid-session-token" }
  }), { DB: {
    prepare(query) {
      if (query.includes("FROM user_sessions")) return { bind() {
        return { first: async () => ({ id: "user-1", email: "user@example.com" }) };
      } };
      if (query.includes("FROM user_agent_settings")) return { bind(userId) {
        assert.equal(userId, "user-1");
        return { first: async () => ({ selected_provider: "gemini", fallback_provider: "openai", updated_at: "2026-12-07T00:00:00.000Z" }) };
      } };
      if (query.includes("FROM provider_credentials")) return { bind(userId) {
        assert.equal(userId, "user-1");
        return { all: async () => ({ results: [{ provider: "gemini" }, { provider: "openai" }] }) };
      } };
      throw new Error("Unexpected SQL: " + query);
    }
  } }, new URL("https://agent.example/v1/providers"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, {
    provider: "gemini", fallbackProvider: null, configured: true,
    availableProviders: ["gemini"], updatedAt: "2026-12-07T00:00:00.000Z"
  });
  assert.equal(JSON.stringify(body).includes("ciphertext-secret"), false);
});


test("OpenAI API keys cannot be saved under the permanent zero-cost policy", async () => {
  const { routeUserAuth } = await import("../src/auth.js");
  let wrote = false;
  const env = { DB: {
    prepare(query) {
      return { bind() {
        if (query.includes("FROM user_sessions")) return { first: async () => ({ id: "user-1", email: "user@example.com" }) };
        wrote = true;
        return { run: async () => ({ meta: { changes: 1 } }) };
      } };
    }
  } };
  const response = await routeUserAuth(new Request("https://agent.example/v1/providers", {
    method: "PUT",
    headers: { authorization: "Bearer valid-session-token", "content-type": "application/json" },
    body: JSON.stringify({ provider: "openai", apiKey: "sk-user-private-api-key-123456789012" })
  }), env, new URL("https://agent.example/v1/providers"));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "PAID_PROVIDER_DISABLED_ZERO_COST" });
  assert.equal(wrote, false);
});

test("OpenAI cannot be selected as primary or fallback", async () => {
  const { routeUserAuth } = await import("../src/auth.js");
  let wrote = false;
  const env = { DB: {
    prepare(query) {
      return { bind() {
        if (query.includes("FROM user_sessions")) return { first: async () => ({ id: "user-1", email: "user@example.com" }) };
        wrote = true;
        return { first: async () => ({ configured: 1 }), run: async () => ({ meta: { changes: 1 } }) };
      } };
    }
  } };
  const response = await routeUserAuth(new Request("https://agent.example/v1/providers/selection", {
    method: "PUT",
    headers: { authorization: "Bearer valid-session-token", "content-type": "application/json" },
    body: JSON.stringify({ provider: "gemini", fallbackProvider: "openai" })
  }), env, new URL("https://agent.example/v1/providers/selection"));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "PAID_PROVIDER_DISABLED_ZERO_COST" });
  assert.equal(wrote, false);
});


test("new registrations fail closed until transactional email delivery is configured", async () => {
  const db = { prepare(sql) {
    assert.ok(sql.includes("auth_rate_limits"));
    return { bind() { return { first: async () => ({ attempts: 1 }) }; } };
  } };
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "new@example.com", password: "long-enough-password" })
  }), { DB: db }, new URL("https://agent.example/v1/auth/register"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "EMAIL_DELIVERY_NOT_CONFIGURED" });
});

test("correct password is still rejected until email ownership is verified", async () => {
  const password = "a-long-enough-password";
  const salt = Buffer.alloc(16, 9);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" }, material, 256
  );
  const passwordHash = Buffer.from(bits).toString("base64");
  const db = { prepare(sql) {
    return {
      first: async () => sql.includes("SELECT COUNT(*)") ? ({ total: 0 }) : null,
      bind() {
        if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
        if (sql.includes("FROM users")) return { first: async () => ({
          id: "unverified-user", email: "unverified@example.com", password_hash: passwordHash,
          password_salt: salt.toString("base64"), email_verified: 0
        }) };
        throw new Error("Unexpected SQL: " + sql);
      }
    };
  } };
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "unverified@example.com", password })
  }), { DB: db, TRUSTED_ACCOUNT_EMAILS: "unverified@example.com" }, new URL("https://agent.example/v1/auth/login"));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "EMAIL_NOT_VERIFIED" });
});


test("verification link GET renders a confirmation form without consuming the token", async () => {
  let databaseTouched = false;
  const db = { prepare() {
    databaseTouched = true;
    throw new Error("GET must not consume verification tokens");
  } };
  const token = "A".repeat(43);
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/verify?token=" + token),
    { DB: db },
    new URL("https://agent.example/v1/auth/verify?token=" + token)
  );
  assert.equal(response.status, 200);
  assert.match(await response.text(), /method="post" action="\/v1\/auth\/verify"/);
  assert.equal(databaseTouched, false);
});

test("verification POST consumes a one-time token and records verified ownership", async () => {
  const statements = [];
  const db = { prepare(sql) {
    statements.push(sql);
    return {
      bind() {
        if (sql.includes("UPDATE email_action_tokens")) return { first: async () => ({ user_id: "verified-user" }) };
        if (sql.includes("INSERT OR IGNORE INTO verified_emails")) return { run: async () => ({ meta: { changes: 1 } }) };
        throw new Error("Unexpected SQL: " + sql);
      }
    };
  } };
  const token = "B".repeat(43);
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "token=" + token
  }), { DB: db }, new URL("https://agent.example/v1/auth/verify"));
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Email verified/);
  assert.ok(statements.some(sql => sql.includes("UPDATE email_action_tokens")));
  assert.ok(statements.some(sql => sql.includes("verified_emails")));
});


test("registration sends a Brevo verification email and never creates a pre-verified session", async () => {
  const originalFetch = globalThis.fetch;
  let sentUrl = "";
  let sentBody = null;
  const statements = [];
  globalThis.fetch = async (url, options) => {
    sentUrl = String(url);
    sentBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ messageId: "test-message" }), { status: 201 });
  };
  const db = { prepare(sql) {
    statements.push(sql);
    return {
      first: async () => sql.includes("SELECT COUNT(*)") ? ({ total: 0 }) : null,
      bind() {
        if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
        if (sql.includes("SELECT id FROM users")) return { first: async () => null };
        if (sql.includes("INSERT INTO users")) return { run: async () => ({ meta: { changes: 1 } }) };
        if (sql.includes("INSERT INTO user_agent_settings")) return { run: async () => ({ meta: { changes: 1 } }) };
        if (sql.includes("UPDATE email_action_tokens")) return { run: async () => ({ meta: { changes: 1 } }) };
        if (sql.includes("INSERT INTO email_action_tokens")) return { run: async () => ({ meta: { changes: 1 } }) };
        throw new Error("Unexpected SQL: " + sql);
      }
    };
  } };
  try {
    const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "new@example.com", password: "a-long-enough-password" })
    }), { DB: db, BREVO_API_KEY: "test-api-key", AUTH_EMAIL_FROM: "noreply@example.test", TRUSTED_ACCOUNT_EMAILS: "owner@example.com,new@example.com,friend@example.com" },
    new URL("https://agent.example/v1/auth/register"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.verificationRequired, true);
    assert.equal("session" in body, false);
    assert.equal(sentUrl, "https://api.brevo.com/v3/smtp/email");
    assert.equal(sentBody.to[0].email, "new@example.com");
    assert.match(sentBody.htmlContent, /\/v1\/auth\/verify\?token=/);
    assert.ok(statements.some(sql => sql.includes("email_action_tokens")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("password recovery emails a reset link and revokes sessions after a valid reset", async () => {
  const originalFetch = globalThis.fetch;
  let sentBody = null;
  globalThis.fetch = async (_url, options) => {
    sentBody = JSON.parse(options.body);
    return new Response(JSON.stringify({ messageId: "reset-message" }), { status: 201 });
  };
  const resetStatements = [];
  const resetDb = { prepare(sql) {
    resetStatements.push(sql);
    return {
      bind() {
        if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
        if (sql.includes("SELECT id,email,EXISTS")) return { first: async () => ({
          id: "verified-user", email: "verified@example.com", email_verified: 1
        }) };
        if (sql.includes("UPDATE email_action_tokens")) return { run: async () => ({ meta: { changes: 1 } }) };
        if (sql.includes("INSERT INTO email_action_tokens")) return { run: async () => ({ meta: { changes: 1 } }) };
        throw new Error("Unexpected reset-request SQL: " + sql);
      }
    };
  } };
  try {
    const requested = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/forgot-password", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "verified@example.com" })
    }), { DB: resetDb, BREVO_API_KEY: "test-api-key", AUTH_EMAIL_FROM: "noreply@example.test" },
    new URL("https://agent.example/v1/auth/forgot-password"));
    assert.equal(requested.status, 200);
    assert.match(sentBody.htmlContent, /\/v1\/auth\/reset\?token=/);
    const token = sentBody.htmlContent.match(/token=([A-Za-z0-9_-]+)/)[1];

    const preview = await routeUserAuthForTest(
      new Request("https://agent.example/v1/auth/reset?token=" + token),
      { DB: {} },
      new URL("https://agent.example/v1/auth/reset?token=" + token)
    );
    assert.equal(preview.status, 200);
    assert.match(await preview.text(), /action="\/v1\/auth\/reset-password"/);

    const password = "a-new-secure-password";
    const resetStatementsAfterEmail = [];
    const resetSubmitDb = { prepare(sql) {
      resetStatementsAfterEmail.push(sql);
      return {
        bind() {
          if (sql.includes("SELECT user_id FROM email_action_tokens")) return { first: async () => ({ user_id: "verified-user" }) };
          if (sql.includes("UPDATE email_action_tokens")) return { first: async () => ({ user_id: "verified-user" }) };
          if (sql.includes("UPDATE users SET password_hash")) return { run: async () => ({ meta: { changes: 1 } }) };
          if (sql.includes("UPDATE user_sessions")) return { run: async () => ({ meta: { changes: 1 } }) };
          throw new Error("Unexpected reset-submit SQL: " + sql);
        }
      };
    } };
    const submitted = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, password }).toString()
    }), { DB: resetSubmitDb }, new URL("https://agent.example/v1/auth/reset-password"));
    assert.equal(submitted.status, 200);
    assert.match(await submitted.text(), /Password updated/);
    assert.ok(resetStatementsAfterEmail.some(sql => sql.includes("UPDATE users SET password_hash")));
    assert.ok(resetStatementsAfterEmail.some(sql => sql.includes("UPDATE user_sessions")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("registration creates user and default settings in one D1 batch", async () => {
  const originalFetch = globalThis.fetch;
  const batches = [];
  globalThis.fetch = async () => new Response(JSON.stringify({ messageId: "test-message" }), { status: 201 });
  const db = {
    prepare(sql) {
      return {
        first: async () => sql.includes("SELECT COUNT(*)") ? ({ total: 0 }) : null,
        bind() {
          if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
          if (sql.includes("SELECT COUNT(*)")) return { first: async () => ({ total: 0 }) };
          if (sql.includes("SELECT id FROM users")) return { first: async () => null };
          if (sql.includes("INSERT INTO users") || sql.includes("INSERT INTO user_agent_settings") ||
              sql.includes("UPDATE email_action_tokens") || sql.includes("INSERT INTO email_action_tokens")) {
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          throw new Error("Unexpected SQL outside batch: " + sql);
        }
      };
    },
    async batch(statements) {
      batches.push(statements);
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  try {
    const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "new@example.com", password: "a-long-enough-password" })
    }), {
      DB: db, BREVO_API_KEY: "test-api-key", AUTH_EMAIL_FROM: "noreply@example.test",
      TRUSTED_ACCOUNT_EMAILS: "owner@example.com,new@example.com"
    }, new URL("https://agent.example/v1/auth/register"));
    assert.equal(response.status, 200);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unexpected auth database exceptions return a safe service error instead of an unhandled Worker exception", async () => {
  const originalError = console.error;
  let logged = "";
  console.error = (...args) => { logged += args.join(" "); };
  try {
    const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "private@example.com", password: "a-long-enough-password" })
    }), {
      DB: { prepare() { throw new Error("D1 database temporarily unavailable"); } },
      BREVO_API_KEY: "test-api-key", AUTH_EMAIL_FROM: "noreply@example.test",
      TRUSTED_ACCOUNT_EMAILS: "private@example.com"
    }, new URL("https://agent.example/v1/auth/register"));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "AUTH_TEMPORARILY_UNAVAILABLE" });
    assert.match(logged, /unhandled_route_exception/);
    assert.equal(logged.includes("private@example.com"), false);
  } finally {
    console.error = originalError;
  }
});



test("passphrase login creates a user-scoped session without requiring an email address", async () => {
  const phrase = "river-copper-willow-pixel-comet-663!";
  const salt = Buffer.alloc(16, 17);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(phrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" }, material, 256
  );
  const storedHash = Buffer.from(bits).toString("base64");
  const statements = [];
  const DB = { prepare(sql) {
    statements.push(sql);
    return {
      async all() {
        if (sql.includes("FROM user_passphrases")) return { results: [{
          id: "friend-1", email: "private@accounts.myearning.invalid", disabled_at: null,
          passphrase_hash: storedHash, passphrase_salt: salt.toString("base64")
        }] };
        throw new Error("Unexpected all SQL: " + sql);
      },
      bind() {
        if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
        if (sql.includes("INSERT INTO user_sessions")) return { run: async () => ({ meta: { changes: 1 } }) };
        if (sql.includes("FROM provider_credentials")) return { first: async () => null };
        throw new Error("Unexpected bound SQL: " + sql);
      }
    };
  } };
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/passphrase/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: phrase })
  }), { DB }, new URL("https://agent.example/v1/auth/passphrase/login"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.id, "friend-1");
  assert.ok(body.session.token.length >= 40);
  assert.equal(body.providerConfigured, false);
  assert.ok(statements.some(sql => sql.includes("INSERT INTO user_sessions")));
});

test("passphrase setup is owner-authenticated, token-protected and one-time", async () => {
  const statements = [];
  const batches = [];
  const DB = { prepare(sql) {
    statements.push(sql);
    return {
      async first() {
        if (sql.includes("COUNT(*) AS total FROM user_passphrases")) return { total: 0 };
        if (sql.includes("COUNT(*) AS total FROM users")) return { total: 1 };
        throw new Error("Unexpected unbound first SQL: " + sql);
      },
      bind() {
        if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "owner-1", email: "owner@example.com" }) };
        if (sql.includes("auth_rate_limits")) return { first: async () => ({ attempts: 1 }) };
        if (sql.includes("FROM users WHERE id=?")) return { first: async () => ({ id: "owner-1" }) };
        if (sql.includes("UPDATE users SET password_hash") || sql.includes("INSERT INTO users") ||
            sql.includes("INSERT INTO user_agent_settings") || sql.includes("INSERT INTO user_passphrases")) return {};
        throw new Error("Unexpected bound SQL: " + sql);
      }
    };
  }, async batch(items) { batches.push(items); return items.map(() => ({ meta: { changes: 1 } })); } };
  const phrases = [
    "owner-nova-falcon-maple-quartz-onyx-744!",
    "friend-river-copper-willow-pixel-comet-663!",
    "friend-pixel-onyx-summit-amber-nova-868!"
  ];
  const token = "owner-migration-token-with-more-than-32-characters";
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/passphrase/setup", {
    method: "POST",
    headers: {
      authorization: "Bearer valid-session-token",
      "x-owner-migration-token": token,
      "content-type": "application/json"
    },
    body: JSON.stringify({ passphrases: phrases })
  }), { DB, OWNER_MIGRATION_TOKEN: token }, new URL("https://agent.example/v1/auth/passphrase/setup"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, accountsProvisioned: 3, ownerUserId: "owner-1" });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 8);
  assert.ok(statements.some(sql => sql.includes("FROM user_passphrases")));
});
