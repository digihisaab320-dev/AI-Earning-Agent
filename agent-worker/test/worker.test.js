import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health endpoint exposes status but no secret material", async () => {
  const response = await worker.fetch(new Request("https://agent.example/health"), {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
  assert.equal("apiKey" in body, false);
  assert.equal("token" in body, false);
});

test("private jobs endpoint rejects requests without bearer token", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v1/jobs"), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
});

test("job creation endpoint rejects unauthenticated writes", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v1/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ studio: "shorts" })
  }), {});
  assert.equal(response.status, 401);
});

test("unknown routes fail closed", async () => {
  const response = await worker.fetch(new Request("https://agent.example/private"), {});
  assert.equal(response.status, 401);
});
