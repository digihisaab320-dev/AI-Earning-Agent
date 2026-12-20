import test from "node:test";
import assert from "node:assert/strict";
import { chooseLicensedOnlineModel, submitHordeSceneImage, hordeImageEngineLimits } from "../src/hordeImageEngine.js";

test("AI Horde selects only online models whose reviewed metadata allows commercial use", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("model_references")) return new Response(JSON.stringify({
      "unknown-license-model": { name: "unknown-license-model", nsfw: false, licensing: { commercial_use: "unknown", license_expression: "NOASSERTION" } },
      "conditional-license-model": { name: "conditional-license-model", nsfw: false, licensing: { commercial_use: "allowed_with_conditions", license_expression: "OpenRAIL-M" } },
      "safe-commercial-model": { name: "safe-commercial-model", nsfw: false, licensing: { commercial_use: "allowed", license_expression: "Apache-2.0", evidence: [{ source: "https://example.org/LICENSE" }] } }
    }), { status: 200 });
    return new Response(JSON.stringify([
      { name: "unknown-license-model", count: 3, eta: 2 },
      { name: "conditional-license-model", count: 5, eta: 1 },
      { name: "safe-commercial-model", count: 2, eta: 40 }
    ]), { status: 200 });
  };
  const selected = await chooseLicensedOnlineModel(fetchImpl);
  assert.equal(selected.name, "safe-commercial-model");
  assert.equal(selected.licenseExpression, "Apache-2.0");
  assert.equal(selected.licenseUrl, "https://models.aihorde.net/api/model_references/v2/licensing/models/image_generation/safe-commercial-model");
  assert.equal(calls.length, 2);
});

test("AI Horde refuses when no online commercial-use-approved model exists", async () => {
  const fetchImpl = async url => url.includes("model_references")
    ? new Response(JSON.stringify({ "unreviewed": { name: "unreviewed", licensing: { commercial_use: "unknown" } } }), { status: 200 })
    : new Response(JSON.stringify([{ name: "unreviewed", count: 2, eta: 1 }]), { status: 200 });
  await assert.rejects(() => chooseLicensedOnlineModel(fetchImpl), /HORDE_NO_LICENSED_MODEL_AVAILABLE/);
});

test("AI Horde submits a single low-resolution queued image and stores owner-scoped request metadata", async () => {
  const statements = [];
  const db = {
    prepare(sql) {
      statements.push(sql);
      const result = {
        async run() { return { success: true }; },
        async first() {
          if (sql.startsWith("INSERT INTO horde_image_daily_usage")) return { requests_reserved: 1 };
          if (sql.includes("SUM(requests_reserved)")) return { total: 1 };
          if (sql.includes("SELECT requests_reserved FROM horde_image_daily_usage")) return { requests_reserved: 1 };
          return null;
        }
      };
      return { ...result, bind() { return result; } };
    }
  };
  let submitted = null;
  const fetchImpl = async (url, options = {}) => {
    if (url.includes("model_references")) return new Response(JSON.stringify({
      "safe-model": { name: "safe-model", nsfw: false, licensing: { commercial_use: "allowed", license_expression: "Apache-2.0", evidence: [{ source: "https://example.org/LICENSE" }] } }
    }), { status: 200 });
    if (url.endsWith("/v2/status/models")) return new Response(JSON.stringify([{ name: "safe-model", count: 2, eta: 35 }]), { status: 200 });
    if (url.endsWith("/v2/generate/async")) {
      submitted = { headers: options.headers, body: JSON.parse(options.body) };
      return new Response(JSON.stringify({ id: "12345678-1234-1234-1234-123456789012" }), { status: 202 });
    }
    throw new Error("Unexpected URL " + url);
  };
  const result = await submitHordeSceneImage({
    prompt: "A documentary photograph of a solar farm in a desert valley at sunrise",
    sceneIndex: 17,
    userId: "account-1",
    env: { DB: db, SCENE_VISUALS_BUCKET: {}, AI_HORDE_API_KEY: "test-key" },
    fetchImpl
  });
  assert.equal(result.status, "queued");
  assert.equal(result.provider, "AI Horde");
  assert.equal(result.model, "safe-model");
  assert.equal(result.paidFallback, false);
  assert.equal(submitted.headers.apikey, "test-key");
  assert.deepEqual(submitted.body.models, ["safe-model"]);
  assert.equal(submitted.body.params.n, 1);
  assert.equal(submitted.body.params.width, 768);
  assert.equal(submitted.body.params.height, 512);
  assert.equal(submitted.body.nsfw, false);
  assert.equal(submitted.body.censor_nsfw, true);
  assert.ok(statements.some(sql => sql.includes("INSERT INTO horde_image_jobs")));
  const reservationSql = statements.find(sql => sql.includes("INSERT INTO horde_image_daily_usage"));
  assert.match(reservationSql, /FROM users other/);
  assert.match(reservationSql, /MAX\(0/);
  assert.match(reservationSql, /disabled_at IS NULL/);
});

test("AI Horde request validation rejects short prompts before provider calls", async () => {
  let calls = 0;
  await assert.rejects(() => submitHordeSceneImage({
    prompt: "too short", sceneIndex: 0, userId: "account-1",
    env: { DB: {}, SCENE_VISUALS_BUCKET: {}, AI_HORDE_API_KEY: "test-key" },
    fetchImpl: async () => { calls++; throw new Error("must not be called"); }
  }), /HORDE_PROMPT_INVALID/);
  assert.equal(calls, 0);
});

test("AI Horde quota exposes a bounded shared cap and soft per-user allocation", () => {
  assert.equal(hordeImageEngineLimits.globalDailyRequestCap, 30);
  assert.equal(hordeImageEngineLimits.perUserSoftAllocation, 10);
  assert.equal(hordeImageEngineLimits.outputWidth, 768);
  assert.equal(hordeImageEngineLimits.outputHeight, 512);
});
