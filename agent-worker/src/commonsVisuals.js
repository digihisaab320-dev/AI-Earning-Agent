const ALLOWED_LICENSES = new Map([
  ["cc0 1.0", { version: "1.0", attributionRequired: false }],
  ["cc by 4.0", { version: "4.0", attributionRequired: true }],
  ["public domain", { version: "Public Domain", attributionRequired: false }]
]);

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
    "a","an","the","of","in","on","with","and","or","at","by","from","to","across","beside","behind",
    "visible","showing","shot","close","up","medium","wide","angle","camera","framing","lighting","light",
    "natural","soft","warm","cool","detailed","background","foreground","documentary","photograph","photo",
    "real","world","scene","specific","setting","time","directional","view","focused","cinematic"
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
  const subjectTerms = commonsSearchTerms(brief).split(/\\s+/).filter(Boolean).slice(0, 5);
  if (!subjectTerms.length) return false;
  const haystack = (String(asset.assetId || "") + " " + String(asset.description || "")).toLowerCase();
  const metadataWords = new Set(haystack.match(/[\\p{L}\\p{N}]+/gu) || []);
  const matches = subjectTerms.filter(term =>
    [...metadataWords].some(word => word === term || (term.length >= 5 && word.startsWith(term)))
  ).length;
  return matches >= (subjectTerms.length >= 3 ? 2 : 1);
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

export async function searchCommonsSceneVisuals(sceneBriefs, fetchImpl = fetch) {
  if (!Array.isArray(sceneBriefs) || sceneBriefs.length < 5 || sceneBriefs.length > 12 ||
      sceneBriefs.some(brief => typeof brief !== "string" || brief.trim().length < 12 || brief.length > 500)) {
    throw new Error("SCENE_VISUAL_BRIEFS_INVALID");
  }
  const assets = [];
  const seen = new Set();
  const retrievedAt = new Date().toISOString();
  for (let sceneIndex = 0; sceneIndex < sceneBriefs.length; sceneIndex++) {
    const url = new URL("https://commons.wikimedia.org/w/api.php");
    url.searchParams.set("action", "query");
    url.searchParams.set("format", "json");
    url.searchParams.set("generator", "search");
    url.searchParams.set("gsrsearch", "filetype:bitmap " + commonsSearchTerms(sceneBriefs[sceneIndex]));
    url.searchParams.set("gsrnamespace", "6");
    url.searchParams.set("gsrlimit", "10");
    url.searchParams.set("prop", "imageinfo");
    url.searchParams.set("iiprop", "url|size|mime|extmetadata");
    url.searchParams.set("iiurlwidth", "1920");
    url.searchParams.set("iiextmetadatafilter", "Artist|ImageDescription|LicenseShortName|LicenseUrl");
    const response = await fetchImpl(url.toString(), {
      headers: { "Api-User-Agent": "MyEarningAI/1.0 (https://github.com/digihisaab320-dev/AI-Earning-Agent)" }
    });
    if (!response.ok) throw new Error("COMMONS_SEARCH_FAILED_" + response.status);
    const payload = await response.json();
    const pages = Object.values(payload?.query?.pages || {});
    const candidate = pages
      .map(page => parseCommonsAsset(page, sceneIndex, retrievedAt))
      .find(asset => asset && commonsBriefMatchesAsset(sceneBriefs[sceneIndex], asset) &&
        !seen.has(asset.assetId) && !seen.has(asset.imageUrl));
    if (candidate) {
      seen.add(candidate.assetId);
      seen.add(candidate.imageUrl);
      assets.push(candidate);
    }
  }
  return {
    assets,
    requiredScenes: sceneBriefs.length,
    ready: assets.length === sceneBriefs.length,
    missingSceneIndexes: sceneBriefs.map((_, index) => index).filter(index => !assets.some(asset => asset.sceneIndex === index))
  };
}