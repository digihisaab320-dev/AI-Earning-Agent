import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import worker from "../src/index.js";

const sessionToken = "staging-route-regression-token";
const tokenHash = createHash("sha256").update(sessionToken).digest("base64");

function makeEnv(appEnv) {
  return {
    APP_ENV: appEnv,
    TRADING_IDENTITY_HMAC_SECRET: "staging-route-test-secret-at-least-32-bytes",
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: appEnv === "staging" ? "xau-trading-staging" : "xau-trading",
    DB: {
      prepare(sql) {
        return {
          bind(value) {
            if (sql.includes("FROM user_sessions")) assert.equal(value, tokenHash);
            return this;
          },
          async first() {
            if (sql.includes("FROM user_sessions")) {
              return { id: "synthetic-staging-user", email: "synthetic@example.test" };
            }
            return null;
          }
        };
      }
    }
  };
}

async function requestIdentity(env, path) {
  return worker.fetch(new Request("https://agent.example" + path, {
    method: "POST",
    headers: { authorization: "Bearer " + sessionToken }
  }), env);
}

test("production Agent Worker cannot mint a staging-audience identity token", async () => {
  const response = await requestIdentity(makeEnv("production"), "/v2/trading/staging/identity-token");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
});

test("staging Agent Worker cannot mint through the production identity route", async () => {
  const response = await requestIdentity(makeEnv("staging"), "/v2/trading/identity-token");
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
});

test("staging Agent Worker mints only the staging audience on its staging route", async () => {
  const response = await requestIdentity(makeEnv("staging"), "/v2/trading/staging/identity-token");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.audience, "xau-trading-staging");
  const payload = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(payload.aud, "xau-trading-staging");
  assert.equal(payload.sub, "synthetic-staging-user");
});
