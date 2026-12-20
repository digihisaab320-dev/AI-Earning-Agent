import test from "node:test";
import assert from "node:assert/strict";
import { estimateFluxNeurons, fluxImageEngineLimits } from "../src/fluxImageEngine.js";

test("FLUX output estimate uses Cloudflare's 512px tile pricing", () => {
  assert.equal(estimateFluxNeurons(512,512,0),26.05);
  assert.equal(estimateFluxNeurons(1024,768,0),104.2);
  assert.equal(estimateFluxNeurons(1024,768,1),109.57);
  assert.equal(estimateFluxNeurons(1024,768,4),125.68);
});

test("FLUX daily caps reserve headroom and isolate account budgets", () => {
  assert.equal(fluxImageEngineLimits.globalDailyNeurons,9000);
  assert.equal(fluxImageEngineLimits.accountSoftDailyNeurons,3000);
  assert.ok(fluxImageEngineLimits.globalDailyNeurons < 10000);
});

test("FLUX compact character reference image stays below 512px and is quota-accounted", () => {
  assert.equal(estimateFluxNeurons(384,384,0),26.05);
  assert.equal(estimateFluxNeurons(384,384,1),31.42);
});

test("FLUX estimate rejects invalid sizes and reference counts", () => {
  assert.throws(() => estimateFluxNeurons(128,768,0), /FLUX_ESTIMATE_INPUT_INVALID/);
  assert.throws(() => estimateFluxNeurons(1024,768,5), /FLUX_ESTIMATE_INPUT_INVALID/);
});


function fluxTestEnv({ referenceOwner = "account-1", referenceWidth = 384, referenceHeight = 384 } = {}) {
  const stored = new Map();
  const statements = [];
  const db = {
    prepare(sql) {
      statements.push(sql);
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        async run() { return { success: true, meta: { changes: 1 } }; },
        async first() {
          if (sql.includes("RETURNING neurons_reserved")) return { neurons_reserved: values[2] };
          return null;
        }
      };
      return statement;
    }
  };
  const bucket = {
    async get(key) {
      const item = stored.get(key);
      if (item) return item;
      if (key === "account-1/character/master.png") return {
        customMetadata: { ownerUserId: referenceOwner, width: String(referenceWidth), height: String(referenceHeight) },
        httpMetadata: { contentType: "image/png" },
        async arrayBuffer() { return new Uint8Array(1200).buffer; }
      };
      return null;
    },
    async put(key, bytes, options) { stored.set(key, { bytes, options }); }
  };
  let aiCalls = 0;
  const ai = {
    async run(model, input) {
      aiCalls++;
      assert.equal(model, "@cf/black-forest-labs/flux-2-klein-4b");
      assert.ok(input.multipart.body);
      return { image: Buffer.alloc(1200, 7).toString("base64"), mime_type: "image/png" };
    }
  };
  return { env: { DB: db, SCENE_VISUALS_BUCKET: bucket, AI: ai }, stored, statements, get aiCalls() { return aiCalls; } };
}

test("FLUX generates and privately stores a scene using the same account's compact identity reference", async () => {
  const { generateFluxSceneImage } = await import("../src/fluxImageEngine.js");
  const mock = fluxTestEnv();
  const result = await generateFluxSceneImage({
    prompt: "A cinematic documentary portrait of the same protagonist walking through a quiet old city street at dawn",
    sceneIndex: 17, userId: "account-1", env: mock.env,
    width: 1024, height: 768, referenceAssetKeys: ["account-1/character/master.png"]
  });
  assert.equal(mock.aiCalls, 1);
  assert.equal(result.width, 1024);
  assert.equal(result.height, 768);
  assert.equal(result.estimatedNeurons, 109.57);
  assert.equal(result.licenseName, "Apache-2.0");
  assert.equal(result.commercialUse, true);
  assert.ok(result.assetKey.startsWith("account-1/flux/"));
  assert.equal(mock.stored.size, 1);
  assert.ok(mock.statements.some(sql => sql.includes("INSERT INTO image_generation_daily_usage")));
  const reservationSql = mock.statements.find(sql => sql.includes("INSERT INTO image_generation_daily_usage"));
  assert.match(reservationSql, /FROM users other/);
  assert.match(reservationSql, /MAX\(0/);
  assert.match(reservationSql, /disabled_at IS NULL/);
});

test("FLUX rejects another account's identity reference before spending quota or calling inference", async () => {
  const { generateFluxSceneImage } = await import("../src/fluxImageEngine.js");
  const mock = fluxTestEnv({ referenceOwner: "account-2" });
  await assert.rejects(() => generateFluxSceneImage({
    prompt: "A cinematic documentary portrait of a protagonist standing beside a train station at sunrise",
    sceneIndex: 0, userId: "account-1", env: mock.env,
    width: 1024, height: 768, referenceAssetKeys: ["account-1/character/master.png"]
  }), /FLUX_REFERENCE_NOT_FOUND/);
  assert.equal(mock.aiCalls, 0);
  assert.equal(mock.statements.some(sql => sql.includes("INSERT INTO image_generation_daily_usage")), false);
});

test("FLUX rejects identity references at or above 512px before inference", async () => {
  const { generateFluxSceneImage } = await import("../src/fluxImageEngine.js");
  const mock = fluxTestEnv({ referenceWidth: 512 });
  await assert.rejects(() => generateFluxSceneImage({
    prompt: "A cinematic documentary portrait of a protagonist standing beside a train station at sunrise",
    sceneIndex: 0, userId: "account-1", env: mock.env,
    width: 1024, height: 768, referenceAssetKeys: ["account-1/character/master.png"]
  }), /FLUX_REFERENCE_DIMENSIONS_INVALID/);
  assert.equal(mock.aiCalls, 0);
});
