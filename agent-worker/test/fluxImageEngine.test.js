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
