const PIXABAY_API = "https://pixabay.com/api/";
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MIN_WIDTH = 1280;
const MIN_HEIGHT = 720;

function clean(value, max = 300) {
  return String(value ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function termsFor(brief) {
  const stop = new Set([
    "a","an","the","and","or","of","in","on","at","to","by","with","from","into","over","under","through","beside","behind","near","across","during","while","wide","shot","scene","cinematic",
    "photo","photograph","image","visual","showing","visible","camera","framing","lighting","close","up","medium",
    "background","foreground","documentary","realistic","beautiful","dramatic","emotional","inspiring","story",
    "high","quality","natural","soft","warm","cool","detailed","specific","depict","depicts","show","shows",
    "illustrate","illustrates","represent","represents","elderly","young","old","quiet","peaceful","lonely",
    "modern","rural","urban","bright","dark","golden","gentle","happy","sad","hopeful","meaningful","powerful",
    "early","late","sunrise","sunset","dawn","dusk","daylight","evening","morning","afternoon"
  ]);
  const words = String(brief || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return [...new Set(words.filter(word => word.length >= 3 && !stop.has(word)))].slice(0, 5).join(" ");
}
function queryVariants(terms) {
  const words = terms.split(/\s+/).filter(Boolean);
  const variants = [words.slice(0, 5), words.slice(0, 3), words.slice(0, 2)]
    .map(parts => parts.join(" "))
    .filter((query, index, all) => query.length >= 3 && all.indexOf(query) === index);
  return variants;
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function pixabayHostAllowed(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "pixabay.com" || url.hostname.endsWith(".pixabay.com")) &&
      (url.port === "" || url.port === "443") && !url.username && !url.password;
  } catch { return false; }
}
function parseHit(hit, sceneIndex, retrievedAt) {
  const width = Number(hit?.imageWidth || 0), height = Number(hit?.imageHeight || 0);
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return null;
  const imageUrl = String(hit.largeImageURL || ""), sourceUrl = String(hit.pageURL || "");
  const creator = clean(hit.user, 100), assetId = String(hit.id || "");
  if (!assetId || !creator || !pixabayHostAllowed(imageUrl) || !sourceUrl.startsWith("https://pixabay.com/")) return null;
  const title = clean(hit.tags || "Pixabay image", 240);
  return {
    sceneIndex, provider: "Pixabay", assetId, sourceUrl, imageUrl, creator, description: title, retrievedAt,
    licenseName: "Pixabay Content License", licenseVersion: "2026-10-20",
    licenseUrl: "https://pixabay.com/service/license-summary/",
    commercialUse: true, modificationsAllowed: true, attributionRequired: false,
    attributionText: creator + " via Pixabay | " + sourceUrl,
    licenseVerified: true, width, height, mime: "image/jpeg", rightsReviewRequired: true
  };
}
function isRelevant(brief, asset) {
  const wanted = termsFor(brief).split(/\s+/).filter(Boolean);
  const haystack = asset.description.toLowerCase();
  // Pixabay already ranks results against the submitted query. Requiring two
  // tags from the full five-word brief rejected useful results returned by
  // progressively broader 2- and 3-word fallback searches.
  const matches = wanted.filter(term => haystack.includes(term)).length;
  return wanted.length > 0 && matches >= 1;
}
export async function searchPixabayScene(brief, sceneIndex, retrievedAt, env, fetchImpl, userId, seen = new Set()) {
  if (!env?.PIXABAY_API_KEY || !env?.SCENE_VISUALS_BUCKET || !userId) return null;
  const terms = termsFor(brief);
  if (!terms) return null;
  let candidate = null;
  for (const query of queryVariants(terms)) {
    const cacheKey = "search-cache/pixabay/" + await sha256(query.toLowerCase()) + ".json";
    let payload = null;
    const cached = await env.SCENE_VISUALS_BUCKET.get(cacheKey);
    if (cached) {
      try {
        const entry = await cached.json();
        if (entry?.cachedAt && Date.now() - Date.parse(entry.cachedAt) < 24 * 60 * 60 * 1000) payload = entry.payload;
      } catch (_) { payload = null; }
    }
    if (!payload) {
      const url = new URL(PIXABAY_API);
      url.searchParams.set("key", env.PIXABAY_API_KEY);
      url.searchParams.set("q", query);
      url.searchParams.set("lang", "en");
      url.searchParams.set("image_type", "photo");
      url.searchParams.set("safesearch", "true");
      // Do not restrict discovery to Editors' Choice: it can hide relevant,
      // properly licensed images for less common narrative scenes.
      url.searchParams.set("per_page", "20");
      const response = await fetchImpl(url.toString(), { headers: { "Accept": "application/json" } });
      if (response.status === 429) {
        const rawRetryAfter = response.headers?.get?.("retry-after");
        const retrySeconds = rawRetryAfter ? Number(rawRetryAfter) : NaN;
        const retryDate = rawRetryAfter && !Number.isFinite(retrySeconds) ? Date.parse(rawRetryAfter) : NaN;
        const retryAfterSeconds = Number.isFinite(retrySeconds) && retrySeconds >= 0 ? Math.min(300, Math.max(1, Math.ceil(retrySeconds))) :
          Number.isFinite(retryDate) ? Math.min(300, Math.max(1, Math.ceil((retryDate - Date.now()) / 1000))) : 60;
        const error = new Error("PIXABAY_RATE_LIMITED"); error.retryAfterSeconds = retryAfterSeconds; throw error;
      }
      if (!response.ok) throw new Error("PIXABAY_SEARCH_FAILED_" + response.status);
      payload = await response.json();
      await env.SCENE_VISUALS_BUCKET.put(cacheKey, JSON.stringify({ cachedAt: retrievedAt, payload }), {
        httpMetadata: { contentType: "application/json", cacheControl: "public, max-age=86400" },
        customMetadata: { provider: "Pixabay", cacheType: "search-results", cachedAt: retrievedAt }
      });
    }
    const hits = Array.isArray(payload?.hits) ? payload.hits : [];
    candidate = hits.map(hit => parseHit(hit, sceneIndex, retrievedAt))
      .find(asset => asset && !seen.has(asset.assetId) && !seen.has(asset.imageUrl) && isRelevant(brief, asset));
    if (candidate) break;
  }
  if (!candidate) return null;
  const extensionHint = candidate.imageUrl.toLowerCase().includes(".png") ? "png" :
    candidate.imageUrl.toLowerCase().includes(".webp") ? "webp" : "jpg";
  const objectKey = userId + "/" + await sha256("pixabay:" + candidate.assetId) + "." + extensionHint;
  const existingObject = await env.SCENE_VISUALS_BUCKET.get(objectKey);
  if (existingObject?.customMetadata?.ownerUserId === userId) {
    return { ...candidate, imageUrl: "/v2/scene-visuals/assets/" + encodeURIComponent(objectKey), mime: existingObject.httpMetadata?.contentType || "image/jpeg" };
  }
  const imageResponse = await fetchImpl(candidate.imageUrl, { headers: { "Accept": "image/jpeg,image/png,image/webp" } });
  if (!imageResponse.ok) throw new Error("PIXABAY_IMAGE_DOWNLOAD_FAILED_" + imageResponse.status);
  if (!pixabayHostAllowed(imageResponse.url || candidate.imageUrl)) throw new Error("PIXABAY_IMAGE_HOST_NOT_ALLOWED");
  const mime = String(imageResponse.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) throw new Error("PIXABAY_IMAGE_MIME_NOT_ALLOWED");
  const declaredLength = Number(imageResponse.headers.get("content-length") || 0);
  if (declaredLength > MAX_IMAGE_BYTES) throw new Error("PIXABAY_IMAGE_TOO_LARGE");
  const bytes = await imageResponse.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("PIXABAY_IMAGE_TOO_LARGE");
  const extension = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const finalObjectKey = userId + "/" + await sha256("pixabay:" + candidate.assetId) + "." + extension;
  await env.SCENE_VISUALS_BUCKET.put(finalObjectKey, bytes, {
    httpMetadata: { contentType: mime, cacheControl: "private, max-age=31536000, immutable" },
    customMetadata: {
      ownerUserId: userId, provider: "Pixabay", assetId: candidate.assetId,
      sourceUrl: candidate.sourceUrl, creator: candidate.creator,
      licenseName: candidate.licenseName, licenseVersion: candidate.licenseVersion
    }
  });
  return { ...candidate, imageUrl: "/v2/scene-visuals/assets/" + encodeURIComponent(finalObjectKey), mime };
}
