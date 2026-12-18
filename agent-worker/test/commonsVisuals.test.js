import test from "node:test";
import assert from "node:assert/strict";
import { searchCommonsSceneVisuals } from "../src/commonsVisuals.js";

function page(title, license = "CC BY 4.0", width = 2400, height = 1600) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return {
    title: "File:" + title + ".jpg",
    imageinfo: [{
      mime: "image/jpeg",
      width,
      height,
      thumburl: "https://upload.wikimedia.org/thumb/" + slug + ".jpg",
      url: "https://upload.wikimedia.org/full/" + slug + ".jpg",
      descriptionurl: "https://commons.wikimedia.org/wiki/File:" + slug,
      extmetadata: {
        Artist: { value: "<a href=\"https://commons.wikimedia.org/wiki/User:Creator\">Creator One</a>" },
        ImageDescription: { value: "A real documentary photograph of " + title },
        LicenseShortName: { value: license },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" }
      }
    }]
  };
}

test("finds distinct high-resolution commercial-use Commons images and records attribution", async () => {
  let calls = 0;
  const result = await searchCommonsSceneVisuals(
    ["solar panels in a desert", "engineers inspecting a solar farm", "power lines at sunset", "battery storage facility", "city powered by renewable energy"],
    async (url, options) => {
      calls++;
      assert.match(url, /commons\.wikimedia\.org\/w\/api\.php/);
      const searchTerms = new URL(url).searchParams.get("gsrsearch");
      if (calls === 1) assert.match(searchTerms, /solar panels desert/);
      assert.ok(options.headers["Api-User-Agent"].includes("MyEarningAI"));
      const duplicate = page("Shared solar scene");
      const distinct = page(searchTerms.replace(/^filetype:bitmap\s*/i, "") + " scene " + calls);
      return new Response(JSON.stringify({
        query: { pages: { 1: duplicate, 2: distinct } }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
  );
  assert.equal(calls, 5);
  assert.equal(result.ready, true);
  assert.equal(result.assets.length, 5);
  assert.equal(new Set(result.assets.map(asset => asset.assetId)).size, 5);
  assert.ok(result.assets.every(asset => asset.commercialUse && asset.modificationsAllowed && asset.licenseVerified));
  assert.ok(result.assets.every(asset => asset.attributionRequired && asset.attributionText.includes("Creator One")));
  assert.equal(result.assets[0].provider, "Wikimedia Commons");
});

test("rejects non-commercial, no-derivatives, low-resolution and uncredited files", async () => {
  const cases = [
    page("NC image", "CC BY-NC 4.0"),
    page("ND image", "CC BY-ND 4.0"),
    page("ShareAlike image", "CC BY-SA 4.0"),
    page("Tiny image", "CC BY 4.0", 640, 480),
    { ...page("Unknown creator"), imageinfo: [{ ...page("Unknown creator").imageinfo[0], extmetadata: {
      Artist: { value: "Unknown" }, LicenseShortName: { value: "CC BY 4.0" },
      LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" }
    }}] },
    { ...page("No artist"), imageinfo: [{ ...page("No artist").imageinfo[0], extmetadata: {
      LicenseShortName: { value: "CC BY 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" }
    }}] }
  ];
  const result = await searchCommonsSceneVisuals(
    ["scene one with specific visual details", "scene two with specific visual details", "scene three with specific visual details", "scene four with specific visual details", "scene five with specific visual details"],
    async (_url, _options) => new Response(JSON.stringify({ query: { pages: Object.fromEntries(cases.map((item, index) => [index, item])) } }), { status: 200 })
  );
  assert.equal(result.ready, false);
  assert.equal(result.assets.length, 0);
  assert.deepEqual(result.missingSceneIndexes, [0, 1, 2, 3, 4]);
});

test("rejects visually unrelated licensed images instead of filling a scene with a mismatch", async () => {
  const result = await searchCommonsSceneVisuals(
    ["ancient stone bridge crossing a deep mountain river at dawn", "astronaut repairing a satellite above Earth", "red fox walking through snowy pine forest", "steam locomotive passing a rural station", "coral reef with tropical fish underwater"],
    async () => new Response(JSON.stringify({ query: { pages: {
      1: page("Golden sunset over empty beach"),
      2: page("Abstract colorful geometric pattern")
    } } }), { status: 200 })
  );
  assert.equal(result.ready, false);
  assert.equal(result.assets.length, 0);
  assert.deepEqual(result.missingSceneIndexes, [0, 1, 2, 3, 4]);
});

test("rejects invalid scene manifests and provider failures", async () => {
  await assert.rejects(() => searchCommonsSceneVisuals(["too short"]), /SCENE_VISUAL_BRIEFS_INVALID/);
  await assert.rejects(() => searchCommonsSceneVisuals(
    Array(5).fill("a detailed visual brief for a documentary scene"),
    async () => new Response("{}", { status: 503 })
  ), /OPENVERSE_SEARCH_FAILED_503/);
});
test("falls back to Openverse commercial-use images when Wikimedia Commons returns 403", async () => {
  let commonsCalls = 0;
  let openverseCalls = 0;
  const briefs = [
    "solar panels in a desert landscape at sunrise",
    "engineers inspecting a solar farm in bright daylight",
    "power lines crossing a mountain valley at sunset",
    "battery storage facility with industrial equipment",
    "modern city skyline powered by renewable energy"
  ];
  const result = await searchCommonsSceneVisuals(briefs, async (url, options) => {
    assert.deepEqual(options.cf, {
      cacheEverything: true,
      cacheTtl: 600,
      cacheTtlByStatus: { "200-299": 600, "400-599": 0 }
    }, "successful provider GETs should be cached at the Cloudflare edge without caching errors");
    if (url.includes("commons.wikimedia.org")) {
      commonsCalls++;
      return new Response("Forbidden", { status: 403 });
    }
    assert.match(url, /^https:\/\/api\.openverse\.org\/v1\/images\//);
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get("license"), "cc0,by,pdm");
    assert.equal(parsed.searchParams.get("license_type"), "commercial,modification");
    openverseCalls++;
    const q = parsed.searchParams.get("q");
    return new Response(JSON.stringify({
      results: [{
        id: "openverse-image-" + openverseCalls,
        title: q + " documentary photograph",
        creator: "Photographer " + openverseCalls,
        url: "https://images.example.org/full-" + openverseCalls + ".jpg",
        thumbnail: "https://images.example.org/thumb-" + openverseCalls + ".jpg",
        foreign_landing_url: "https://source.example.org/image/" + openverseCalls,
        license: "by",
        license_version: "4.0",
        license_url: "https://creativecommons.org/licenses/by/4.0/",
        width: 2400,
        height: 1600,
        filetype: "image/jpeg",
        tags: []
      }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.equal(commonsCalls, 1);
  assert.equal(openverseCalls, 5);
  assert.equal(result.ready, true);
  assert.equal(result.assets.length, 5);
  assert.ok(result.assets.every(asset => asset.provider === "Openverse" && asset.licenseVerified &&
    asset.commercialUse && asset.modificationsAllowed && asset.attributionRequired));
  assert.equal(new Set(result.assets.map(asset => asset.assetId)).size, 5);
});

test("turns Openverse 429 into a retryable cooldown and avoids repeated provider calls", async () => {
  let openverseCalls = 0;
  const briefs = [
    "rare subject alpha detailed documentary scene", "rare subject beta detailed documentary scene",
    "rare subject gamma detailed documentary scene", "rare subject delta detailed documentary scene",
    "rare subject epsilon detailed documentary scene"
  ];
  const fetchImpl = async url => {
    if (url.includes("commons.wikimedia.org")) return new Response("Forbidden", { status: 403 });
    openverseCalls++;
    return new Response("Too many requests", {
      status: 429,
      headers: { "retry-after": "45" }
    });
  };
  await assert.rejects(
    () => searchCommonsSceneVisuals(briefs, fetchImpl),
    error => error.message === "OPENVERSE_RATE_LIMITED" && error.retryAfterSeconds === 45
  );
  assert.equal(openverseCalls, 1, "one 429 should stop further Openverse requests for this preview");
  await assert.rejects(
    () => searchCommonsSceneVisuals(briefs, fetchImpl),
    error => error.message === "OPENVERSE_RATE_LIMITED" && error.retryAfterSeconds > 0
  );
  assert.equal(openverseCalls, 1, "cooldown should prevent immediate repeated requests");
});


test("uses Pixabay after Commons misses, stores selected images in account R2 and avoids Openverse when complete", async () => {
  const bucket = {
    values: new Map(),
    async get(key) { return this.values.has(key) ? null : null; },
    async put(key, value, options) { this.values.set(key, { value, options }); }
  };
  const env = { PIXABAY_API_KEY: "unit-test-secret", SCENE_VISUALS_BUCKET: bucket };
  const briefs = [
    "solar panels across a dry desert plain at sunrise",
    "engineers inspecting a solar farm in bright daylight",
    "power lines crossing a mountain valley at sunset",
    "battery storage facility with industrial equipment",
    "modern city skyline powered by renewable energy"
  ];
  let apiCalls = 0, imageCalls = 0, openverseCalls = 0;
  const fetchImpl = async (url) => {
    if (url.includes("commons.wikimedia.org")) return new Response("Forbidden", { status: 403 });
    if (url.startsWith("https://pixabay.com/api/")) {
      apiCalls++;
      const q = new URL(url).searchParams.get("q");
      return new Response(JSON.stringify({ hits: [{
        id: 7000 + apiCalls, user: "Creator " + apiCalls,
        tags: q, pageURL: "https://pixabay.com/photos/scene-" + apiCalls + "/",
        largeImageURL: "https://cdn.pixabay.com/photo/2026/01/01/scene-" + apiCalls + ".jpg",
        imageWidth: 2400, imageHeight: 1600
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://cdn.pixabay.com/")) {
      imageCalls++;
      return new Response(new Uint8Array(40_000), { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    openverseCalls++;
    throw new Error("Openverse should not be queried when Pixabay has a valid matching asset");
  };
  const result = await searchCommonsSceneVisuals(briefs, fetchImpl, env, "private-account");
  assert.equal(result.ready, true);
  assert.equal(result.assets.length, 5);
  assert.ok(result.assets.every(asset => asset.provider === "Pixabay"));
  assert.ok(result.assets.every(asset => asset.imageUrl.startsWith("/v2/scene-visuals/assets/")));
  assert.ok(result.assets.every(asset => asset.licenseName === "Pixabay Content License" && asset.rightsReviewRequired));
  assert.equal(apiCalls, 5);
  assert.equal(imageCalls, 5);
  assert.equal(openverseCalls, 0);
  assert.equal([...bucket.values.keys()].filter(key => key.startsWith("private-account/")).length, 5);
});


test("retries Pixabay with broader scene keywords when the precise search has no relevant image", async () => {
  const bucket = {
    values: new Map(),
    async get(key) { return this.values.get(key) || null; },
    async put(key, value, options) {
      this.values.set(key, {
        json: async () => JSON.parse(value),
        value,
        options
      });
    }
  };
  const env = { PIXABAY_API_KEY: "unit-test-secret", SCENE_VISUALS_BUCKET: bucket };
  const briefs = [
    "elderly man walking alone through a quiet village street at sunrise",
    "mother and child sharing a warm embrace beside a window",
    "young woman sitting beside a hospital bed holding her father's hand",
    "old friends meeting again on a railway station platform",
    "peaceful family gathered around a dinner table at home"
  ];
  let apiCalls = 0, imageCalls = 0, openverseCalls = 0;
  const fetchImpl = async url => {
    if (url.includes("commons.wikimedia.org")) return new Response("Forbidden", { status: 403 });
    if (url.startsWith("https://pixabay.com/api/")) {
      apiCalls++;
      const parsed = new URL(url);
      assert.notEqual(parsed.searchParams.get("editors_choice"), "true");
      const q = parsed.searchParams.get("q");
      const words = q.split(/\s+/);
      if (words.length > 3) {
        return new Response(JSON.stringify({ hits: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ hits: [{
        id: 9000 + apiCalls, user: "Creator " + apiCalls,
        tags: q, pageURL: "https://pixabay.com/photos/story-scene-" + apiCalls + "/",
        largeImageURL: "https://cdn.pixabay.com/photo/2026/01/01/story-" + apiCalls + ".jpg",
        imageWidth: 2400, imageHeight: 1600
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://cdn.pixabay.com/")) {
      imageCalls++;
      return new Response(new Uint8Array(40_000), { status: 200, headers: { "content-type": "image/jpeg" } });
    }
    openverseCalls++;
    throw new Error("Openverse should not be queried when broad Pixabay fallback succeeds");
  };
  const result = await searchCommonsSceneVisuals(briefs, fetchImpl, env, "private-account");
  assert.equal(result.ready, true);
  assert.equal(result.assets.length, 5);
  assert.ok(result.assets.every(asset => asset.provider === "Pixabay"));
  assert.equal(apiCalls, 10);
  assert.equal(imageCalls, 5);
  assert.equal(openverseCalls, 0);
});


test("removes cinematic mood and camera filler from narrative image search keywords", async () => {
  const bucket = {
    values: new Map(),
    async get(key) { return this.values.get(key) || null; },
    async put(key, value, options) { this.values.set(key, { json: async () => JSON.parse(value), value, options }); }
  };
  const env = { PIXABAY_API_KEY: "unit-test-secret", SCENE_VISUALS_BUCKET: bucket };
  const briefs = [
    "A beautiful cinematic close-up of an elderly man walking through a quiet village street at sunrise, warm natural light and distant houses in the background",
    "A mother embracing her child beside a window in a family home during daylight",
    "A woman sitting beside a hospital bed holding her father's hand in a quiet room",
    "Old friends meeting again on a railway station platform in the evening",
    "A family gathered around a dinner table sharing a meal at home"
  ];
  let firstQuery = "";
  let requestCount = 0;
  const fetchImpl = async url => {
    if (url.includes("commons.wikimedia.org")) return new Response("Forbidden", { status: 403 });
    if (url.startsWith("https://pixabay.com/api/")) {
      const parsed = new URL(url);
      requestCount++;
      if (!firstQuery) firstQuery = parsed.searchParams.get("q");
      const q = parsed.searchParams.get("q");
      return new Response(JSON.stringify({ hits: [{
        id: 9900 + requestCount, user: "Creator", tags: q,
        pageURL: "https://pixabay.com/photos/narrative-scene-" + requestCount + "/", largeImageURL: "https://cdn.pixabay.com/photo/2026/01/01/narrative-" + requestCount + ".jpg",
        imageWidth: 2400, imageHeight: 1600
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://cdn.pixabay.com/")) return new Response(new Uint8Array(40000), { status: 200, headers: { "content-type": "image/jpeg" } });
    return new Response("{}", { status: 200 });
  };
  await searchCommonsSceneVisuals(briefs, fetchImpl, env, "private-account");
  assert.match(firstQuery, /man|walking|village|street/);
  assert.doesNotMatch(firstQuery, /cinematic|beautiful|close|elderly|quiet|sunrise/);
});


test("preserves stored Pixabay scenes and stops querying Pixabay after a scene-level 429", async () => {
  const bucket = { values: new Map(), async get(key) { return this.values.get(key) || null; }, async put(key, value, options) { this.values.set(key, { json: async () => JSON.parse(value), value, options }); } };
  const env = { PIXABAY_API_KEY: "unit-test-secret", SCENE_VISUALS_BUCKET: bucket };
  const briefs = ["orbital greenhouse station above a blue ocean horizon", "deep sea research submarine beside a coral canyon", "arctic research aircraft landing on frozen tundra", "volcanic observatory monitoring a glowing lava field", "underground geothermal turbine hall with copper pipes"];
  let pixabayCalls = 0;
  const fetchImpl = async url => {
    if (url.includes("commons.wikimedia.org")) return new Response("Forbidden", { status: 403 });
    if (url.startsWith("https://pixabay.com/api/")) {
      pixabayCalls++;
      if (pixabayCalls === 3) return new Response("Too many requests", { status: 429, headers: { "retry-after": "60" } });
      const query = new URL(url).searchParams.get("q");
      return new Response(JSON.stringify({ hits: [{ id: 8100 + pixabayCalls, user: "Creator " + pixabayCalls, tags: query, pageURL: "https://pixabay.com/photos/partial-scene-" + pixabayCalls + "/", largeImageURL: "https://cdn.pixabay.com/photo/2026/01/01/partial-" + pixabayCalls + ".jpg", imageWidth: 2400, imageHeight: 1600 }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.startsWith("https://cdn.pixabay.com/")) return new Response(new Uint8Array(40000), { status: 200, headers: { "content-type": "image/jpeg" } });
    return new Response("Too many requests", { status: 429, headers: { "retry-after": "60" } });
  };
  const result = await searchCommonsSceneVisuals(briefs, fetchImpl, env, "private-account");
  assert.equal(pixabayCalls, 3);
  assert.equal(result.ready, false);
  assert.equal(result.assets.length, 2);
  assert.deepEqual(result.missingSceneIndexes, [2, 3, 4]);
  assert.equal(result.providerDiagnostics[2].pixabay, "PIXABAY_RATE_LIMITED");
  assert.equal(result.providerDiagnostics[3].pixabay, "rate_limited_cooldown");
  assert.ok(bucket.values.has("provider-cooldowns/pixabay.json"), "Pixabay cooldown must be shared across Worker isolates through R2");
});
