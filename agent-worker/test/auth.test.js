import test from "node:test";
import assert from "node:assert/strict";
import { authenticateUser } from "../src/auth.js";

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
    provider: "gemini", fallbackProvider: "openai", configured: true,
    availableProviders: ["gemini", "openai"], updatedAt: "2026-12-07T00:00:00.000Z"
  });
  assert.equal(JSON.stringify(body).includes("ciphertext-secret"), false);
});
