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
