const ALLOWED_LICENSES = new Map([
  ["cc0 1.0", { version: "1.0", attributionRequired: false }],
  ["cc by 4.0", { version: "4.0", attributionRequired: true }],
  ["public domain", { version: "Public Domain", attributionRequired: false }]
]);

function safeProviderError(error) {
  const code = String(error?.message || "provider_error");
  return /^[A-Z0-9_]{3,120}$/.test(code) ? code : "provider_error";
}

function plain(value, max = 500) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
function commonsSearchTerms(brief) {
  const stop = new Set([
    "a","an","the","of","in","on","with","and","or","at","by","from","to","across","beside","behind","through","near","during","while",
    "visible","showing","shot","close","up","medium","wide","angle","camera","framing","lighting","light",
    "natural","soft","warm","cool","detailed","background","foreground","documentary","photograph","photo",
    "real","world","scene","specific","setting","time","directional","view","focused","cinematic","elderly","young","old",
    "quiet","peaceful","lonely","modern","rural","urban","bright","dark","golden","gentle","happy","sad","hopeful",
    "meaningful","powerful","early","late","sunrise","sunset","dawn","dusk","daylight","evening","morning","afternoon"
  ]);
  const words = String(brief || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const terms = [];
  for (const word of words) {
    if (word.length < 3 || stop.has(word) || terms.includes(word)) continue;
    terms.push(word);
    if (terms.length === 7) break;
  }
  return terms.join(" ");
}
function commonsBriefMatchesAsset(brief, asset) {
  const subjectTerms = commonsSearchTerms(brief).split(/\s+/).filter(Boolean).slice(0, 5);
  if (!subjectTerms.length) return false;
  const haystack = (String(asset.assetId || "") + " " + String(asset.description || "")).toLowerCase();
  const metadataWords = new Set(haystack.match(/[\p{L}\p{N}]+/gu) || []);
  const matches = subjectTerms.filter(term =>
    [...metadataWords].some(word => word === term || (term.length >= 5 && word.startsWith(term)))
  ).length;
  // Search engines rank the candidate against the full query. One distinctive
  // subject match is sufficient here; the previous two-term threshold caused
  // otherwise relevant narrative photos to be discarded when metadata was sparse.
  return matches >= 1;
}
function metadataValue(metadata, key, max = 500) {
  return plain(metadata?.[key]?.value ?? "", max);
}
function parseCommonsAsset(page, sceneIndex, retrievedAt) {
  const info = page?.imageinfo?.[0];
  if (!info || !/^image\/(jpeg|png|webp)$/i.test(info.mime || "")) return null;
  const width = Number(info.width || 0), height = Number(info.height || 0);
  if (Math.max(width, height) < 1280 || Math.min(width, height) < 720) return null;
  const meta = info.extmetadata || {};
  const licenseName = metadataValue(meta, "LicenseShortName", 100);
  const license = ALLOWED_LICENSES.get(licenseName.toLowerCase());
  if (!license) return null;
  const creator = metadataValue(meta, "Artist", 80);
  if (license.attributionRequired && /\b(unknown|anonymous|unidentified)\b/i.test(creator)) return null;
  const imageDescription = metadataValue(meta, "ImageDescription", 500);
  const imageUrl = info.thumburl || info.url;
  const sourceUrl = String(info.descriptionurl || "").slice(0, 180);
  if (!creator || !imageUrl?.startsWith("https://") || !sourceUrl?.startsWith("https://")) return null;
  const licenseUrl = metadataValue(meta, "LicenseUrl", 100);
  if (license.attributionRequired && !licenseUrl.startsWith("https://creativecommons.org/licenses/by/4.0")) return null;
  const title = plain(page.title, 240);
  const attributionText = [creator, title, licenseName, licenseUrl, sourceUrl]
    .filter(Boolean).join(" | ").slice(0, 360);
  return {
    sceneIndex,
    provider: "Wikimedia Commons",
    assetId: title,
    sourceUrl,
    imageUrl,
    creator,
    description: imageDescription,
    retrievedAt,
    licenseName,
    licenseVersion: license.version,
    licenseUrl,
    commercialUse: true,
    modificationsAllowed: true,
    attributionRequired: license.attributionRequired,
    attributionText,
    licenseVerified: true,
    width,
    height,
    mime: info.mime
  };
}

function parseOpenverseAsset(item, sceneIndex, retrievedAt) {
  const width = Number(item?.width || 0), height = Number(item?.height || 0);
  if (Math.max(width, height) < 1280 || Math.min(width, height) < 720) return null;
  const licenseCode = String(item.license || "").toLowerCase();
  const licenseVersion = String(item.license_version || "");
  let licenseName, version, attributionRequired;
  if (licenseCode === "cc0" && licenseVersion === "1.0") {
    licenseName = "CC0 1.0"; version = "1.0"; attributionRequired = false;
  } else if (licenseCode === "by" && licenseVersion === "4.0") {
    licenseName = "CC BY 4.0"; version = "4.0"; attributionRequired = true;
  } else if (licenseCode === "pdm") {
    licenseName = "Public domain"; version = "Public Domain"; attributionRequired = false;
  } else return null;
  const creator = plain(item.creator || (attributionRequired ? "" : "Not supplied by Openverse"), 120);
  const imageUrl = String(item.url || item.thumbnail || "");
  const sourceUrl = String(item.foreign_landing_url || item.detail_url || "");
  const licenseUrl = String(item.license_url || "");
  if (!creator || !imageUrl.startsWith("https://") || !sourceUrl.startsWith("https://")) return null;
  if (licenseName === "CC BY 4.0" && !licenseUrl.startsWith("https://creativecommons.org/licenses/by/4.0")) return null;
  if (licenseName === "CC0 1.0" && !licenseUrl.startsWith("https://creativecommons.org/publicdomain/zero/1.0")) return null;
  if (licenseName === "Public domain" && !licenseUrl.startsWith("https://creativecommons.org/publicdomain/mark/1.0")) return null;
  const title = plain(item.title || item.id, 240);
  const attributionText = [creator, title, licenseName, licenseUrl, sourceUrl].filter(Boolean).join(" | ").slice(0, 360);
  const tags = Array.isArray(item.tags) ? item.tags.map(tag => plain(tag.name || tag, 100)).join(" ") : "";
  return {
    sceneIndex, provider: "Openverse", assetId: String(item.id || title),
    sourceUrl, imageUrl, creator, description: [title, tags].filter(Boolean).join(" "),
    retrievedAt, licenseName, licenseVersion: version, licenseUrl,
    commercialUse: true, modificationsAllowed: true, attributionRequired,
    attributionText, licenseVerified: true, width, height,
    mime: String(item.filetype || "image/jpeg")
  };
}
// Best-effort isolate cache: reduces repeated anonymous requests without storing
// user content or relying on a paid/shared cache service.
const OPENVERSE_CACHE = new Map();
const OPENVERSE_CACHE_TTL_MS = 10 * 60 * 1000;
const OPENVERSE_CACHE_MAX_ENTRIES = 64;
let openverseCooldownUntil = 0;
let pixabayCooldownUntil = 0;
let commonsCooldownUntil = 0;
const PROVIDER_COOLDOWN_PREFIX = "provider-cooldowns/";

async function readSharedProviderCooldown(bucket, provider) {
  if (!bucket?.get) return 0;
  try {
    const object = await bucket.get(PROVIDER_COOLDOWN_PREFIX + provider + ".json");
    const entry = object ? await object.json() : null;
    const until = Number(entry?.retryUntil || 0);
    return Number.isFinite(until) && until > Date.now() ? until : 0;
  } catch (_) { return 0; }
}

async function writeSharedProviderCooldown(bucket, provider, retrySeconds) {
  if (!bucket?.put) return;
  const retryUntil = Date.now() + Math.min(300, Math.max(1, Number(retrySeconds) || 60)) * 1000;
  try {
    await bucket.put(PROVIDER_COOLDOWN_PREFIX + provider + ".json", JSON.stringify({ provider, retryUntil, updatedAt: new Date().toISOString() }), {
      httpMetadata: { contentType: "application/json", cacheControl: "private, max-age=300" },
      customMetadata: { provider, type: "shared-rate-limit-cooldown" }
    });
  } catch (_) { /* isolate cooldown remains active if shared storage is temporarily unavailable */ }
  return retryUntil;
}

function retryDelayFromResponse(response, fallback = 30) {
  const raw = response?.headers?.get?.("retry-after");
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(300, Math.max(1, Math.ceil(seconds)));
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.min(300, Math.max(1, Math.ceil((date - Date.now()) / 1000)));
  }
  return fallback;
}

function openverseRetryDelay(response) {
  const raw = response?.headers?.get?.("retry-after");
  if (raw) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(300, Math.max(1, Math.ceil(seconds)));
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return Math.min(300, Math.max(1, Math.ceil((date - Date.now()) / 1000)));
  }
  return 30;
}

async function searchOpenverseScene(brief, sceneIndex, retrievedAt, fetchImpl, seen, cooldownBucket = null) {
  const terms = commonsSearchTerms(brief);
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", terms);
  url.searchParams.set("license", "cc0,by,pdm");
  url.searchParams.set("license_type", "commercial,modification");
  url.searchParams.set("filter_dead", "true");
  url.searchParams.set("mature", "false");
  url.searchParams.set("page_size", "20");
  const cacheKey = terms.toLowerCase();
  let payload = null;
  const cached = OPENVERSE_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    payload = cached.payload;
    OPENVERSE_CACHE.delete(cacheKey);
    OPENVERSE_CACHE.set(cacheKey, cached);
  } else if (cached) {
    OPENVERSE_CACHE.delete(cacheKey);
  }
  if (!payload) {
    const sharedCooldown = await readSharedProviderCooldown(cooldownBucket, "openverse");
    if (sharedCooldown > openverseCooldownUntil) openverseCooldownUntil = sharedCooldown;
    const now = Date.now();
    if (now < openverseCooldownUntil) {
      const retryAfterSeconds = Math.max(1, Math.ceil((openverseCooldownUntil - now) / 1000));
      const error = new Error("OPENVERSE_RATE_LIMITED");
      error.retryAfterSeconds = retryAfterSeconds;
      throw error;
    }
    const response = await fetchImpl(url.toString(), {
      headers: { "Accept": "application/json" },
      // Edge cache is shared beyond one isolate; isolate memory alone is not
      // sufficient when Cloudflare routes retries to another isolate.
      cf: {
        cacheEverything: true,
        cacheTtl: 600,
        cacheTtlByStatus: { "200-299": 600, "400-599": 0 }
      }
    });
    if (response.status === 429) {
      const retryAfterSeconds = openverseRetryDelay(response);
      openverseCooldownUntil = Date.now() + retryAfterSeconds * 1000;
      await writeSharedProviderCooldown(cooldownBucket, "openverse", retryAfterSeconds);
      const error = new Error("OPENVERSE_RATE_LIMITED");
      error.retryAfterSeconds = retryAfterSeconds;
      throw error;
    }
    if (!response.ok) throw new Error("OPENVERSE_SEARCH_FAILED_" + response.status);
    payload = await response.json();
    OPENVERSE_CACHE.set(cacheKey, { payload, expiresAt: Date.now() + OPENVERSE_CACHE_TTL_MS });
    while (OPENVERSE_CACHE.size > OPENVERSE_CACHE_MAX_ENTRIES) {
      OPENVERSE_CACHE.delete(OPENVERSE_CACHE.keys().next().value);
    }
  }
  const results = Array.isArray(payload?.results) ? payload.results : [];
  return results.map(item => parseOpenverseAsset(item, sceneIndex, retrievedAt))
    .find(asset => asset && !seen.has(asset.assetId) && !seen.has(asset.imageUrl) && commonsBriefMatchesAsset(brief, asset));
}
export async function searchCommonsSceneVisuals(sceneBriefs, fetchImpl = fetch, env = null, userId = null) {
  if (!Array.isArray(sceneBriefs) || sceneBriefs.length < 5 || sceneBriefs.length > 18 ||
      sceneBriefs.some(brief => typeof brief !== "string" || brief.trim().length < 12 || brief.length > 500)) {
    throw new Error("SCENE_VISUAL_BRIEFS_INVALID");
  }
  const assets = [];
  const providerDiagnostics = [];
  const seen = new Set();
  const retrievedAt = new Date().toISOString();
  let commonsUnavailable = false;
  const [sharedPixabayCooldown, sharedOpenverseCooldown, sharedCommonsCooldown] = await Promise.all([
    readSharedProviderCooldown(env?.SCENE_VISUALS_BUCKET, "pixabay"),
    readSharedProviderCooldown(env?.SCENE_VISUALS_BUCKET, "openverse"),
    readSharedProviderCooldown(env?.SCENE_VISUALS_BUCKET, "commons")
  ]);
  pixabayCooldownUntil = Math.max(pixabayCooldownUntil, sharedPixabayCooldown);
  openverseCooldownUntil = Math.max(openverseCooldownUntil, sharedOpenverseCooldown);
  commonsCooldownUntil = Math.max(commonsCooldownUntil, sharedCommonsCooldown);
  if (Date.now() < commonsCooldownUntil) commonsUnavailable = true;
  for (let sceneIndex = 0; sceneIndex < sceneBriefs.length; sceneIndex++) {
    let candidate = null;
    const diagnostic = { sceneIndex, commons: "not_checked", pixabay: "not_checked", openverse: "not_checked" };
    if (!commonsUnavailable) {
      try {
        const url = new URL("https://commons.wikimedia.org/w/api.php");
        url.searchParams.set("action", "query");
        url.searchParams.set("format", "json");
        url.searchParams.set("formatversion", "2");
        url.searchParams.set("generator", "search");
        url.searchParams.set("gsrsearch", "filetype:bitmap " + commonsSearchTerms(sceneBriefs[sceneIndex]));
        url.searchParams.set("gsrnamespace", "6");
        url.searchParams.set("gsrlimit", "10");
        url.searchParams.set("prop", "imageinfo");
        url.searchParams.set("iiprop", "url|size|mime|extmetadata");
        url.searchParams.set("iiurlwidth", "1920");
        url.searchParams.set("iiextmetadatafilter", "Artist|ImageDescription|LicenseShortName|LicenseUrl");
        const response = await fetchImpl(url.toString(), {
          headers: {
            "User-Agent": "MyEarningAI/1.0 (https://github.com/digihisaab320-dev/AI-Earning-Agent)",
            "Api-User-Agent": "MyEarningAI/1.0 (https://github.com/digihisaab320-dev/AI-Earning-Agent)",
            "Accept": "application/json"
          },
          // Cache successful public search responses at Cloudflare's edge so
          // separate Worker isolates/users in the same POP can reuse them.
          // Never cache throttling or provider error responses.
          cf: {
            cacheEverything: true,
            cacheTtl: 600,
            cacheTtlByStatus: { "200-299": 600, "400-599": 0 }
          }
        });
        if (!response.ok) {
          commonsUnavailable = true;
          diagnostic.commons = "http_" + response.status;
          if (response.status === 429) {
            const retrySeconds = retryDelayFromResponse(response, 60);
            commonsCooldownUntil = Date.now() + retrySeconds * 1000;
            await writeSharedProviderCooldown(env?.SCENE_VISUALS_BUCKET, "commons", retrySeconds);
          }
        }
        else {
          const payload = await response.json();
          const pages = Array.isArray(payload?.query?.pages) ? payload.query.pages : Object.values(payload?.query?.pages || {});
          candidate = pages.map(page => parseCommonsAsset(page, sceneIndex, retrievedAt))
            .find(asset => asset && !seen.has(asset.assetId) && !seen.has(asset.imageUrl) &&
              commonsBriefMatchesAsset(sceneBriefs[sceneIndex], asset));
          diagnostic.commons = candidate ? "matched" : "no_relevant_asset";
        }
      } catch (error) {
        commonsUnavailable = true;
        diagnostic.commons = "request_failed";
      }
    } else diagnostic.commons = "skipped_after_provider_failure";
    if (candidate && (seen.has(candidate.assetId) || seen.has(candidate.imageUrl))) { candidate = null; diagnostic.commons = "duplicate"; }
    let pixabayError = null;
    if (!candidate && env?.PIXABAY_API_KEY && env?.SCENE_VISUALS_BUCKET && userId) {
      if (Date.now() < pixabayCooldownUntil) {
        diagnostic.pixabay = "rate_limited_cooldown";
      } else {
        diagnostic.pixabay = "searching";
        try {
          const { searchPixabayScene } = await import("./pixabayVisuals.js");
          candidate = await searchPixabayScene(sceneBriefs[sceneIndex], sceneIndex, retrievedAt, env, fetchImpl, userId, seen);
          diagnostic.pixabay = candidate ? "matched_and_stored" : "no_relevant_asset";
        } catch (error) {
          // A single Pixabay 429 applies to the rest of this preview too. Stop
          // querying it for later scenes instead of amplifying the rate limit.
          pixabayError = error;
          const retrySeconds = Math.min(300, Math.max(1, Number(error?.retryAfterSeconds) || 60));
          if (String(error?.message || "").includes("PIXABAY_RATE_LIMITED") ||
              String(error?.message || "").includes("PIXABAY_SEARCH_FAILED_429")) {
            pixabayCooldownUntil = Date.now() + retrySeconds * 1000;
            await writeSharedProviderCooldown(env?.SCENE_VISUALS_BUCKET, "pixabay", retrySeconds);
          }
          diagnostic.pixabay = safeProviderError(error);
        }
      }
    } else if (!candidate) {
      diagnostic.pixabay = !env?.PIXABAY_API_KEY ? "missing_api_key" : !env?.SCENE_VISUALS_BUCKET ? "missing_r2_binding" : "missing_user_id";
    }
    if (!candidate) {
      try {
        candidate = await searchOpenverseScene(sceneBriefs[sceneIndex], sceneIndex, retrievedAt, fetchImpl, seen, env?.SCENE_VISUALS_BUCKET);
        diagnostic.openverse = candidate ? "matched" : "no_relevant_asset";
      } catch (openverseError) {
        diagnostic.openverse = safeProviderError(openverseError);
        providerDiagnostics.push(diagnostic);
        const failure = pixabayError || openverseError;
        // Keep already discovered and stored scene assets. One provider 429
        // must not discard successful images for earlier scenes in this batch.
        if (assets.length === 0) {
          failure.providerDiagnostics = providerDiagnostics;
          throw failure;
        }
        continue;
      }
    }
    if (candidate && !seen.has(candidate.assetId) && !seen.has(candidate.imageUrl)) {
      seen.add(candidate.assetId);
      seen.add(candidate.imageUrl);
      assets.push(candidate);
    }
    providerDiagnostics.push(diagnostic);
  }
  return {
    providerDiagnostics,
    assets,
    requiredScenes: sceneBriefs.length,
    ready: assets.length === sceneBriefs.length,
    missingSceneIndexes: sceneBriefs.map((_, index) => index).filter(index => !assets.some(asset => asset.sceneIndex === index))
  };
}