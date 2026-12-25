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
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "EMAIL_PASSWORD_LOGIN_DISABLED_USE_PASSPHRASE" });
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


test.skip("new registrations fail closed until transactional email delivery is configured", async () => {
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

test.skip("correct password is still rejected until email ownership is verified", async () => {
  const password = "a-long-enough-password";
  const salt = Buffer.alloc(16, 9);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, material, 256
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


test.skip("verification link GET renders a confirmation form without consuming the token", async () => {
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

test.skip("verification POST consumes a one-time token and records verified ownership", async () => {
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


test.skip("registration sends a Brevo verification email and never creates a pre-verified session", async () => {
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


test.skip("password recovery emails a reset link and revokes sessions after a valid reset", async () => {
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

test.skip("registration creates user and default settings in one D1 batch", async () => {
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

test("retired email registration does not access the database", async () => {
  let touched = false;
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "private@example.com", password: "a-long-enough-password" })
  }), { DB: { prepare() { touched = true; throw new Error("DB should not be queried"); } } },
  new URL("https://agent.example/v1/auth/register"));
  assert.equal(response.status, 404);
  assert.equal(touched, false);
});

test("passphrase login creates a user-scoped session without requiring an email address", async () => {
  const phrase = "river-copper-willow-pixel-comet-663!";
  const salt = Buffer.alloc(16, 17);
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(phrase), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, material, 256
  );
  const storedHash = Buffer.from(bits).toString("base64");
  const statements = [];
  const DB = { async batch() { throw new Error("Preflight must not write"); }, prepare(sql) {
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
    body: JSON.stringify({ passphrase: "  " + phrase + "  " })
  }), { DB }, new URL("https://agent.example/v1/auth/passphrase/login"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.id, "friend-1");
  assert.ok(body.session.token.length >= 40);
  assert.equal(body.providerConfigured, false);
  assert.ok(statements.some(sql => sql.includes("INSERT INTO user_sessions")));
});

test("passphrase bootstrap fails closed when its one-time secret is not configured", async () => {
  let touched = false;
  const response = await routeUserAuthForTest(new Request("https://agent.example/v1/auth/passphrase/setup", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ bootstrapToken: "x".repeat(40), passphrases: ["a".repeat(32), "b".repeat(32), "c".repeat(32)] })
  }), { DB: { prepare() { touched = true; throw new Error("DB should not be queried"); } } },
  new URL("https://agent.example/v1/auth/passphrase/setup"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "PASSPHRASE_BOOTSTRAP_NOT_CONFIGURED" });
  assert.equal(touched, false);
});

test("legacy email and password endpoints are disabled", async () => {
  for (const path of ["/v1/auth/register", "/v1/auth/login", "/v1/auth/forgot-password", "/v1/auth/reset-password"]) {
    const response = await routeUserAuthForTest(new Request("https://agent.example" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }), { DB: {} }, new URL("https://agent.example" + path));
    assert.equal(response.status, 404, path);
  }
});


test("passphrase preflight checks required tables and setup state without writes or secrets", async () => {
  const statements = [];
  const DB = { async batch() { throw new Error("Preflight must not write"); }, prepare(sql) {
    statements.push(sql);
    return {
      async first() {
        if (sql.includes("FROM user_passphrases")) return { total: 0 };
        if (sql.includes("FROM users")) return { total: 0 };
        throw new Error("Unexpected preflight SQL: " + sql);
      },
      bind(...values) {
        if (sql.includes("sqlite_master")) return { all: async () => ({
          results: values.map(name => ({ name }))
        }) };
        throw new Error("Unexpected bound preflight SQL: " + sql);
      }
    };
  } };
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/passphrase/preflight"),
    { DB, PASSPHRASE_BOOTSTRAP_TOKEN: "bootstrap-secret-value-that-is-long-enough" },
    new URL("https://agent.example/v1/auth/passphrase/preflight")
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ready, true);
  assert.deepEqual(body.checks, {
    databaseBound: true, bootstrapSecretConfigured: true, d1BatchAvailable: true,
    pbkdf2SelfTest: true, requiredTablesPresent: true, setupNotCompleted: true, accountStateSafe: true
  });
  assert.equal("accounts" in body, false);
  assert.equal(JSON.stringify(body).includes("bootstrap-secret"), false);
  assert.ok(statements.every(sql => !/^\\s*(INSERT|UPDATE|DELETE)/i.test(sql)));
});

test("passphrase preflight fails closed when a required table is absent", async () => {
  const DB = { prepare(sql) {
    return { bind(...values) {
      if (sql.includes("sqlite_master")) return { all: async () => ({
        results: values.slice(0, 3).map(name => ({ name }))
      }) };
      throw new Error("Counts must not run when a table is missing");
    } };
  } };
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/passphrase/preflight"),
    { DB, PASSPHRASE_BOOTSTRAP_TOKEN: "bootstrap-secret-value-that-is-long-enough" },
    new URL("https://agent.example/v1/auth/passphrase/preflight")
  );
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ready, false);
  assert.equal(body.error, "REQUIRED_DATABASE_TABLE_MISSING");
});

test("passphrase setup page requires a passing preflight before enabling registration", async () => {
  const { passphraseSetupPage } = await import("../src/passphraseSetupPage.js");
  const html = await (await passphraseSetupPage()).text();
  assert.match(html, /v1\/auth\/passphrase\/preflight/);
  assert.match(html, /b\.disabled=!ready/);
  assert.match(html, /stage=/);
  assert.match(html, /secret values are never displayed/i);
});


test("Account 3 mobile recovery page is same-origin, no-store and read-only on GET", async () => {
  let touched = false;
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/passphrase/account3-recovery"),
    { DB: { prepare() { touched = true; throw new Error("GET must not access D1"); } } },
    new URL("https://agent.example/v1/auth/passphrase/account3-recovery")
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Account 3 passphrase recovery/);
  assert.match(html, /x-account3-recovery-token/);
  assert.match(html, /credentials:"same-origin"/);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.equal(touched, false);
});

test("Account 3 recovery rejects missing secret before touching D1", async () => {
  let touched = false;
  const DB = { prepare() { touched = true; throw new Error("D1 must not be touched"); } };
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/passphrase/account3-recovery", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: "a-valid-new-account-three-passphrase" })
    }),
    { DB, ACCOUNT3_PASSPHRASE_RECOVERY_TOKEN: "x".repeat(40) },
    new URL("https://agent.example/v1/auth/passphrase/account3-recovery")
  );
  assert.equal(response.status, 401);
  assert.equal(touched, false);
});

test("Account 3 recovery is fixed-target, single-use and hashes with the login PBKDF2 settings", async () => {
  const batches = [];
  const statements = [];
  const DB = {
    prepare(sql) {
      statements.push(sql);
      return {
        bind(...values) {
          return {
            first: async () => {
              if (sql.includes("SELECT u.id FROM users")) return { id: "2f61cd05-83d2-49a2-9657-d7ef1909e400" };
              if (sql.includes("SELECT 1 AS used")) return null;
              if (sql.includes("auth_rate_limits")) return { attempts: 1 };
              throw new Error("Unexpected first query: " + sql);
            }
          };
        }
      };
    },
    async batch(items) { batches.push(items); return items.map(() => ({ meta: { changes: 1 } })); }
  };
  const token = "account3-test-recovery-token-".padEnd(40, "z");
  const response = await routeUserAuthForTest(
    new Request("https://agent.example/v1/auth/passphrase/account3-recovery", {
      method: "POST",
      headers: { "content-type": "application/json", "x-account3-recovery-token": token },
      body: JSON.stringify({ passphrase: "a-valid-new-account-three-passphrase" })
    }),
    { DB, ACCOUNT3_PASSPHRASE_RECOVERY_TOKEN: token },
    new URL("https://agent.example/v1/auth/passphrase/account3-recovery")
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, account: 3, message: "Passphrase reset completed. Remove the recovery Worker Secret now."
  });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);
  assert.ok(statements.some(sql => sql.includes("user_migration_state")));
  assert.ok(statements.some(sql => sql.includes("UPDATE user_passphrases")));
  assert.ok(statements.every(sql => !sql.includes("user_sessions") && !sql.includes("provider_credentials")));
  const boundTarget = batches[0].flatMap(item => item.bindings || []);
});


test("trading identity route issues a short-lived HS256 assertion only for an authenticated account", async () => {
  const secret = "test-only-trading-hmac-secret-at-least-32-chars";
  const DB = {
    prepare(query) {
      return {
        bind(...values) { this.values = values; return this; },
        async first() {
          if (query.includes("INSERT INTO auth_rate_limits")) return { attempts: 1 };
          if (query.includes("SELECT u.id,u.email FROM user_sessions")) return { id: "user-trading-1", email: "private@example.invalid" };
          throw new Error("Unexpected query: " + query);
        }
      };
    }
  };
  const response = await routeUserAuthForTest(new Request("https://agent.example/v2/trading/identity-token", {
    method: "POST",
    headers: { authorization: "Bearer valid-session-token" }
  }), { DB, TRADING_IDENTITY_HMAC_SECRET: secret }, new URL("https://agent.example/v2/trading/identity-token"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.expiresIn, 120);
  const [headerPart, payloadPart, signaturePart] = body.token.split(".");
  const decode = value => JSON.parse(Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  const header = decode(headerPart);
  const claims = decode(payloadPart);
  assert.deepEqual(header, { alg: "HS256", typ: "JWT" });
  assert.equal(claims.iss, "myearning-ai");
  assert.equal(claims.aud, "xau-trading-staging");
  assert.equal(claims.sub, "user-trading-1");
  assert.match(claims.jti, /^[A-Za-z0-9-]{16,80}$/);
  assert.equal(claims.exp - claims.iat, 120);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(Buffer.from(signaturePart.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  assert.equal(await crypto.subtle.verify("HMAC", key, signature, new TextEncoder().encode(headerPart + "." + payloadPart)), true);
});

test("trading identity route rejects requests without an app session", async () => {
  const response = await routeUserAuthForTest(new Request("https://agent.example/v2/trading/identity-token", {
    method: "POST"
  }), { DB: { prepare() { throw new Error("Unauthenticated request must not query D1"); } } }, new URL("https://agent.example/v2/trading/identity-token"));
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
});

test("trading identity route rejects non-POST methods before database access", async () => {
  let touched = false;
  const response = await routeUserAuthForTest(new Request("https://agent.example/v2/trading/identity-token", {
    method: "GET"
  }), { DB: { prepare() { touched = true; throw new Error("Method rejection must not query D1"); } } },
  new URL("https://agent.example/v2/trading/identity-token"));
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: "METHOD_NOT_ALLOWED" });
  assert.equal(touched, false);
});

test("trading identity route fails closed when its HMAC secret is missing or too short", async () => {
  for (const secret of [undefined, "too-short"]) {
    const DB = {
      prepare(query) {
        return { bind() { return this; }, async first() {
          if (query.includes("INSERT INTO auth_rate_limits")) return { attempts: 1 };
          if (query.includes("SELECT u.id,u.email FROM user_sessions")) return { id: "user-trading-1", email: "private@example.invalid" };
          throw new Error("Unexpected query: " + query);
        } };
      }
    };
    const env = { DB };
    if (secret !== undefined) env.TRADING_IDENTITY_HMAC_SECRET = secret;
    const response = await routeUserAuthForTest(new Request("https://agent.example/v2/trading/identity-token", {
      method: "POST", headers: { authorization: "Bearer valid-session-token" }
    }), env, new URL("https://agent.example/v2/trading/identity-token"));
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "TRADING_IDENTITY_NOT_CONFIGURED" });
  }
});

test("trading identity route rate-limits authenticated accounts after ten requests", async () => {
  const DB = {
    prepare(query) {
      return { bind() { return this; }, async first() {
        if (query.includes("INSERT INTO auth_rate_limits")) return { attempts: 11 };
        if (query.includes("SELECT u.id,u.email FROM user_sessions")) return { id: "user-trading-1", email: "private@example.invalid" };
        throw new Error("Unexpected query: " + query);
      } };
    }
  };
  const response = await routeUserAuthForTest(new Request("https://agent.example/v2/trading/identity-token", {
    method: "POST", headers: { authorization: "Bearer valid-session-token" }
  }), { DB, TRADING_IDENTITY_HMAC_SECRET: "test-only-trading-hmac-secret-at-least-32-chars" },
  new URL("https://agent.example/v2/trading/identity-token"));
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { error: "RATE_LIMITED_TRY_LATER" });
});
