import test from "node:test";
import assert from "node:assert/strict";
import { searchPixabayScene } from "../src/pixabayVisuals.js";

function fakeBucket() {
  const values = new Map();
  return {
    values,
    async get(key) {
      const entry = values.get(key);
      if (!entry) return null;
      return {
        customMetadata: entry.options?.customMetadata || {},
        httpMetadata: entry.options?.httpMetadata || {},
        async json() { return JSON.parse(String(entry.value)); }
      };
    },
    async put(key, value, options = {}) {
      values.set(key, { value, options });
    }
  };
}
function hit(id = 98765) {
  return {
    id, user: "Creator One", tags: "golden retriever dog green grass",
    pageURL: "https://pixabay.com/photos/golden-retriever-dog-98765/",
    largeImageURL: "https://cdn.pixabay.com/photo/2026/01/01/dog.jpg",
    imageWidth: 2400, imageHeight: 1600
  };
}
const brief = "A golden retriever dog running through green grass in a sunny park";

test("searches Pixabay, caches results for 24h and stores selected image privately in R2", async () => {
  const bucket = fakeBucket();
  const env = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: bucket };
  let apiCalls = 0, imageCalls = 0, apiUrl = "";
  const fetchImpl = async url => {
    if (String(url).startsWith("https://pixabay.com/api/")) {
      apiCalls++; apiUrl = String(url);
      return new Response(JSON.stringify({ hits: [hit()] }), { status: 200 });
    }
    imageCalls++;
    return new Response(new Uint8Array(40_000), { status: 200, headers: { "content-type": "image/jpeg" } });
  };
  const first = await searchPixabayScene(brief, 0, new Date().toISOString(), env, fetchImpl, "account-a");
  assert.equal(first.provider, "Pixabay");
  assert.equal(first.licenseName, "Pixabay Content License");
  assert.equal(first.attributionRequired, false);
  assert.equal(first.rightsReviewRequired, true);
  assert.match(first.imageUrl, /^\/v2\/scene-visuals\/assets\//);
  assert.equal(new URL(apiUrl).searchParams.get("key"), "test-secret");
  assert.equal(bucket.values.size, 2);
  const storedImage = [...bucket.values.entries()].find(([key]) => key.startsWith("account-a/"));
  assert.ok(storedImage);
  assert.equal(storedImage[1].options.customMetadata.ownerUserId, "account-a");

  const second = await searchPixabayScene(brief, 0, new Date().toISOString(), env, fetchImpl, "account-a");
  assert.equal(second.assetId, first.assetId);
  assert.equal(apiCalls, 1, "Pixabay search response should be served from the 24-hour R2 cache");
  assert.equal(imageCalls, 1, "existing R2 image should be reused without downloading again");
});

test("keeps stored images isolated by account", async () => {
  const bucket = fakeBucket();
  const env = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: bucket };
  const fetchImpl = async url => String(url).startsWith("https://pixabay.com/api/")
    ? new Response(JSON.stringify({ hits: [hit()] }), { status: 200 })
    : new Response(new Uint8Array(40_000), { status: 200, headers: { "content-type": "image/jpeg" } });
  await searchPixabayScene(brief, 0, new Date().toISOString(), env, fetchImpl, "account-a");
  await searchPixabayScene(brief, 0, new Date().toISOString(), env, fetchImpl, "account-b");
  assert.equal([...bucket.values.keys()].filter(key => key.startsWith("account-a/")).length, 1);
  assert.equal([...bucket.values.keys()].filter(key => key.startsWith("account-b/")).length, 1);
});

test("rejects untrusted image hosts, unsupported MIME and oversized downloads", async () => {
  const bucket = fakeBucket();
  const env = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: bucket };
  const badHost = async url => String(url).startsWith("https://pixabay.com/api/")
    ? new Response(JSON.stringify({ hits: [{ ...hit(), largeImageURL: "https://evil.example/image.jpg" }] }), { status: 200 })
    : new Response("bad", { status: 200 });
  assert.equal(await searchPixabayScene(brief, 0, new Date().toISOString(), env, badHost, "account-a"), null);
  const envBadMime = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: fakeBucket() };
  const badMime = async url => String(url).startsWith("https://pixabay.com/api/")
    ? new Response(JSON.stringify({ hits: [hit(111)] }), { status: 200 })
    : new Response("html", { status: 200, headers: { "content-type": "text/html" } });
  await assert.rejects(() => searchPixabayScene(brief, 0, new Date().toISOString(), envBadMime, badMime, "account-a"), /PIXABAY_IMAGE_MIME_NOT_ALLOWED/);
  const envTooLarge = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: fakeBucket() };
  const tooLarge = async url => String(url).startsWith("https://pixabay.com/api/")
    ? new Response(JSON.stringify({ hits: [hit(222)] }), { status: 200 })
    : new Response(new Uint8Array(15 * 1024 * 1024 + 1), { status: 200, headers: { "content-type": "image/jpeg" } });
  await assert.rejects(() => searchPixabayScene(brief, 0, new Date().toISOString(), envTooLarge, tooLarge, "account-a"), /PIXABAY_IMAGE_TOO_LARGE/);
});

test("maps Pixabay API rate limiting to a retryable error", async () => {
  const env = { PIXABAY_API_KEY: "test-secret", SCENE_VISUALS_BUCKET: fakeBucket() };
  await assert.rejects(
    () => searchPixabayScene(brief, 0, new Date().toISOString(), env,
      async () => new Response("Too many requests", { status: 429 }), "account-a"),
    error => error.message === "PIXABAY_RATE_LIMITED" && error.retryAfterSeconds === 60
  );
});
