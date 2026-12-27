import { routeUserAuth, authenticateUser, sessionRejectionCode, loadUserProviderCredential, encryptUserProviderCredential } from "./auth.js";
import { reserveUniqueContent } from "./duplicateGuard.js";
import { searchCommonsSceneVisuals } from "./commonsVisuals.js";
import { generateFluxSceneImage, fluxImageEngineLimits } from "./fluxImageEngine.js";
import { submitHordeSceneImage, processHordeImageQueue } from "./hordeImageEngine.js";
import { routePublishing, getGumroadProductsForUser, applyGumroadProductMetadata } from "./publishing.js";
import { buildProductOptimizationPrompt, validateProductOptimization } from "./productOptimizer.js";
import { inspectProductZip, productExportFileNames } from "./productExport.js";
import { collectProductMarketResearch } from "./productResearch.js";
import { validateShortStoryQuality } from "./shortStoryQuality.js";
import { oauthConnectPage } from "./oauthConnectPage.js";
import { passphraseSetupPage } from "./passphraseSetupPage.js";
import { getXauMarketSnapshot } from "./xauMarket.js";
import { getPersonalTwelveDataSnapshot } from "./xauTwelveData.js";
import { createTradingIdentityToken } from "./tradingIdentity.js";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_BODY_BYTES = 4096;
const ALLOWED_STUDIOS = new Set(["shorts", "book", "product"]);
const STUDIO_SEQUENCE = ["product", "shorts", "book"];
const LEGACY_SEQUENCE_STEPS = Object.freeze(["product", "product", "shorts", "long"]);
const SEQUENCE_STEPS = Object.freeze(["product", "shorts", "long"]);
const SEQUENCE_LONG_VIDEO_REASON = "SEQUENCE_V2_STEP:2:LONG_VIDEO";
const MONTHLY_EBOOK_REASON_PREFIX = "MONTHLY_EBOOK_BATCH:";
function sequenceStudioAt(position) {
  const step = SEQUENCE_STEPS[((Number(position) % SEQUENCE_STEPS.length) + SEQUENCE_STEPS.length) % SEQUENCE_STEPS.length];
  return step === "long" ? "shorts" : step;
}
export function nextAccountBatchState(currentUserId, completedCount, completingUserId, monthlyTask = false) {
  const count = Math.max(0, Number(completedCount) || 0);
  if (monthlyTask) return { batchUserId: currentUserId || null, completedCount: count };
  // A replacement account starts its own three-success batch; never transfer
  // another account's partial progress when the preferred account is unavailable.
  if (!currentUserId || currentUserId !== completingUserId) {
    return { batchUserId: completingUserId, completedCount: 1 };
  }
  if (count + 1 >= 3) return { batchUserId: null, completedCount: 0 };
  return { batchUserId: completingUserId, completedCount: count + 1 };
}
function isMonthlyEbookTask(task) {
  return String(task?.reason || "").startsWith(MONTHLY_EBOOK_REASON_PREFIX);
}
function sequencePositionForTask(task) {
  const reason = String(task?.reason || "");
  const currentMatch = /^SEQUENCE_V2_STEP:(\d+)(?::LONG_VIDEO)?$/.exec(reason);
  if (currentMatch) {
    const position = Number(currentMatch[1]);
    return Number.isInteger(position) && position >= 0 && position < SEQUENCE_STEPS.length ? position : null;
  }
  // Older queued tasks used a four-step sequence with a second Product slot.
  // Normalize by category so those tasks resume without being reinterpreted.
  const legacyMatch = /^SEQUENCE_STEP:(\d+)(?::LONG_VIDEO)?$/.exec(reason);
  if (!legacyMatch) return null;
  const legacyPosition = Number(legacyMatch[1]);
  if (!Number.isInteger(legacyPosition) || legacyPosition < 0 || legacyPosition >= LEGACY_SEQUENCE_STEPS.length) return null;
  return SEQUENCE_STEPS.indexOf(LEGACY_SEQUENCE_STEPS[legacyPosition]);
}
function isSequenceLongVideoTask(task) {
  return /:LONG_VIDEO$/.test(String(task?.reason || "")) || task?.reason === WEEKLY_LONG_VIDEO_REASON;
}
function isTransientProviderError(code) {
  const match = /^PROVIDER_REQUEST_FAILED_(\d{3})$/.exec(String(code || ""));
  return Boolean(match && Number(match[1]) >= 500 && Number(match[1]) <= 599);
}
function shouldWaitForQuotaReset(task, localDate) {
  return task?.error_code === "WAITING_FOR_FREE_QUOTA" && String(task.local_date || "") >= String(localDate || "");
}

const DEFAULT_SHORTS_PREFERENCES = Object.freeze({ videoMode: "shorts", durationSeconds: 30, longDurationMinutes: 7, categoryDescription: "Educational facts, science, history and technology explained simply.", language: "English" });
const SHORTS_LANGUAGES = new Set(["English", "Hindi"]);
export function shortsScriptWordBounds(durationSeconds) {
  const seconds = Number(durationSeconds);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 39) throw new Error("SHORTS_DURATION_MUST_BE_5_TO_39_SECONDS");
  return { min: Math.ceil(seconds * 1.5), max: Math.floor(seconds * 3.2) };
}
export function resolveYoutubeTaskMode(forceLongVideo) { return forceLongVideo === true ? "long" : "shorts"; }
export function longVideoScriptWordBounds(_durationMinutes = 7) {
  // Duration is automatic. A fixed 1,200–1,400 word narration normally lands
  // around 6–9 minutes; Android independently verifies the actual synthesized audio.
  return { min: 1200, max: 1400, target: 1300 };
}

function longVideoRepairTargets(durationMinutes, sceneCount, currentWords) {
  const bounds = longVideoScriptWordBounds(durationMinutes);
  const count = 18;
  const words = Math.max(0, Number(currentWords) || 0);
  return {
    sceneCount: count,
    currentWords: words,
    minimumWords: bounds.min,
    maximumWords: bounds.max,
    additionalWordsRequired: Math.max(0, bounds.min - words),
    minimumWordsPerScene: Math.ceil(bounds.min / count),
    targetWordsPerScene: Math.ceil(((bounds.min + bounds.max) / 2) / count)
  };
}
function normalizeShortsPreferences(value) {
  const durationSeconds = Number(value?.durationSeconds);
  const longDurationMinutes = 7; // legacy API compatibility; long-form duration is no longer user-selectable.
  const videoMode = safeText(value?.videoMode || "shorts", 10);
  const categoryDescription = safeText(value?.categoryDescription, 1000);
  const language = safeText(value?.language, 20);
  if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 39) throw new Error("SHORTS_DURATION_MUST_BE_5_TO_39_SECONDS");
  if (!["shorts", "long"].includes(videoMode)) throw new Error("YOUTUBE_VIDEO_MODE_INVALID");
  if (categoryDescription.length < 5) throw new Error("SHORTS_CATEGORY_DESCRIPTION_REQUIRED");
  if (!SHORTS_LANGUAGES.has(language)) throw new Error("SHORTS_LANGUAGE_NOT_SUPPORTED");
  return { videoMode, durationSeconds, longDurationMinutes, categoryDescription, language };
}
async function loadShortsPreferences(env, userId) {
  if (!userId) return { ...DEFAULT_SHORTS_PREFERENCES };
  const row = await env.DB.prepare("SELECT s.duration_seconds,s.category_description,s.language,COALESCE(v.video_mode,'shorts') AS video_mode,COALESCE(v.long_duration_minutes,5) AS long_duration_minutes FROM user_shorts_preferences s LEFT JOIN user_youtube_video_preferences v ON v.user_id=s.user_id WHERE s.user_id=?").bind(userId).first();
  return row ? { videoMode: row.video_mode, durationSeconds: Number(row.duration_seconds), longDurationMinutes: 7, categoryDescription: row.category_description, language: SHORTS_LANGUAGES.has(row.language) ? row.language : "English" } : { ...DEFAULT_SHORTS_PREFERENCES, longDurationMinutes: 7 };
}

function nextStudioInSequence(current) {
  const index = STUDIO_SEQUENCE.indexOf(current);
  return STUDIO_SEQUENCE[(index < 0 ? 0 : index + 1) % STUDIO_SEQUENCE.length];
}
function nextAvailableStudio(current) {
  return STUDIO_SEQUENCE.includes(current) ? current : STUDIO_SEQUENCE[0];
}

async function readRequestBodyAtMost(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("BODY_SIZE_LIMIT_EXCEEDED").catch(() => {});
        throw new Error("PRODUCT_EXPORT_SIZE_INVALID");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders }
  });
}
function now() { return new Date().toISOString(); }
const LOCAL_TIME_ZONE = "Asia/Riyadh";
function localClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LOCAL_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return { date: value.year + "-" + value.month + "-" + value.day, hour: Number(value.hour), minute: Number(value.minute) };
}
function isLongVideoScheduleDay(localDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(localDate || ""))) return false;
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: LOCAL_TIME_ZONE, weekday: "short" }).format(new Date(localDate + "T12:00:00+03:00"));
  return weekday === "Sat" || weekday === "Wed";
}
const WEEKLY_LONG_VIDEO_REASON = "Weekly Long Video (5-10 minutes; Saudi schedule)"; // retained for legacy schedule rows only

function id() { return crypto.randomUUID(); }
function safeText(value, max = 500) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}
async function authorized(request, env) {
  if (!env.APP_ACCESS_TOKEN) return false;
  const supplied = request.headers.get("authorization") || "";
  const expected = "Bearer " + env.APP_ACCESS_TOKEN;
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(supplied)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected))
  ]);
  const aa = new Uint8Array(a), bb = new Uint8Array(b);
  return aa.length === bb.length && aa.every((v, i) => v === bb[i]);
}
async function audit(env, jobId, event, detail = {}) {
  await env.DB.prepare("INSERT INTO audit_log(job_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind(jobId || null, event, JSON.stringify(detail), now()).run();
}
async function remainingDailySlots(env) {
  const day = localClock().date;
  await env.DB.prepare("INSERT OR IGNORE INTO daily_limits(day_utc) VALUES(?)").bind(day).run();
  const limit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const row = await env.DB.prepare("SELECT jobs_created FROM daily_limits WHERE day_utc=?").bind(day).first();
  const pending = await env.DB.prepare("SELECT COUNT(*) AS total FROM scheduled_tasks WHERE local_date=? AND status IN ('queued','running')").bind(day).first();
  return Math.max(0, limit - Number(row?.jobs_created || 0) - Number(pending?.total || 0));
}
async function dailyBudget(env) {
  const day = localClock().date;
  await env.DB.prepare("INSERT OR IGNORE INTO daily_limits(day_utc) VALUES(?)").bind(day).run();
  const limit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const reservation = await env.DB.prepare(
    "UPDATE daily_limits SET jobs_created=jobs_created+1 WHERE day_utc=? AND jobs_created < ? RETURNING jobs_created"
  ).bind(day, limit).first();
  return Boolean(reservation);
}
async function trendEvidence() {
  const regions = [
    ["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"],
    ["AU", "Australia"], ["IN", "India"]
  ];
  const feeds = await Promise.all(regions.map(async ([geo, region]) => {
    const url = "https://trends.google.com/trending/rss?geo=" + geo;
    try {
      const response = await fetch(url, { headers: { "user-agent": "MyEarningAI/1.0 research-bot" }, cf: { cacheTtl: 900, cacheEverything: true } });
      if (!response.ok) return null;
      const xml = await response.text();
      const topics = [...xml.matchAll(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/g)]
        .map(m => safeText(m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"'), 160))
        .filter(t => t && !/^daily search trends$/i.test(t) && !/^google trends$/i.test(t))
        .slice(0, 10);
      return topics.length ? { source: url, region, geo, retrievedAt: now(), kind: "trend_feed", topics } : null;
    } catch { return null; }
  }));
  const evidence = feeds.filter(Boolean);
  if (!evidence.length) return [{ kind: "evergreen_fallback", retrievedAt: now(), topics: ["Practical personal budgeting for beginners", "Simple productivity systems for busy people", "Digital organization and file management", "Everyday science explained with verified facts", "Beginner-friendly study and learning techniques"], note: "Live trend feeds were unavailable; these are evergreen topic ideas, not trend claims or evidence of demand." }];
  return evidence;
}
function parseShortsCategoryResearch(xml, source, language) {
  const decode = (value, max = 500) => safeText(String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">"), max);
  const seen = new Set();
  const results = [];
  for (const match of String(xml || "").matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    const title = decode(item.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const url = decode(item.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1]);
    const publishedAt = decode(item.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1], 100);
    const description = decode(item.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1], 900);
    const publisher = decode(item.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i)?.[1], 120);
    if (!title || !url.startsWith("https://") || seen.has(url)) continue;
    seen.add(url);
    results.push({ title, url, publishedAt, publisher, description });
    if (results.length >= 8) break;
  }
  return { kind: "shorts_category_research", source, language, retrievedAt: now(), results };
}
async function shortsCategoryEvidence(preferences) {
  const locale = preferences.language === "Urdu"
    ? { hl: "ur", gl: "PK", ceid: "PK:ur" }
    : preferences.language === "Hindi"
      ? { hl: "hi", gl: "IN", ceid: "IN:hi" }
      : { hl: "en", gl: "US", ceid: "US:en" };
  const source = "https://news.google.com/rss/search?q=" + encodeURIComponent(preferences.categoryDescription) +
    "&hl=" + locale.hl + "&gl=" + locale.gl + "&ceid=" + locale.ceid;
  try {
    const response = await fetch(source, {
      headers: { "user-agent": "MyEarningAI/1.0 category-research" },
      cf: { cacheTtl: 900, cacheEverything: true }
    });
    if (!response.ok) throw new Error("HTTP_" + response.status);
    const result = parseShortsCategoryResearch(await response.text(), source, preferences.language);
    return { ...result, query: preferences.categoryDescription, status: result.results.length ? "research_found" : "no_matching_articles" };
  } catch (error) {
    return {
      kind: "shorts_category_research", source, language: preferences.language,
      query: preferences.categoryDescription, retrievedAt: now(), status: "source_unavailable",
      errorCode: safeText(error?.message || "CATEGORY_RESEARCH_FAILED", 100), results: []
    };
  }
}
async function bookEvidence(topic) {
  const q = encodeURIComponent(topic);
  const url = "https://www.googleapis.com/books/v1/volumes?q=" + q + "&maxResults=8&printType=books";
  try {
    const response = await fetch(url, { headers: { "user-agent": "MyEarningAI/1.0 book-catalog" }, cf: { cacheTtl: 900, cacheEverything: true } });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.items || []).slice(0, 8).map(item => {
      const v = item.volumeInfo || {};
      return { title: safeText(v.title, 180), authors: (v.authors || []).slice(0, 3), averageRating: v.averageRating ?? null, ratingsCount: v.ratingsCount ?? 0, publishedDate: v.publishedDate || "", url: v.infoLink || "", catalogSource: "Google Books" };
    }).filter(item => item.title);
  } catch { return []; }
}
async function openLibraryBookEvidence(topic) {
  const url = "https://openlibrary.org/search.json?q=" + encodeURIComponent(topic) +
    "&limit=8&fields=title,author_name,first_publish_year,edition_count,key,isbn";
  try {
    const response = await fetch(url, { headers: { "user-agent": "MyEarningAI/1.0 (ebook research)" }, cf: { cacheTtl: 900, cacheEverything: true } });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.docs || []).slice(0, 8).map(item => {
      const key = safeText(item.key, 120);
      return {
        title: safeText(item.title, 180),
        authors: (item.author_name || []).slice(0, 3).map(name => safeText(name, 100)),
        averageRating: null,
        ratingsCount: null,
        publishedDate: item.first_publish_year ? String(item.first_publish_year) : "",
        url: key ? "https://openlibrary.org/" + key.replace(/^\/+/, "") : "",
        editionCount: Number(item.edition_count || 0),
        catalogSource: "Open Library"
      };
    }).filter(item => item.title);
  } catch { return []; }
}
function mergeBookCatalogEvidence(sets) {
  const seen = new Set();
  const merged = [];
  for (const set of sets) {
    for (const item of set.results || []) {
      const key = safeText(item.title, 180).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push({ ...item, query: set.query });
    }
  }
  return merged;
}
async function callProviderModel(credential, prompt, maxTokens, env, modelOverride = null) {
  let response, outputText = "";
  if (credential.provider === "gemini") {
    // Fail closed unless an operator has verified that this key belongs to a
    // Google project with Cloud Billing disabled and free-tier-only access.
    if (env.GEMINI_FREE_TIER_ONLY !== "true") throw new Error("FREE_TIER_NOT_CONFIRMED_ZERO_COST");
    // Pin generation to the currently free-tier-listed Flash-Lite model. Do not
    // honor a dashboard override that could silently select a billable model.
    const model = modelOverride || "gemini-3.5-flash-lite";
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent";
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": credential.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.65, maxOutputTokens: maxTokens, responseMimeType: "application/json" }
      })
    });
    if (response.ok) {
      const data = await response.json();
      outputText = data.candidates?.[0]?.content?.parts?.map(part => part.text || "").join("") || "";
    }
  } else if (credential.provider === "openai") {
    // OpenAI API is permanently excluded: free-credit status cannot be guaranteed.
    throw new Error("PAID_PROVIDER_DISABLED_ZERO_COST");
  } else {
    throw new Error("UNSUPPORTED_AI_PROVIDER");
  }
  if (!response.ok) {
    const status = response.status;
    throw new Error(status === 401 || status === 403 ? "PROVIDER_AUTH_FAILED" :
      status === 429 ? "PROVIDER_QUOTA_EXCEEDED" : "PROVIDER_REQUEST_FAILED_" + status);
  }
  if (!outputText) throw new Error("EMPTY_MODEL_RESPONSE");
  try { return JSON.parse(outputText); } catch { throw new Error("INVALID_MODEL_JSON"); }
}
async function callProviderModelWith503Retry(credential, prompt, maxTokens, env, modelOverride = null) {
  try {
    return await callProviderModel(credential, prompt, maxTokens, env, modelOverride);
  } catch (error) {
    if (String(error?.message || "") !== "PROVIDER_REQUEST_FAILED_503") throw error;
    // A short bounded backoff gives transient Gemini serving overload time to clear.
    // This helper is used only by the YouTube generation path.
    const configuredDelay = Number(env.GEMINI_503_RETRY_DELAY_MS);
    const delayMs = Number.isFinite(configuredDelay) && configuredDelay >= 0 ? configuredDelay : 2500;
    await new Promise(resolve => setTimeout(resolve, delayMs));
    return await callProviderModel(credential, prompt, maxTokens, env, modelOverride);
  }
}
async function callModel(env, prompt, maxTokens = 5000, userId = null, fallbackModel = null) {
  let credentials;
  if (userId) {
    const configured = await loadUserProviderCredential(env, userId);
    // Only Gemini credentials are eligible for automatic generation. OpenAI API is
    // excluded permanently because free-credit exhaustion can silently become paid usage.
    credentials = [configured.primary, configured.fallback].filter(item => item?.provider === "gemini");
    if (!credentials.length && [configured.primary, configured.fallback].some(item => item?.provider === "openai")) {
      throw new Error("PAID_PROVIDER_DISABLED_ZERO_COST");
    }
  } else {
    // Legacy owner-only pipeline remains until the tested owner migration is applied.
    if (!env.GEMINI_API_KEY) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
    credentials = [{ provider: "gemini", apiKey: env.GEMINI_API_KEY }];
  }
  for (let index = 0; index < credentials.length; index++) {
    try {
      return fallbackModel
        ? await callProviderModelWith503Retry(credentials[index], prompt, maxTokens, env)
        : await callProviderModel(credentials[index], prompt, maxTokens, env);
    } catch (error) {
      let providerError = error;
      const code = String(error?.message || "");
      // YouTube generation may use one alternate free-tier Gemini model when
      // the primary Flash-Lite endpoint remains unavailable after one retry.
      if (fallbackModel && code === "PROVIDER_REQUEST_FAILED_503" && fallbackModel !== "gemini-3.5-flash-lite") {
        try {
          return await callProviderModelWith503Retry(credentials[index], prompt, maxTokens, env, fallbackModel);
        } catch (fallbackError) {
          providerError = fallbackError;
        }
      }
      const finalCode = String(providerError?.message || "");
      const canFallback = index === 0 && credentials.length > 1 &&
        (providerError instanceof TypeError || finalCode === "PROVIDER_AUTH_FAILED" || finalCode === "PROVIDER_QUOTA_EXCEEDED" || finalCode.startsWith("PROVIDER_REQUEST_FAILED_")) &&
        credentials[index + 1]?.provider !== "openai";
      if (!canFallback) throw providerError;
    }
  }
  throw new Error("AI_PROVIDER_NOT_CONFIGURED");
}
function sceneVisualBriefsAreSpecific(scenes) {
  if (!Array.isArray(scenes) || scenes.length < 5 || scenes.length > 18) return false;
  const normalized = [];
  for (const scene of scenes) {
    const brief = safeText(scene?.visualBrief, 500);
    // Count Unicode words so Hindi, Arabic and other writing systems are supported.
    const words = brief.match(/[\p{L}\p{N}]+/gu) || [];
    if (words.length < 14 || /\b(icon|vector|gradient|text card|title card|logo|generic abstract|infographic|symbol-only|illustration|cartoon|graphic design|flat design)\b/i.test(brief)) return false;
    const key = brief.toLowerCase().replace(/\bscene\s+\d+\b/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    if (!key || normalized.includes(key)) return false;
    normalized.push(key);
  }
  return true;
}

function longVideoValidationFailure(reason) {
  const detail = safeText(reason || "unspecified_validation_failure", 120);
  return new Error("LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION:" + detail);
}
export function normalizeLongVideoOutput(value, durationMinutes) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw longVideoValidationFailure("response_not_json_object");
  const bounds = longVideoScriptWordBounds(durationMinutes);
  const expectedSeconds = 420; // internal scene-timing baseline only; final MP4 follows actual TTS audio.
  if (!Array.isArray(value.scenes)) throw longVideoValidationFailure("scenes_missing_or_not_array");
  if (value.scenes.length !== 18) throw longVideoValidationFailure("scene_count_" + value.scenes.length + "_expected_exactly_18");
  const scenes = value.scenes.map(scene => ({ ...scene, seconds: Number(scene?.seconds),
    voiceover: safeText(scene?.voiceover, 5000), caption: safeText(scene?.caption, 180), visualBrief: safeText(scene?.visualBrief, 500) }));
  const invalidScene = scenes.findIndex(scene => !scene.voiceover || !scene.caption || !scene.visualBrief || scene.voiceover.split(/\s+/).filter(Boolean).length < 20);
  if (!sceneVisualBriefsAreSpecific(scenes)) throw longVideoValidationFailure("scene_visual_briefs_not_specific_or_repeated");
  if (invalidScene >= 0) {
    const scene = scenes[invalidScene];
    const reason = !scene.voiceover ? "scene_" + (invalidScene + 1) + "_voiceover_missing" :
      !scene.caption ? "scene_" + (invalidScene + 1) + "_caption_missing" :
      !scene.visualBrief ? "scene_" + (invalidScene + 1) + "_visual_brief_missing" :
      "scene_" + (invalidScene + 1) + "_voiceover_under_20_words";
    throw longVideoValidationFailure(reason);
  }
  const script = scenes.map(scene => scene.voiceover).join("\n\n");
  const words = script.split(/\s+/).filter(Boolean).length;
  if (words < bounds.min || words > bounds.max) throw longVideoValidationFailure("narration_words_" + words + "_expected_" + bounds.min + "_to_" + bounds.max);
  const weights = scenes.map(scene => Number.isFinite(scene.seconds) && scene.seconds > 0 ? scene.seconds : 1);
  const totalWeight = weights.reduce((sum, item) => sum + item, 0);
  const distributable = expectedSeconds - scenes.length * 10;
  const exact = weights.map(weight => weight / totalWeight * distributable);
  const allocated = exact.map(item => Math.floor(item) + 10);
  let remainder = expectedSeconds - allocated.reduce((sum, item) => sum + item, 0);
  const priority = exact.map((item, index) => ({ index, fraction: item - Math.floor(item) })).sort((a, b) => b.fraction - a.fraction);
  for (let i = 0; remainder > 0; i++, remainder--) allocated[priority[i % priority.length].index]++;
  const normalizedScenes = scenes.map((scene, index) => ({ ...scene, seconds: allocated[index] }));
  const chapters = Array.isArray(value.chapters) ? value.chapters : [];
  const validChapters = chapters.length >= 4 && chapters.length <= 8 && chapters.every(chapter =>
    safeText(chapter?.title, 160) && Number.isInteger(Number(chapter?.startSeconds)) &&
    Number(chapter.startSeconds) >= 0 && Number(chapter.startSeconds) < expectedSeconds);
  const normalizedChapters = validChapters ? chapters : Array.from({ length: 4 }, (_, index) => {
    const sceneIndex = Math.floor(index * normalizedScenes.length / 4);
    return { title: normalizedScenes[sceneIndex].caption, startSeconds: normalizedScenes.slice(0, sceneIndex).reduce((sum, scene) => sum + scene.seconds, 0) };
  });
  const hashtags = Array.isArray(value.hashtags) ? value.hashtags.filter(item => safeText(item, 80)).slice(0, 12) : [];
  while (hashtags.length < 3) hashtags.push(["#education", "#learning", "#explained"][hashtags.length]);
  const summary = safeText(value.summary || value.description || value.title || "An original educational video.", 1200);
  return { ...value, format: "youtube_long", script, description: safeText(value.description || summary, 4500),
    thumbnailBrief: safeText(value.thumbnailBrief || value.title || "Original educational video thumbnail", 500),
    hashtags, chapters: normalizedChapters, scenes: normalizedScenes };
}

function parseProductCsv(content) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let index = 0; index < content.length; index++) {
    const char = content[index];
    if (quoted) {
      if (char === '"' && content[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.length === 0) quoted = true;
    else if (char === ",") { row.push(cell.trim()); cell = ""; }
    else if (char === "\n") { row.push(cell.trim()); if (row.some(value => value)) rows.push(row); row = []; cell = ""; }
    else if (char !== "\r") cell += char;
  }
  if (quoted) throw new Error("PRODUCT_CSV_QUOTE_INVALID");
  row.push(cell.trim());
  if (row.some(value => value)) rows.push(row);
  return rows;
}
function validateDigitalProduct(value, marketResearch = null) {
  const files = Array.isArray(value.files) ? value.files : [];
  const allowed = new Map([[".md","text/markdown"],[".csv","text/csv"],[".html","text/html"],[".txt","text/plain"],[".json","application/json"]]);
  const names = new Set(), formats = new Set(), contents = new Set(), fileChecks = [];
  const placeholderPattern = /\b(?:lorem ipsum|todo|tbd|coming soon|sample text|insert (?:text|content|details) here|your (?:text|content) here|placeholder)\b/i;
  for (const file of files) {
    const name = safeText(file?.name, 100), content = String(file?.content ?? "").trim();
    const mime = safeText(file?.mime, 80).toLowerCase().split(";")[0].trim();
    const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
    if (!name || name.includes("/") || name.includes("\\") || name === "." || name === ".." ||
        names.has(name.toLowerCase()) || !allowed.has(extension) || allowed.get(extension) !== mime ||
        content.length < 200 || content.length > 30000) throw new Error("PRODUCT_OUTPUT_INCOMPLETE");
    names.add(name.toLowerCase()); formats.add(extension);
    const normalized = content.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!normalized || contents.has(normalized)) throw new Error("PRODUCT_FILES_NOT_DISTINCT");
    contents.add(normalized);
    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length < 35 || new Set(words).size / Math.max(1, words.length) < 0.3) throw new Error("PRODUCT_FILE_CONTENT_TOO_THIN");
    if (placeholderPattern.test(content)) throw new Error("PRODUCT_PLACEHOLDER_CONTENT_FOUND");
    const meaningfulLines = content.split(/\r?\n/).map(line => line.trim()).filter(line => line.length >= 24);
    const uniqueLines = new Set(meaningfulLines.map(line => line.toLowerCase().replace(/\s+/g, " ")));
    if (meaningfulLines.length >= 5 && uniqueLines.size / meaningfulLines.length < 0.75) throw new Error("PRODUCT_REPEATED_CONTENT_FOUND");
    if (extension === ".md" && (content.match(/^#{1,3}\s+.+$/gm) || []).length < 2) throw new Error("PRODUCT_MARKDOWN_STRUCTURE_INVALID");
    if (extension === ".csv") {
      const parsed = parseProductCsv(content);
      const columns = parsed.map(row => row.length);
      if (parsed.length < 4 || columns[0] < 2 || columns.some(count => count !== columns[0])) throw new Error("PRODUCT_CSV_STRUCTURE_INVALID");
      const header = parsed[0].map(item => item.toLowerCase());
      if (header.some(item => !item) || new Set(header).size !== header.length) throw new Error("PRODUCT_CSV_HEADER_INVALID");
      if (parsed.slice(1).some(row => row.some(cell => !cell))) throw new Error("PRODUCT_CSV_EMPTY_CELL");
      if (parsed.slice(1).some(row => row.length !== header.length)) throw new Error("PRODUCT_CSV_ROW_INVALID");
    }
    if (extension === ".html" && (!/<html\b/i.test(content) || !/<body\b/i.test(content) || !/<\/body\s*>/i.test(content))) throw new Error("PRODUCT_HTML_STRUCTURE_INVALID");
    if (extension === ".json") {
      let parsed; try { parsed = JSON.parse(content); } catch { throw new Error("PRODUCT_JSON_INVALID"); }
      if (!parsed || typeof parsed !== "object" || (Array.isArray(parsed) && parsed.length === 0)) throw new Error("PRODUCT_JSON_EMPTY");
    }
    fileChecks.push({ name, format: extension.slice(1), characters: content.length, words: words.length, passed: true });
  }
  const keywords = Array.isArray(value.keywords) ? [...new Set(value.keywords.map(item => safeText(item, 60).toLowerCase()).filter(Boolean))] : [];
  const qaChecklist = Array.isArray(value.qaChecklist) ? [...new Set(value.qaChecklist.map(item => safeText(item, 180)).filter(Boolean))] : [];
  const instructions = safeText(value.instructions, 5000);
  const listingDescription = safeText(value.listingDescription, 5000);
  const productPositioning = safeText(value.productPositioning, 1200);
  const differentiation = safeText(value.differentiation, 1800);
  const marketResearchSummary = safeText(value.marketResearchSummary, 1800);
  const searchIntentKeywords = Array.isArray(value.searchIntentKeywords)
    ? [...new Set(value.searchIntentKeywords.map(item => safeText(item, 100).toLowerCase()).filter(Boolean))]
    : [];
  if (files.length < 2 || formats.size < 2) throw new Error("PRODUCT_REQUIRES_TWO_DISTINCT_FORMATS");
  if (safeText(value.customerProblem, 1000).length < 30 || safeText(value.audience, 500).length < 15 ||
      instructions.length < 100 || listingDescription.length < 180 || keywords.length < 3 || qaChecklist.length < 4 ||
      productPositioning.length < 40 || differentiation.length < 50 || marketResearchSummary.length < 100 ||
      searchIntentKeywords.length < 4) throw new Error("PRODUCT_LISTING_INCOMPLETE");
  const researchedTerms = new Set((marketResearch?.searchIntent?.suggestions || []).map(item => safeText(item, 180).toLowerCase()));
  const researchKeywordMatches = searchIntentKeywords.filter(keyword =>
    researchedTerms.size === 0 || [...researchedTerms].some(term => term.includes(keyword) || keyword.includes(term))
  ).length;
  if (researchedTerms.size > 0 && researchKeywordMatches < 2) throw new Error("PRODUCT_SEARCH_INTENT_NOT_GROUNDED");
  const instructionLower = instructions.toLowerCase();
  if (files.some(file => !instructionLower.includes(safeText(file.name, 100).toLowerCase()))) throw new Error("PRODUCT_FILE_INSTRUCTIONS_INCOMPLETE");
  const actionPattern = /^(?:open|check|confirm|verify|review|test|compare|enter|add|remove|update|save|export|import|calculate|record|complete|customize|configure|print|read|follow|ensure|validate)\b/i;
  if (qaChecklist.some(item => !actionPattern.test(item.replace(/^(?:[-*•]|\d+[.)])\s*/, "")))) throw new Error("PRODUCT_QA_CHECKLIST_NOT_ACTIONABLE");
  const checks = [
    { id: "content_completeness", weight: 17, passed: files.length >= 2 && fileChecks.every(file => file.passed), evidence: "All deliverables passed minimum content, placeholder, repetition and format-specific checks." },
    { id: "technical_file_validation", weight: 17, passed: fileChecks.length === files.length, evidence: "Supported extensions, MIME types, safe filenames and file-specific parsers (including quoted CSV cells) were checked." },
    { id: "customer_usability", weight: 14, passed: instructions.length >= 100 && qaChecklist.length >= 4, evidence: "Usage instructions name every deliverable and customer QA steps begin with actionable tasks." },
    { id: "listing_readiness", weight: 14, passed: listingDescription.length >= 180 && keywords.length >= 3, evidence: "Listing description and distinct keywords are present; unsupported sales or revenue claims still require human review." },
    { id: "audience_problem_fit", weight: 9, passed: safeText(value.customerProblem, 1000).length >= 30 && safeText(value.audience, 500).length >= 15, evidence: "Customer problem and intended audience are explicitly identified." },
    { id: "deliverable_diversity", weight: 7, passed: formats.size >= 2, evidence: "At least two distinct supported formats are included." },
    { id: "search_intent_alignment", weight: 8, passed: searchIntentKeywords.length >= 4 && (researchedTerms.size === 0 || researchKeywordMatches >= 2), evidence: "Product keywords are tied to public search suggestions where available; suggestions are not search-volume data." },
    { id: "positioning_and_differentiation", weight: 4, passed: productPositioning.length >= 40 && differentiation.length >= 50, evidence: "The product has a defined positioning and a specific customer-value distinction." },
    { id: "originality_provenance_review", weight: 5, passed: false, status: "human_review_required", evidence: "Automated originality checks cannot guarantee non-infringement; human source and asset review is required." },
    { id: "market_research_review", weight: 5, passed: false, status: "evidence_limited", evidence: "Public discovery signals are not verified sales, conversion or purchase intent; competitor and customer review is still required." }
  ];
  const score = checks.filter(check => check.passed).reduce((sum, check) => sum + check.weight, 0);
  if (score < 90 || checks.some(check => check.critical && !check.passed)) throw new Error("PRODUCT_QUALITY_SCORE_BELOW_THRESHOLD");
  return { ...value, instructions, listingDescription, keywords, qaChecklist,
    productPositioning, differentiation, marketResearchSummary, searchIntentKeywords,
    productQuality: { status: "automated_checks_passed_human_review_required", score, threshold: 90,
      scoreMeaning: "Structural, search-alignment and basic usability checks only; this is not a guarantee of commercial quality, originality, factual accuracy or market demand.",
      commercialReadiness: "human_review_required", checks,
      fileCount: files.length, distinctFormats: [...formats].map(item => item.slice(1)), fileChecks,
      researchKeywordMatches, researchSuggestionCount: researchedTerms.size,
      listingFields: ["customerProblem","audience","productPositioning","differentiation","marketResearchSummary","searchIntentKeywords","instructions","listingDescription","keywords","qaChecklist"] } };
}
export function longVideoCategoryFitValid(value, categoryDescription) {
  return Boolean(value && typeof value === "object" &&
    safeText(value.categoryFit?.category, 1000) === safeText(categoryDescription, 1000) &&
    safeText(value.categoryFit?.selectedTopic, 300) === safeText(value.topic, 300) &&
    safeText(value.categoryFit?.fitExplanation, 500).length >= 80);
}
export function longVideoRequiresFactualSources(categoryDescription) {
  return /\b(true|real[- ]life|real[- ]world|historical|history|mystery|mysteries|unsolved|disappearance|survival|true[- ]crime|documentary|factual|actual incident)\b/i.test(String(categoryDescription || ""));
}
export function longVideoFactualEvidenceValid(value, categoryDescription, researchEvidence = []) {
  if (!longVideoRequiresFactualSources(categoryDescription)) return true;
  const allowedUrls = new Set((researchEvidence || [])
    .filter(item => item?.kind === "shorts_category_research")
    .flatMap(item => item.results || [])
    .map(item => safeText(item?.url, 1000))
    .filter(url => /^https:\/\//i.test(url)));
  const sourceSuggestions = Array.isArray(value?.sourceSuggestions) ? value.sourceSuggestions : [];
  const factChecks = Array.isArray(value?.factChecks) ? value.factChecks : [];
  return sourceSuggestions.some(url => allowedUrls.has(safeText(url, 1000))) &&
    factChecks.filter(item => safeText(item?.claim, 500).length >= 20 &&
      allowedUrls.has(safeText(item?.sourceUrl, 1000))).length >= 3;
}
function validateOutput(studio, value, shortPreferences = null, topicHint = "", forceLongVideo = false, marketResearch = null, researchEvidence = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_OUTPUT");
  // Gemini may omit display metadata while still returning the requested payload.
  // Derive metadata from real generated content; studio completeness checks below
  // still reject missing deliverables and malformed drafts.
  const derivedTitle = value.productTitle || value.name || value.topic || topicHint ||
    (Array.isArray(value.files) && value.files.find(file => safeText(file?.name, 100))?.name) ||
    (Array.isArray(value.chapters) && value.chapters.find(chapter => safeText(chapter?.title, 160))?.title) ||
    value.hook || "";
  const derivedSummary = value.listingDescription || value.customerProblem || value.description ||
    value.positioning || value.audience || value.instructions || "";
  const title = safeText(value.title || derivedTitle, 180);
  const summary = safeText(value.summary || derivedSummary, 1200);
  if (!title || !summary) throw new Error("OUTPUT_MISSING_TITLE_OR_SUMMARY");
  if (studio === "shorts" && forceLongVideo === true) {
    value = normalizeLongVideoOutput(value, shortPreferences.longDurationMinutes);
    const words = safeText(value.script, 24000).split(/\s+/).filter(Boolean).length;
    const sceneSeconds = Array.isArray(value.scenes) ? value.scenes.reduce((sum, scene) => sum + Number(scene.seconds || 0), 0) : 0;
    const sceneVoiceoverWords = Array.isArray(value.scenes) ? value.scenes.reduce((sum, scene) => sum + safeText(scene.voiceover, 5000).split(/\s+/).filter(Boolean).length, 0) : 0;
    const expectedSeconds = 420; // internal scene-timing baseline only; not a user-selected duration.
    const bounds = longVideoScriptWordBounds(shortPreferences.longDurationMinutes);
    const chaptersValid = Array.isArray(value.chapters) && value.chapters.length >= 4 && value.chapters.length <= 8 &&
      value.chapters.every(chapter => safeText(chapter.title, 160) && Number.isInteger(Number(chapter.startSeconds)) &&
        Number(chapter.startSeconds) >= 0 && Number(chapter.startSeconds) < expectedSeconds);
    if (value.format !== "youtube_long" || words < bounds.min || words > bounds.max ||
        Math.abs(sceneVoiceoverWords - words) > Math.max(20, Math.ceil(words * 0.1)) ||
        !safeText(value.description, 4500) || !safeText(value.thumbnailBrief, 500) || !chaptersValid ||
         !longVideoCategoryFitValid(value, shortPreferences.categoryDescription) ||
         !longVideoFactualEvidenceValid(value, shortPreferences.categoryDescription, researchEvidence) ||
        !Array.isArray(value.hashtags) || value.hashtags.length < 3 ||
        !Array.isArray(value.scenes) || value.scenes.length !== 18 ||
        sceneSeconds !== expectedSeconds || !sceneVisualBriefsAreSpecific(value.scenes) ||
        value.scenes.some(scene => !Number.isInteger(Number(scene.seconds)) || Number(scene.seconds) < 10 ||
          !safeText(scene.visualBrief, 500) || !safeText(scene.caption, 180) ||
          safeText(scene.voiceover, 5000).split(/\s+/).filter(Boolean).length < 20)) {
      throw longVideoValidationFailure(!value.format || value.format !== "youtube_long" ? "format_missing_or_invalid" :
        words < bounds.min || words > bounds.max ? "script_word_count_invalid" :
        Math.abs(sceneVoiceoverWords - words) > Math.max(20, Math.ceil(words * 0.1)) ? "script_and_scene_narration_mismatch" :
        !safeText(value.description, 4500) ? "description_missing" :
        !safeText(value.thumbnailBrief, 500) ? "thumbnail_brief_missing" :
        !chaptersValid ? "chapter_structure_invalid" :
         !longVideoCategoryFitValid(value, shortPreferences.categoryDescription) ? "category_fit_missing_or_invalid" :
         !longVideoFactualEvidenceValid(value, shortPreferences.categoryDescription, researchEvidence) ? "factual_story_sources_or_fact_checks_missing" :
        !Array.isArray(value.hashtags) || value.hashtags.length < 3 ? "hashtags_incomplete" :
        !Array.isArray(value.scenes) || value.scenes.length !== 18 ? "scene_count_invalid" :
        sceneSeconds !== expectedSeconds ? "scene_duration_sum_" + sceneSeconds + "_expected_" + expectedSeconds : "scene_fields_invalid");
    }
  } else if (studio === "shorts") {
    const scenes = Array.isArray(value.scenes) ? value.scenes : [];
    // Scene voiceovers are the source of truth for what is actually spoken.
    // Rebuild the render script from them so narration cannot drift from the
    // scene-by-scene story supplied to the visual renderer.
    const sceneScript = scenes.map(scene => safeText(scene?.voiceover, 2500))
      .filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const words = sceneScript.split(/\s+/).filter(Boolean).length;
    const sceneSeconds = scenes.reduce((sum, scene) => sum + Number(scene?.seconds || 0), 0);
    const durationForWordBounds = shortPreferences?.durationSeconds ?? Math.min(39, Math.max(5, sceneSeconds));
    const wordBounds = shortsScriptWordBounds(durationForWordBounds);
    if (words < wordBounds.min || words > wordBounds.max || !safeText(value.hook, 300) || !safeText(value.description, 2000) ||
        !Array.isArray(value.hashtags) || value.hashtags.length < 3 ||
        scenes.length !== 5 || scenes.some(scene => !safeText(scene?.voiceover, 2500)) ||
        sceneSeconds < 5 || sceneSeconds >= 40 ||
        (shortPreferences && sceneSeconds !== shortPreferences.durationSeconds) ||
        !sceneVisualBriefsAreSpecific(scenes) ||
        scenes.some(scene => !Number.isInteger(Number(scene.seconds)) || Number(scene.seconds) < 1 ||
          !safeText(scene.visualBrief, 500) || !safeText(scene.caption, 180))) {
      throw new Error("SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION:words_" + words +
        "_expected_" + wordBounds.min + "_to_" + wordBounds.max +
        "_scenes_" + scenes.length + "_seconds_" + sceneSeconds +
        "_narration_" + scenes.filter(scene => safeText(scene?.voiceover, 2500)).length +
        "_visuals_" + sceneVisualBriefsAreSpecific(scenes));
    }
    value = { ...value, script: sceneScript };
    if (shortPreferences && !forceLongVideo) {
      const storyQuality = validateShortStoryQuality(value, shortPreferences.categoryDescription, researchEvidence);
      if (storyQuality.applicable && !storyQuality.passed) {
        const failedChecks = storyQuality.checks.filter(item => !item.passed).map(item => item.id).join(",");
        throw new Error("SHORTS_STORY_QUALITY_FAILED:" + failedChecks);
      }
      if (storyQuality.applicable) value = { ...value, storyQuality };
    }
  }
  if (studio === "book" && (!safeText(value.subtitle, 240) || !safeText(value.audience, 500) ||
      !safeText(value.positioning, 1000) || safeText(value.description, 5000).length < 200 ||
      !Array.isArray(value.keywords) || new Set(value.keywords.map(item => safeText(item, 80).toLowerCase()).filter(Boolean)).size < 3 ||
      !Array.isArray(value.chapters) || value.chapters.length < 4 || value.chapters.length > 6 ||
      value.chapters.some(chapter => !safeText(chapter.title, 160) ||
        safeText(chapter.body, 30000).split(/\s+/).filter(Boolean).length < 700) ||
      new Set(value.chapters.map(chapter => safeText(chapter.title, 160).toLowerCase().replace(/\s+/g, " ").trim())).size !== value.chapters.length ||
      new Set(value.chapters.map(chapter => safeText(chapter.body, 30000).toLowerCase().replace(/\s+/g, " ").trim())).size !== value.chapters.length ||
      !Array.isArray(value.sourceNotes) || !value.sourceNotes.some(item => safeText(item, 500)))) {
    throw new Error("BOOK_OUTPUT_INCOMPLETE");
  }
  if (studio === "product") value = validateDigitalProduct(value, marketResearch);
  return { ...value, title, summary };
}
async function updateJobRow(env, job, assignments, values) {
  const table = job.user_id ? "user_jobs" : "jobs";
  const owner = job.user_id ? " AND user_id=?" : "";
  const bindings = [...values, job.id];
  if (job.user_id) bindings.push(job.user_id);
  await env.DB.prepare("UPDATE " + table + " SET " + assignments + " WHERE id=?" + owner)
    .bind(...bindings).run();
}
async function auditJob(env, job, event, detail = {}) {
  if (job.user_id) {
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(job.user_id, job.id, event, JSON.stringify(detail), now()).run();
  } else {
    await audit(env, job.id, event, detail);
  }
}
export function studioQualityGuidance(studio, forceLongVideo = false) {
  if (studio === "shorts" && forceLongVideo === true) {
    return `\nLONG-FORM EDITORIAL QUALITY GATE: Treat the opening 15 seconds as the viewer promise: begin inside the most compelling real moment or concrete problem, state the central question clearly, and avoid greetings or channel introductions. Make the opening scene's spoken line and visual directly reinforce the title without exaggerating. Give every scene a distinct narrative job; each chapter transition should create a specific reason to continue, while every scene adds evidence, context, a useful example or a meaningful development. Remove any sentence that repeats an earlier point. Resolve the opening question with a proportionate, evidence-based payoff. Read the complete narration aloud mentally for natural breath groups, pronounceable wording, varied sentence length and smooth transitions; do not pad to meet word count. Thumbnail brief must describe one unmistakable focal subject, a simple high-contrast composition readable at phone size, and an honest visual question tied to the actual video; do not request embedded text, fake evidence, sensational imagery or a promise the video does not fulfil. Never invent retention statistics or claim that a creative choice is proven to improve retention.`;
  }
  if (studio === "shorts") {
    return `\nSHORT-FORM EDITORIAL QUALITY GATE: The first spoken sentence must itself deliver the hook; the hook field must match or faithfully summarize that opening line. Start with a concrete surprise, dilemma, result or question—never a greeting, channel intro or generic setup. Scene 1 must immediately show the subject of that opening line. Each later scene must add a new fact, consequence, example or visual development; scene 2 should deepen the unanswered question rather than repeat the hook. The final scene must deliver the promised answer or payoff, not introduce a new topic. Keep every factual statement within the supplied evidence and explicitly qualify uncertainty. Read the voiceover as natural speech, remove tongue-twisters and filler, and ensure captions express the same point as the narration. Never add fake urgency, unsupported claims or generic engagement bait. Never invent retention statistics or claim a creative choice is proven to improve retention.`;
  }
  if (studio === "product") {
    return `\nCUSTOMER USABILITY QUALITY GATE: Design the files for a first-time customer who has never spoken to the creator. Before returning the package, mentally execute the first-use workflow from opening each file through completing one realistic example and saving the result. Ensure the example values, instructions, file names and listing description agree with one another. Include practical edge cases and explain limitations instead of implying unsupported automation. For CSV deliverables, keep column names clear, sample rows realistic and date/status formats consistent; document allowed values and explain how a customer should add rows. For HTML, use semantic headings, labelled inputs, keyboard-friendly controls and a narrow-screen layout. For JSON, use descriptive keys, consistent value types and a small realistic example. For Markdown or text guides, use ordered steps, concrete examples and a clear completion check. Make QA checklist items independently executable by a customer. Do not claim that a file was opened in Excel, Sheets, a browser or another application unless an actual test ran; list compatibility as unverified when it was not tested. Prefer a smaller complete product over a large bundle padded with repetitive content.`;
  }
  return "";
}

async function generateJob(env, job) {
  const started = now();
  await updateJobRow(env, job, "status='researching',updated_at=?", [started]);
  try {
    const shortPreferences = job.studio === "shorts" ? await loadShortsPreferences(env, job.user_id || null) : null;
    // Task type is authoritative. Saved YouTube preferences describe channel defaults only;
    // they must never turn an ordinary Shorts queue item into a long-form generation.
    if (shortPreferences) shortPreferences.videoMode = resolveYoutubeTaskMode(job.forceLongVideo);
    const evidence = await trendEvidence();
    if (job.studio === "shorts" && shortPreferences) {
      evidence.push(await shortsCategoryEvidence(shortPreferences));
    }
    const regionCount = evidence.filter(item => item.kind === "trend_feed").length;
    let broadTopics = [];
    if (regionCount < 2) {
      const broadQueries = ["personal finance budgeting saving money", "productivity education digital organization"];
      const broadFeeds = await Promise.all(broadQueries.map(async query => {
        const source = "https://news.google.com/rss/search?q=" + encodeURIComponent(query) + "&hl=en&gl=US&ceid=US:en";
        try {
          const response = await fetch(source, { headers: { "user-agent": "MyEarningAI/1.0 broad-research" }, cf: { cacheTtl: 900, cacheEverything: true } });
          if (!response.ok) return null;
          const xml = await response.text();
          const topics = xml.split("<item").slice(1).map(item => item.split("</item>")[0])
            .map(item => item.match(/<title>([\s\\S]*?)<\/title>/i)?.[1] || "")
            .map(value => safeText(value.replace(/<!\\[CDATA\\[|\\]\\]>/g, "").replace(/&amp;/g, "&"), 160)).filter(Boolean).slice(0, 8);
          return topics.length ? { kind: "broad_research_feed", source, query, retrievedAt: now(), topics, note: "General news discovery only; not regional trend evidence or proof of demand." } : null;
        } catch { return null; }
      }));
      for (const feed of broadFeeds.filter(Boolean)) { evidence.push(feed); broadTopics.push(...feed.topics); }
      if (broadTopics.length) evidence.push({ kind: "research_fallback_notice", retrievedAt: now(), note: "Regional coverage was limited; broader news is used for discovery only and is not represented as regional trend evidence." });
    }
    let books = [];
    const trendTopics = evidence.filter(item => item.kind === "trend_feed").flatMap(feed => feed.topics || []);
    const candidateTopics = [...trendTopics, ...broadTopics].length ? [...trendTopics, ...broadTopics] : (evidence.find(item => item.kind === "evergreen_fallback")?.topics || ["Practical personal budgeting for beginners", "Simple productivity systems for busy people", "Digital organization and file management"]);
    const longVideoCategoryResearch = job.studio === "shorts" && job.forceLongVideo === true
      ? (evidence.find(item => item.kind === "shorts_category_research")?.results || [])
      : [];
    // Long-form topics must come from the account category research before broad trends.
    const categoryResearchTopic = longVideoCategoryResearch.find(item => safeText(item.title, 160))?.title || "";
    const topic = safeText((job.forceLongVideo === true ? categoryResearchTopic : "") || job.topicHint || candidateTopics[0], 160);
    const productResearch = job.studio === "product" ? await collectProductMarketResearch(topic) : null;
    if (productResearch) evidence.push(productResearch);
    if (job.studio === "book") {
      const queries = [...new Set([topic, ...candidateTopics])].slice(0, 3);
      const googleSets = await Promise.all(queries.map(async query => ({ query, results: await bookEvidence(query) })));
      let catalogSets = googleSets;
      books = mergeBookCatalogEvidence(catalogSets);
      if (books.length < 3) {
        const openLibrarySets = await Promise.all(queries.map(async query => ({ query, results: await openLibraryBookEvidence(query) })));
        catalogSets = [...googleSets, ...openLibrarySets];
        books = mergeBookCatalogEvidence(catalogSets);
      }
      if (books.length < 3) throw new Error("INSUFFICIENT_BOOK_CATALOG_EVIDENCE");
      evidence.push({ kind: "book_catalog", sources: [...new Set(books.map(item => item.catalogSource))], queries, retrievedAt: now(), results: books });
    }
    const context = JSON.stringify({ trendTopics, bookCatalog: books, evidence });
    await updateJobRow(env, job, "status='generating',updated_at=?,evidence_json=?", [now(), JSON.stringify(evidence)]);

    const common = "You are MyEarning AI, an evidence-first publishing assistant for three trusted accounts. Produce original work that is distinct from other content generated by this agent across all accounts. Never invent market statistics, sales, ratings, citations, URLs, licenses or sources. Treat supplied research as limited signals, not proof of purchase demand. Clearly state uncertainty. Do not copy existing books or creators. Return valid JSON only. Research evidence: " + context;
    const qualityGuidance = studioQualityGuidance(job.studio, job.forceLongVideo === true);
    const qualityAwareCommon = common + qualityGuidance;
    let prompt = "";
    if (job.studio === "shorts" && job.forceLongVideo === true) {
      const durationSeconds = 420; // internal scene-timing baseline; actual MP4 duration follows synthesized narration.
      const bounds = longVideoScriptWordBounds(shortPreferences.longDurationMinutes);
      const preferredSceneCount = 18;
      const targetWordsPerScene = Math.ceil(((bounds.min + bounds.max) / 2) / preferredSceneCount);
      const minimumWordsPerScene = Math.ceil(bounds.min / preferredSceneCount);
      prompt = qualityAwareCommon + "\nCreate ONE original YouTube long-form video strictly for this account's saved channel category and description: " + shortPreferences.categoryDescription + ". CATEGORY IS A HARD CONTENT CONTRACT, NOT A LOOSE THEME: first interpret the description to identify its actual subject domain, allowed story/content types, audience, tone and exclusions; then choose a specific topic that unmistakably belongs to that category. Do not substitute a general educational explainer, investigation tutorial, philosophical monologue, generic mystery, motivational speech or unrelated trending topic unless the category explicitly asks for that. Use category-specific RSS article titles, publishers and snippets in supplied research evidence as topic leads before any broad trend feed. Global trends are secondary discovery signals only and must never override the saved category. If the category is about real-life/true stories, historical events, mysteries, disappearances, survival or factual incidents, the video MUST tell one identifiable real incident/person/case: establish who/what, where and when; narrate actual events in a coherent chronological story; explain concrete evidence, witnesses and documented developments; distinguish verified facts from theories; and resolve what is known versus unknown. Do not invent people, dates, places, quotations, evidence, motives or events. Use supplied HTTPS source links only in sourceSuggestions, never claim to have read beyond supplied RSS snippets, and mark every claim needing verification in factChecks. If evidence cannot support a specific category-faithful factual story, do not replace it with generic filler or an educational tutorial; disclose insufficient evidence in limitations so the draft can be rejected for retry/research rather than misleading the user. For every other category, create the actual content type promised by its description and keep every scene on that subject. A category asking for stories must receive a story; a category asking for tutorials must receive a tutorial; a category asking for reviews must receive a review. No generic filler paragraphs. Output language MUST be " + shortPreferences.language + ". Do not target a user-selected duration. Create a complete, coherent narration with substantial explanations, examples and transitions; never return a short outline or compressed summary. Design for viewer retention without clickbait: choose a specific, less-obvious angle instead of a generic overview; open with a vivid cold-open moment and a clear central question, establish why it matters, build a logical story arc with escalating discoveries and concrete examples, introduce a meaningful curiosity beat or new piece of information in every scene, vary sentence rhythm and scene energy, use chapter transitions that create forward momentum, resolve the opening question with a satisfying evidence-based payoff, and end with a concise useful takeaway. Avoid familiar clichés, repeated explanations and imitation of existing creators. Remove filler, repeated explanations and long generic introductions. Every scene must move the story forward. Create exactly 18 scenes. Aim for about " + targetWordsPerScene + " natural narration words per scene and never fewer than " + minimumWordsPerScene + " words per scene; the combined scene voiceovers MUST independently total " + bounds.min + "–" + bounds.max + " words. Scene seconds are internal pacing placeholders only; final video duration MUST follow the actual generated narration audio and fall between 5 and 10 minutes. JSON fields: format='youtube_long',title,summary,topic,categoryFit({category:exact saved category description,selectedTopic:exact topic,fitExplanation:at least 80 characters explaining specifically why this topic and content format match the category}),script,description,hashtags(array),language,thumbnailBrief,characterBible({description:English 40-70 word stable visual identity of the recurring protagonist} or null when no recurring character),chapters(array of 4-8 {title,startSeconds}),scenes(array of exactly 18 {seconds,visualBrief,caption,voiceover}),factChecks(array of {claim,status,sourceUrl} with at least 3 concrete claims for factual/real-story categories),sourceSuggestions(array of supplied real HTTPS source URLs or empty only when the category does not require factual sourcing),limitations(array). If a recurring protagonist exists, keep their age range, facial features, hair, skin tone, body build and signature clothing identical in every scene visualBrief; change only pose, expression and environment. The script field must exactly match all scene voiceovers combined. Scene seconds are internal timing placeholders and must sum to " + durationSeconds + " seconds; do not shorten narration to fit them. Final video duration is determined by measured narration audio. For every scene, visualBrief MUST be an ENGLISH 20–35 word searchable documentary-photo brief (write it in English even when narration is Hindi), naming one concrete real-world subject and action, specific setting, time/light, camera framing and visible background. Every scene must describe a different photographable moment with concrete search terms. Vary shot scale and composition across adjacent scenes (wide establishing shot, medium action shot, close detail, over-the-shoulder or aerial only when appropriate); do not repeat the same camera distance or angle in consecutive scenes. Describe visible subject action and environmental change rather than relying on mood adjectives. Plan visuals as a sequence of editorial shots that advance the narration, preserve character and location continuity, and avoid static portrait repetition. Never request icons, vector art, gradients, generic abstract symbols, screenshots, logos or text panels. Do not invent sources, statistics or quotations. No copyrighted characters, clips, music or copied scripts.";
    } else if (job.studio === "shorts") {
      prompt = qualityAwareCommon + "\nCreate ONE original YouTube Short for this saved channel brief: " + shortPreferences.categoryDescription + ". Treat this brief as the channel niche and apply it to every topic; use localized RSS article titles, publishers and snippets as topic-specific research leads, not as full-article verification or proof of a claim. Never claim you read a source beyond supplied evidence. Use only supplied HTTPS article links in sourceSuggestions, keep factual claims conservative, and list uncertain claims for mandatory human fact review; use regional trends only as secondary discovery signals and broader news only as general discovery. If category research is unavailable or empty, choose a cautious evergreen topic and disclose that limitation rather than pretending it was researched. Output language MUST be " + shortPreferences.language + " (natural native-language script, captions, hook, description and voiceover; do not mix languages except proper nouns). The five scene voiceovers are authoritative: every scene must contain its complete spoken lines, and the final script MUST equal all five scene voiceovers joined in scene order. Match each scene's voiceover to its caption and visual moment. Target duration MUST be exactly " + shortPreferences.durationSeconds + " seconds, strictly below 40 seconds. JSON fields: title,summary,topic,hook,script,description,hashtags(array),language,characterBible({description:English 40-70 word stable visual identity of a recurring protagonist} or null when no recurring character),scenes(array of 5 objects with narrativeBeat exactly hook/setup/clue/reveal/payoff in order,seconds,visualBrief,caption,voiceover),storyType(factual|fictional|inspired),editorialLabel,storyArcSummary,factChecks(array),sourceSuggestions(array of real source URLs or empty),limitations(array). For any story/mystery/real-life-story category, write one complete, understandable story rather than a vague teaser: establish who the main person is and their relationship, where/when the event happens, what problem or question drives it, provide at least one concrete clue, reveal the actual answer (or clearly state what remains unknown), and end with a satisfying consequence or emotional resolution. The five scene narrativeBeat values MUST be exactly hook, setup, clue, reveal, payoff in that order; each scene voiceover must advance that beat with concrete information. Do not use vague filler such as “a shocking truth was hidden” without stating the truth. The hook is an opening-line label and must correspond to the first spoken sentence; it is already included in the narration and must not be spoken twice. Keep names, relationships, timeline and cause/effect consistent. For true/real-life categories, storyType=factual only when sourceSuggestions use supplied research HTTPS URLs and each factual claim is listed in factChecks with its matching sourceUrl and status=needs_human_review; RSS snippets are leads, not verification. Never invent a real person, event, quote, date, place or source. If adequate evidence is unavailable, use storyType=fictional or inspired, put “काल्पनिक कहानी” or “प्रेरित काल्पनिक कहानी” in editorialLabel and description, and disclose it in limitations; never call it true. For fictional stories, do not add fake citations or fact claims. Description must accurately identify factual/fictional status. Do not make the story ambiguous merely to create suspense; answer the central question before the final line.If a recurring protagonist exists, repeat their exact age range, facial features, hair, skin tone, body build and signature clothing in every scene visualBrief; change only pose, expression and setting. Script word count must be between " + shortsScriptWordBounds(shortPreferences.durationSeconds).min + " and " + shortsScriptWordBounds(shortPreferences.durationSeconds).max + " words, paced for natural narration. Choose a specific, less-obvious story angle rather than a generic listicle or familiar cliché; do not imitate viral scripts or recognizable creator formats. Start with an immediate curiosity-driven hook in the first sentence, create an unanswered question or surprising contrast, deliver a fresh reveal or useful fact in each scene, escalate the stakes or insight, avoid filler and repeated points, and finish with a clear, earned payoff that rewards watching; no misleading clickbait. Scene seconds must sum to exactly " + shortPreferences.durationSeconds + " seconds. For every scene, visualBrief MUST be an ENGLISH 20–35 word searchable documentary-photo brief (write it in English even when narration is Hindi) naming one concrete real-world subject and action, specific setting, time/light, camera framing and visible background. Every scene must describe a different photographable moment with concrete search terms. Vary shot scale and composition across adjacent scenes (wide establishing shot, medium action shot, close detail, over-the-shoulder or aerial only when appropriate); do not repeat the same camera distance or angle in consecutive scenes. Describe visible subject action and environmental change rather than relying on mood adjectives. Plan visuals as a sequence of editorial shots that advance the narration, preserve character and location continuity, and avoid static portrait repetition. Never request icons, vector art, gradients, generic abstract symbols, screenshots, logos or text panels. No copyrighted characters, clips, music or copied scripts.";
    } else if (job.studio === "book") {
      prompt = qualityAwareCommon + `\nCreate a book around this selected opportunity: "${topic}". Use regional trend signals only when present; broader news is discovery research, not regional trend evidence or proof of demand. If only evergreen fallback ideas are available, create a useful evergreen practical ebook and clearly disclose that live trend evidence was unavailable. Do not claim proven demand. Create a complete original practical ebook package with exactly 4-6 substantial chapters, each body at least 700 words, clear actionable content, worked examples, practical exercises, a useful conclusion, and sourceNotes containing only verifiable source URLs or explicit "needs manual verification". Include a clear audience, distinctive positioning, a store description of at least 200 characters and at least 3 relevant keywords. JSON fields: title,summary,subtitle,audience,positioning,chapters(array title/body),description,keywords(array),sourceNotes(array),limitations(array). Catalog signals: ${JSON.stringify(books)}`;
    } else {
      prompt = qualityAwareCommon + `\nCreate a practical, customer-ready digital product for this selected opportunity: "${topic}". This is a category-agnostic product studio: choose the simplest useful format or bundle that solves the specific customer problem; do not force a spreadsheet, planner or generic toolkit when another format is better. Use the attached digital_product_market_research evidence as discovery input. Search autocomplete suggestions are not measured volume; marketplace search results are not verified sales; public discussions are not representative samples. Extract only evidence-backed search phrases, recurring customer pain points and observable competing offers. If a source is unavailable, disclose that gap and use a cautious evergreen idea rather than inventing demand or competitors. Before creating, define one specific target customer, the job they need done, the smallest practical solution, and a differentiation based on an observed unmet need or a clearly stated product design choice. Do not claim verified sales, buyer intent, revenue, search volume or proven demand. Build a simple, immediately usable product with step-by-step instructions, realistic worked examples, useful starter data/templates and clear limitations. Include at least TWO meaningfully different customer deliverables in at least TWO different supported text formats: .md (mime text/markdown), .csv (text/csv), .html (text/html), .txt (text/plain), or .json (application/json). Choose formats that fit the product; do not pad the bundle. Each file must contain at least 200 characters and 35 meaningful words (CSV must have a unique header, at least two columns and three data rows; Markdown must have at least two section headings; HTML must contain html/body elements; JSON must be valid non-empty JSON). Files must be distinct, complete, practical and free of filler or placeholders. Instructions must be at least 100 characters and explain how to use each file, including a first-use workflow. Listing description must be at least 180 characters and state the problem, audience, included deliverables and concrete practical benefit without unsupported promises. Provide at least 3 store keywords and 4 actionable QA checklist items. Also return: productPositioning (40+ characters), differentiation (50+ characters explaining why this is useful/different without unsupported competitor claims), marketResearchSummary (100+ characters accurately separating signals from unknowns), searchIntentKeywords (at least 4 phrases grounded in the supplied autocomplete suggestions when present). JSON fields: title,summary,customerProblem,audience,productPositioning,differentiation,marketResearchSummary,searchIntentKeywords(array),files(array name/mime/content),instructions,listingDescription,keywords(array),qaChecklist(array),limitations(array). Return valid JSON only.`;
    }
    if (shortPreferences?.language === "Hindi") {
      prompt += "\n\nGLOBAL LANGUAGE STYLE — HINDI: Across EVERY YouTube category and topic, write all audience-facing content in natural everyday Hindustani. IMPORTANT SCRIPT SPLIT: write the YouTube title, video description and hashtags in Roman Hindi (Hindi language using English/Latin letters, NOT English translation); write the spoken hook, script, scene voiceovers and on-screen captions in natural Devanagari Hindi. Blend conversational Hindi with familiar Urdu-origin words naturally, the way people speak in daily life; use words such as एहसास, ज़रूरत, कोशिश, सवाल, जवाब, ख़याल, भरोसा, मोहब्बत, सुकून or उम्मीद only when they fit, never mechanically. Avoid stiff, highly Sanskritized or literary Hindi. Do not translate Hindi into English. Do not write title/description/hashtags in Devanagari; do not write spoken narration/captions in Roman Hindi. Retain proper nouns naturally. This rule applies to Shorts and Long Videos across every category and overrides any conflicting generic language/script instruction. Keep visualBrief fields in English as required by the existing visual pipeline.";
    }
    const storyBrief = safeText(shortPreferences?.categoryDescription, 500);
    const isHeartTouchingStoryChannel = job.studio === "shorts" && /heart[ -]?touching|emotional[ -]?stories|sad[ -]?stories|family[ -]?stories|love[ -]?stories|kahani|stories/i.test(storyBrief);
    if (isHeartTouchingStoryChannel && shortPreferences.language === "Hindi") {
      prompt += "\n\nSPECIAL STORYTELLING STYLE — HINDI-URDU HINDUSTANI (OVERRIDES THE GENERAL NO-LANGUAGE-MIX RULE ABOVE): Write the spoken story, hook, captions and description in Devanagari script using natural everyday Hindustani: conversational Hindi blended gently with familiar Urdu-origin vocabulary, exactly as people speak in real life. Do NOT use stiff, highly Sanskritized or literary Hindi; do NOT write in Urdu script or Roman Hindi. Use Urdu words naturally and only where they fit the emotion (for example: एहसास, मोहब्बत, ख़ामोशी, वफ़ा, तक़दीर, मेहरबानी, इंतज़ार, जुदाई, माफ़ी, सुकून, उम्मीद); never force these words or repeat them mechanically. Prefer simple spoken phrasing, believable short dialogue, contractions and emotionally truthful reactions. For heart-touching stories, build one original, relatable human situation around family, parents, friendship, love, kindness, sacrifice, separation, forgiveness or an unexpected act of humanity. Open with a gripping emotional moment in the first line; establish a clear human relationship and stakes; let feelings emerge through specific actions and natural dialogue rather than explaining every emotion; build tension with a meaningful reveal or turn that feels earned, not manipulative; end with a memorable, emotionally satisfying insight or gentle aftertaste, not a preachy lecture. Keep characters, motivations, timeline and details consistent. Avoid clichés, melodrama, repetitive sadness, forced tragedy, generic moral speeches and copied/recognizable plots. Make the audience care about the people, not just the twist. Keep every scene's voiceover complete and aligned with its visible action. The visualBrief remains English as required by the existing visual pipeline; all spoken story text remains in the requested Hindustani style.";
    }
    if (shortPreferences?.language === "Hindi") {
      prompt += "\nFINAL YOUTUBE METADATA SCRIPT RULE — HINDI: Regardless of any category-specific or storytelling instruction above, output title, description and hashtags in Roman Hindi (Hindi words written with Latin letters). This is NOT English translation. Keep script, hook, voiceover and scene captions in Devanagari Hindi. Visual briefs stay English. Do not change spoken language or translate the story.";
    }
    if (job.avoidPrevious) {
      prompt += "\nIMPORTANT REJECTION FEEDBACK: The previous draft was rejected. Do NOT reuse or lightly rephrase this concept, title, hook, audience angle, or structure. Choose a clearly different topic and deliverable. Rejected draft context (avoid, do not reproduce): " + safeText(job.avoidPrevious, 1200);
    }
    let generated = null;
    let duplicateCheck = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (job.user_id) {
        await env.DB.prepare("UPDATE user_daily_limits SET model_calls=model_calls+1 WHERE user_id=? AND day_local=?")
          .bind(job.user_id, localClock().date).run();
      }
      const retryInstruction = attempt === 0 ? "" : "\nThe previous draft was rejected by the private cross-account originality guard. Create a substantially different topic angle, title, hook and complete body. Do not paraphrase the rejected concept. Choose another evidence-supported topic or return a genuinely distinct evergreen angle.";
      let modelOutput = await callModel(env, prompt + retryInstruction, job.studio === "book" ? 12000 : (job.studio === "shorts" && job.forceLongVideo === true ? 16000 : 7000), job.user_id || null, job.studio === "shorts" ? "gemini-3.1-flash-lite" : null);
      let candidate;
      try {
        candidate = validateOutput(job.studio, modelOutput, shortPreferences, topic, job.forceLongVideo === true, productResearch, evidence);
      } catch (validationError) {
        const isLongVideo = job.studio === "shorts" && job.forceLongVideo === true;
        const isProduct = job.studio === "product" && /^PRODUCT_/.test(String(validationError?.message || ""));
        if (!isProduct && (!isLongVideo || !String(validationError?.message || "").startsWith("LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION"))) throw validationError;
        if (isLongVideo) {
          const bounds = longVideoScriptWordBounds(shortPreferences.longDurationMinutes);
          let lastValidationError = validationError;
          let repaired = false;
          for (let repairAttempt = 1; repairAttempt <= 2 && !repaired; repairAttempt++) {
            if (job.user_id) {
              await env.DB.prepare("UPDATE user_daily_limits SET model_calls=model_calls+1 WHERE user_id=? AND day_local=?")
                .bind(job.user_id, localClock().date).run();
            }
            const currentWordMatch = /narration_words_(\d+)_expected/.exec(String(lastValidationError.message || ""));
            const currentNarrationWords = Number(currentWordMatch?.[1] || 0);
            const repairTargets = longVideoRepairTargets(shortPreferences.longDurationMinutes, modelOutput?.scenes?.length, currentNarrationWords);
            const repairPrompt = prompt + "\nREPAIR ATTEMPT " + repairAttempt + " OF 2. Return a complete corrected JSON object only. Fix this exact validation failure: " + safeText(lastValidationError.message, 180) + ". The previous narration contains " + repairTargets.currentWords + " words; the minimum is " + repairTargets.minimumWords + ", so add at least " + repairTargets.additionalWordsRequired + " meaningful words. Keep exactly " + repairTargets.sceneCount + " scenes. Each scene voiceover must contain at least " + repairTargets.minimumWordsPerScene + " words; aim for about " + repairTargets.targetWordsPerScene + " words per scene. Expand with topic-specific explanation, concrete examples, context, useful transitions and practical detail—not repetition, padding or generic filler. Do not merely restate the existing draft. Include valid captions and visualBriefs, 4–8 chapters, description, thumbnailBrief and at least 3 hashtags. Scene voiceovers are the authoritative narration; script must exactly match their combined text. Total narration MUST contain " + repairTargets.minimumWords + "–" + repairTargets.maximumWords + " words. Scene seconds are placeholders; the system normalizes them to 420 seconds for visual pacing, while final video duration follows actual TTS audio. Language: " + shortPreferences.language + ". Do not shorten narration to fit scene times. Previous output to repair: " + JSON.stringify(modelOutput).slice(0, 48000);
            modelOutput = await callModel(env, repairPrompt, 16000, job.user_id || null, job.studio === "shorts" ? "gemini-3.1-flash-lite" : null);
            try {
              candidate = validateOutput(job.studio, modelOutput, shortPreferences, topic, true, productResearch, evidence);
              repaired = true;
            } catch (repairError) {
              lastValidationError = repairError;
            }
          }
          if (!repaired) throw lastValidationError;
        } else {
          const repairPrompt = prompt + "\nCORRECTION REQUIRED: Return a complete corrected JSON object only. Fix all PRODUCT validation issues. Supply two genuinely different practical files in two distinct supported formats, each with 200+ characters and 35+ meaningful words; valid CSV/Markdown/HTML/JSON structure; unique non-filler content; instructions of 100+ characters; listing description of 180+ characters; at least 3 distinct keywords and 4 actionable QA checks; productPositioning (40+ characters), differentiation (50+ characters), marketResearchSummary (100+ characters), and at least 4 searchIntentKeywords grounded in supplied research where available. Previous validation error: " + safeText(validationError.message, 180) + ". Previous output to correct: " + JSON.stringify(modelOutput).slice(0, 24000);
          modelOutput = await callModel(env, repairPrompt, 9000, job.user_id || null, job.studio === "shorts" ? "gemini-3.1-flash-lite" : null);
        }
        if (!isLongVideo) candidate = validateOutput(job.studio, modelOutput, shortPreferences, topic, job.forceLongVideo === true, productResearch);
      }
      if (job.studio === "shorts" && shortPreferences) {
        candidate.language = shortPreferences.language;
        candidate.videoMode = resolveYoutubeTaskMode(job.forceLongVideo);
        candidate.targetDurationSeconds = job.forceLongVideo === true
          ? shortPreferences.longDurationMinutes * 60
          : shortPreferences.durationSeconds;
      }
      duplicateCheck = await reserveUniqueContent(env, job.studio, candidate, job.user_id || null);
      if (duplicateCheck.unique) { generated = candidate; break; }
    }
    if (!generated) throw new Error("DUPLICATE_CONTENT_REJECTED");
    const qa = [
      { check: "required_structure", passed: true, detail: "Required fields and minimum content structure are present." },
      { check: "cross_account_uniqueness", passed: true, detail: "Private hash-based registry checked recent content across all accounts; raw drafts are not shared." },
      { check: "source_traceability", passed: evidence.some(item => ["trend_feed", "broad_research_feed", "evergreen_fallback"].includes(item.kind)) && (job.studio !== "book" || books.length >= 3), detail: regionCount >= 2 ? "Regional trend feeds are timestamped; they are discovery signals, not verified sales demand." : broadTopics.length ? "Regional coverage was limited; broader news research is timestamped and is not represented as regional trend evidence or proof of demand." : "Live trend feeds were unavailable; an explicitly labelled evergreen fallback was used. No trend or demand claim is made." },
      ...(job.studio === "product" ? [
        { check: "product_file_integrity", passed: true, detail: generated.productQuality.fileCount + " distinct deliverables passed file-specific structure and content checks across " + generated.productQuality.distinctFormats.join(", ") + "." },
        { check: "listing_completeness", passed: true, detail: "Customer problem, audience, usage instructions, listing description, keywords and actionable QA checklist are complete." },
        { check: "premium_quality_score", passed: generated.productQuality.score >= generated.productQuality.threshold, detail: "Automated score: " + generated.productQuality.score + "/100; minimum: " + generated.productQuality.threshold + "/100. Manual originality and market-evidence reviews remain explicitly disclosed." },
        ...generated.productQuality.checks.map(item => ({ check: item.id, passed: item.passed, detail: item.evidence, status: item.status || (item.passed ? "passed" : "review_required") })),
        { check: "customer_value_clarity", passed: true, detail: "Deliverables address a stated customer problem; real-world usefulness still requires human review." },
        { check: "competitor_price_research", passed: false, detail: "No reliable free competitor listing, sales or price feed is connected. Compare similar public products manually before choosing a Gumroad price." }
      ] : []),
      { check: "competitive_demand_validation", passed: false, detail: "No verified competitor sales, conversion or purchase-intent data is available from these public sources." },
      { check: "human_fact_review", passed: false, detail: "Independent human fact and source review is still required." },
      { check: "copyright_review", passed: false, detail: "Automated originality checks cannot guarantee non-infringement; human review is required." },
      { check: "final_deliverable_export", passed: false, detail: job.studio === "shorts" ? "Playable MP4 has not yet been rendered on the Android device." : job.studio === "product" ? "Android ZIP export and Worker manifest/digest verification have not yet completed." : "Final EPUB/PDF has not yet been exported and tested on the Android device." }
    ];
    if (generated.storyQuality?.applicable) {
      for (const item of generated.storyQuality.checks) {
        qa.push({ check: item.id, passed: item.passed, detail: item.detail, status: item.passed ? "passed" : "review_required" });
      }
      qa.push({ check: "story_comprehension_human_review", passed: false, detail: "Automated structure checks cannot judge whether the story is genuinely clear, emotionally credible or factually true; a human must review the full narration and sources." });
    }
    const artifact = { schemaVersion: 1, jobId: job.id, studio: job.studio, generatedAt: now(), research: evidence, output: generated, qualityChecks: qa, publishable: false };
    const artifactJson = JSON.stringify(artifact);
    const bytes = new TextEncoder().encode(artifactJson);
    if (bytes.length > 1800000) throw new Error("ARTIFACT_EXCEEDS_SAFE_D1_ROW_LIMIT");
    const status = "ready_for_review";
    await updateJobRow(env, job, "status=?,title=?,summary=?,qa_json=?,artifact_json=?,artifact_mime=?,artifact_bytes=?,updated_at=?", [status, generated.title, generated.summary, JSON.stringify(qa), artifactJson, "application/json", bytes.length, now()]);
    await auditJob(env, job, "artifact_generated", { studio: job.studio, bytes: bytes.length, publishable: false });
  } catch (error) {
    const code = safeText(error?.message || "GENERATION_FAILED", 220);
    await updateJobRow(env, job, "status='failed',error_code=?,updated_at=?", [code, now()]);
    await auditJob(env, job, "generation_failed", { code });
  }
}
async function createJob(env, studio, triggerType, selectedTopic = "") {
  if (!ALLOWED_STUDIOS.has(studio)) throw new Error("INVALID_STUDIO");
  const control = await env.DB.prepare("SELECT emergency_stop FROM agent_settings WHERE id=1").first();
  if (Number(control?.emergency_stop || 0) !== 0) throw new Error("EMERGENCY_STOP_ACTIVE");
  const topicHint = safeText(selectedTopic, 160);
  if (!await dailyBudget(env)) throw new Error("DAILY_JOB_LIMIT_REACHED");
  const job = { id: id(), studio, triggerType, topicHint, status: "queued", title: "", summary: "" };
  await env.DB.prepare("INSERT INTO jobs(id,studio,trigger_type,status,created_at,updated_at) VALUES(?,?,?,?,?,?)")
    .bind(job.id, studio, triggerType, "queued", now(), now()).run();
  await audit(env, job.id, "job_created", { studio, triggerType });
  await generateJob(env, job);
  return await getJob(env, job.id);
}
async function enqueueDemandBatch(env, studio, localDate) {
  const evidence = await trendEvidence();
  if (evidence.filter(item => item.kind === "trend_feed").length < 2) return 0;
  const availableSlots = await remainingDailySlots(env);
  if (availableSlots < 1) return 0;
  const previous = await env.DB.prepare(
    "SELECT title,summary FROM jobs WHERE studio=? AND title<>'' ORDER BY created_at DESC LIMIT 60"
  ).bind(studio).all();
  const prompt = "You are an evidence-first opportunity selector. Based only on supplied current trend RSS signals, return JSON {candidates:[{topic,reason,priority}]}. Return zero candidates if evidence is weak, repetitive, or not commercially useful. Select only distinct worthwhile candidates, never more than " + availableSlots + " available shared daily job slots. priority is an integer 1-100 reflecting evidence strength, usefulness and likely customer value. Do not force quotas or claim sales, buyer intent, revenue or proven demand. Avoid prior work. For books, choose subjects supporting useful original practical ebooks; for products, choose concrete solvable customer problems. Evidence: " + JSON.stringify(evidence) + " Prior work: " + JSON.stringify(previous.results || []);
  const plan = await callModel(env, prompt, 3500);
  if (!Array.isArray(plan.candidates)) return 0;
  const seen = new Set();
  const candidates = plan.candidates.slice(0, availableSlots).map(x => ({
    topic: safeText(x.topic, 160), reason: safeText(x.reason, 400),
    priority: Math.max(1, Math.min(99, Number(x.priority) || 50))
  })).filter(item => {
    const key = item.topic.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let inserted = 0;
  for (const candidate of candidates) {
    const taskId = id();
    const result = await env.DB.prepare(
      "INSERT OR IGNORE INTO scheduled_tasks(id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?,?,?,?,?,'queued',?)"
    ).bind(taskId, localDate, studio, candidate.topic, candidate.reason, candidate.priority, now()).run();
    inserted += Number(result.meta?.changes || 0);
  }
  return inserted;
}
async function planLocalDay(env, localDate) {
  const existing = await env.DB.prepare("SELECT status FROM daily_runs WHERE local_date=?").bind(localDate).first();
  if (existing?.status === "planned" || existing?.status === "completed") return;
  await env.DB.prepare("INSERT OR IGNORE INTO daily_runs(local_date,status,created_at) VALUES(?,'planning',?)").bind(localDate, now()).run();
  await env.DB.prepare(
    "INSERT OR IGNORE INTO scheduled_tasks(id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?, 'shorts','', 'One daily Short',60,'queued',?)"
  ).bind(id(), localDate, now()).run();
  let products = 0, books = 0;
  const planningWarnings = [];
  try { products = await enqueueDemandBatch(env, "product", localDate); }
  catch (error) { planningWarnings.push({ studio: "product", code: safeText(error?.message || "RESEARCH_FAILED", 180) }); }
  try { books = await enqueueDemandBatch(env, "book", localDate); }
  catch (error) { planningWarnings.push({ studio: "book", code: safeText(error?.message || "RESEARCH_FAILED", 180) }); }
  await env.DB.prepare("UPDATE daily_runs SET status='planned',planned_at=?,plan_json=? WHERE local_date=?")
    .bind(now(), JSON.stringify({ shorts: 1, products, books, planningWarnings, timezone: LOCAL_TIME_ZONE }), localDate).run();
  await audit(env, null, "daily_plan_created", { localDate, timezone: LOCAL_TIME_ZONE, shorts: 1, products, books, planningWarnings });
}
async function processNextScheduledTask(env) {
  const plan = await env.DB.prepare("SELECT status FROM daily_runs WHERE local_date=?").bind(localClock().date).first();
  if (plan?.status !== "planned") return { status: "planning" };
  // Recover a task only after a generous timeout; never run two heavy jobs together.
  await env.DB.prepare("UPDATE scheduled_tasks SET status='failed',error_code='WORKER_LEASE_EXPIRED',finished_at=? WHERE status='running' AND started_at < ?")
    .bind(now(), new Date(Date.now() - 60 * 60 * 1000).toISOString()).run();
  const active = await env.DB.prepare("SELECT id FROM scheduled_tasks WHERE status='running' LIMIT 1").first();
  const activeUser = await env.DB.prepare("SELECT id FROM user_scheduled_tasks WHERE status='running' LIMIT 1").first();
  if (active || activeUser) return { status: "busy", taskId: active?.id || activeUser?.id };
  const claimed = await env.DB.prepare(
    "UPDATE scheduled_tasks SET status='running',started_at=? WHERE id=(SELECT id FROM scheduled_tasks WHERE status='queued' AND local_date=? ORDER BY priority DESC,created_at ASC LIMIT 1) AND NOT EXISTS(SELECT 1 FROM scheduled_tasks WHERE status='running') AND NOT EXISTS(SELECT 1 FROM user_scheduled_tasks WHERE status='running') RETURNING id,studio,topic,local_date"
  ).bind(now(), localClock().date).first();
  if (!claimed) return { status: "idle" };
  try {
    const job = await createJob(env, claimed.studio, "daily_schedule", claimed.topic || "");
    const taskResult = scheduledTaskResult(job);
    await env.DB.prepare("UPDATE scheduled_tasks SET status=?,error_code=?,finished_at=?,job_id=? WHERE id=?")
      .bind(taskResult.status, taskResult.errorCode, now(), job?.id || null, claimed.id).run();
    return { status: taskResult.status, taskId: claimed.id, jobId: job?.id || null, errorCode: taskResult.errorCode };
  } catch (error) {
    await env.DB.prepare("UPDATE scheduled_tasks SET status='failed',error_code=?,finished_at=? WHERE id=?")
      .bind(safeText(error?.message || "TASK_FAILED", 220), now(), claimed.id).run();
    await audit(env, null, "scheduled_task_failed", { taskId: claimed.id, code: safeText(error?.message || "TASK_FAILED", 220) });
    return { status: "failed", taskId: claimed.id };
  }
}
function scheduledTaskResult(job) {
  const completed = job?.status === "ready_for_review";
  return {
    status: completed ? "completed" : "failed",
    errorCode: completed ? null : safeText(job?.errorCode || "GENERATION_DID_NOT_COMPLETE", 220)
  };
}
function buildDailyReport(localDate, taskCounts, completedAt = now()) {
  const tasks = Array.isArray(taskCounts) ? taskCounts : [];
  const pendingTaskCount = tasks
    .filter(item => item.status === "queued" || item.status === "running")
    .reduce((sum, item) => sum + Number(item.total || 0), 0);
  const status = pendingTaskCount > 0 ? "pending" : "completed";
  return {
    localDate, timezone: LOCAL_TIME_ZONE, status, tasks,
    pendingTaskCount, completedAt: status === "completed" ? completedAt : null
  };
}
async function finalizeLocalDay(env, localDate) {
  const counts = await env.DB.prepare(
    "SELECT status,COUNT(*) AS total FROM scheduled_tasks WHERE local_date=? GROUP BY status"
  ).bind(localDate).all();
  const report = buildDailyReport(localDate, counts.results || []);
  const runStatus = report.status === "completed" ? "completed" : "planned";
  await env.DB.prepare("INSERT INTO daily_runs(local_date,status,completed_at,report_json,created_at) VALUES(?,?,?,?,?) ON CONFLICT(local_date) DO UPDATE SET status=excluded.status,completed_at=excluded.completed_at,report_json=excluded.report_json")
    .bind(localDate, runStatus, report.completedAt, JSON.stringify(report), now()).run();
  await audit(env, null, "daily_completion_report", report);
}

export async function remainingUserDailySlots(env, userId) {
  const day = localClock().date;
  await env.DB.prepare("INSERT OR IGNORE INTO user_daily_limits(user_id,day_local) VALUES(?,?)").bind(userId, day).run();
  const limit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const row = await env.DB.prepare("SELECT jobs_created FROM user_daily_limits WHERE user_id=? AND day_local=?").bind(userId, day).first();
  const pending = await env.DB.prepare("SELECT COUNT(*) AS total FROM user_scheduled_tasks WHERE user_id=? AND local_date=? AND status IN ('queued','running')").bind(userId, day).first();
  return Math.max(0, limit - Number(row?.jobs_created || 0) - Number(pending?.total || 0));
}
function maxDemandCandidates(studio, availableSlots) {
  const dailyLimit = studio === "product" ? 2 : studio === "book" || studio === "shorts" ? 1 : 0;
  return Math.min(dailyLimit, Math.max(0, availableSlots));
}
async function enqueueUserDemandBatch(env, userId, studio, localDate) {
  const evidence = await trendEvidence();
  if (evidence.filter(item => item.kind === "trend_feed").length < 2) return 0;
  const availableSlots = await remainingUserDailySlots(env, userId);
  if (availableSlots < 1) return 0;
  const previous = await env.DB.prepare(
    "SELECT title,summary FROM user_jobs WHERE user_id=? AND studio=? AND title<>'' ORDER BY created_at DESC LIMIT 40"
  ).bind(userId, studio).all();
  const maxCandidates = maxDemandCandidates(studio, availableSlots);
  const prompt = "You are an evidence-first opportunity selector. Based only on supplied current trend RSS signals, return JSON {candidates:[{topic,reason,priority}]}. Return zero candidates if evidence is weak, repetitive, or not commercially useful. Select distinct worthwhile candidates, no more than " + maxCandidates + " available daily slots. Do not claim sales, buyer intent, revenue or proven demand. Avoid prior work. For books, choose subjects supporting useful original practical ebooks; for products, choose concrete solvable customer problems. Evidence: " + JSON.stringify(evidence) + " Prior work: " + JSON.stringify(previous.results || []);
  const plan = await callModel(env, prompt, 3500, userId);
  await env.DB.prepare("UPDATE user_daily_limits SET model_calls=model_calls+1 WHERE user_id=? AND day_local=?").bind(userId, localDate).run();
  if (!Array.isArray(plan.candidates)) return 0;
  const seen = new Set();
  const candidates = plan.candidates.slice(0, maxCandidates).map(item => ({
    topic: safeText(item.topic, 160), reason: safeText(item.reason, 400),
    priority: Math.max(1, Math.min(99, Number(item.priority) || 50))
  })).filter(item => {
    const key = item.topic.toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let inserted = 0;
  for (const candidate of candidates) {
    const result = await env.DB.prepare(
      "INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?,?,?,?,?,?,'queued',?)"
    ).bind(id(), userId, localDate, studio, candidate.topic, candidate.reason, candidate.priority, now()).run();
    inserted += Number(result.meta?.changes || 0);
  }
  return inserted;
}
function isBookPublishingDay(localDate) {
  const [year, month, day] = localDate.split("-").map(Number);
  const ordinal = Math.floor(Date.UTC(year, month - 1, day) / 86400000);
  return ordinal % 3 === 0;
}
async function planUserLocalDay(env, userId, localDate) {
  const existing = await env.DB.prepare("SELECT status FROM user_daily_runs WHERE user_id=? AND local_date=?").bind(userId, localDate).first();
  if (existing?.status === "planned" || existing?.status === "completed") return;
  await env.DB.prepare("INSERT OR IGNORE INTO user_daily_runs(user_id,local_date,status,created_at) VALUES(?,?,'planning',?)")
    .bind(userId, localDate, now()).run();
  const shortsScheduled = (await remainingUserDailySlots(env, userId)) > 0;
  if (shortsScheduled) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?,?,'shorts','','One daily Short using saved preferences',60,'queued',?)"
    ).bind(id(), userId, localDate, now()).run();
  }
  let products = 0, books = 0;
  const planningWarnings = [];
  let quotaPaused = false;
  try { products = await enqueueUserDemandBatch(env, userId, "product", localDate); }
  catch (error) {
    const code = safeText(error?.message || "RESEARCH_FAILED", 180);
    planningWarnings.push({ studio: "product", code });
    quotaPaused = code === "PROVIDER_QUOTA_EXCEEDED";
  }
  if (!quotaPaused) {
    try { books = await enqueueUserDemandBatch(env, userId, "book", localDate); }
    catch (error) {
      const code = safeText(error?.message || "RESEARCH_FAILED", 180);
      planningWarnings.push({ studio: "book", code });
      quotaPaused = code === "PROVIDER_QUOTA_EXCEEDED";
    }
  }
  await env.DB.prepare("UPDATE user_daily_runs SET status='planned',planned_at=?,plan_json=? WHERE user_id=? AND local_date=?")
    .bind(now(), JSON.stringify({ shorts: shortsScheduled ? 1 : 0, products, books, bookCadenceDays: 1, planningWarnings, quotaPaused, quotaPausedAt: quotaPaused ? now() : null, timezone: LOCAL_TIME_ZONE }), userId, localDate).run();
  await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind(userId, "daily_plan_created", JSON.stringify({ localDate, shorts: shortsScheduled ? 1 : 0, products, books, planningWarnings }), now()).run();
}
async function processNextUserScheduledTask(env) {
  const day = localClock().date;
  const dailyLimit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const leaseExpiredAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await env.DB.prepare("UPDATE user_scheduled_tasks SET status='failed',error_code='WORKER_LEASE_EXPIRED',finished_at=? WHERE status='running' AND started_at < ?")
    .bind(now(), leaseExpiredAt).run();
  await env.DB.prepare("UPDATE scheduled_tasks SET status='failed',error_code='WORKER_LEASE_EXPIRED',finished_at=? WHERE status='running' AND started_at < ?")
    .bind(now(), leaseExpiredAt).run();
  const activeUserTask = await env.DB.prepare("SELECT id FROM user_scheduled_tasks WHERE status='running' LIMIT 1").first();
  const activeLegacyTask = await env.DB.prepare("SELECT id FROM scheduled_tasks WHERE status='running' LIMIT 1").first();
  if (activeUserTask || activeLegacyTask) return { status: "busy" };
  const claimed = await env.DB.prepare(
    "UPDATE user_scheduled_tasks SET status='running',started_at=? WHERE id=(" +
    "SELECT task.id FROM user_scheduled_tasks task WHERE task.status='queued' AND task.local_date<=? " +
    "AND EXISTS(SELECT 1 FROM user_daily_runs run WHERE run.user_id=task.user_id AND run.local_date=task.local_date AND run.status='planned') " +
    "AND NOT EXISTS(SELECT 1 FROM user_daily_runs paused WHERE paused.user_id=task.user_id AND paused.local_date=task.local_date AND task.local_date=? AND json_extract(paused.plan_json,'$.quotaPaused')=1) " +
    "AND COALESCE((SELECT limits.jobs_created FROM user_daily_limits limits WHERE limits.user_id=task.user_id AND limits.day_local=?),0) < ? " +
    "ORDER BY CASE WHEN task.local_date=? AND task.studio='shorts' THEN 0 ELSE 1 END ASC, CASE task.studio WHEN 'product' THEN 1 WHEN 'shorts' THEN 2 WHEN 'book' THEN 3 ELSE 4 END ASC, COALESCE((SELECT MAX(previous.started_at) FROM user_scheduled_tasks previous WHERE previous.user_id=task.user_id AND previous.started_at IS NOT NULL),'') ASC, task.priority DESC, task.created_at ASC LIMIT 1) " +
    "AND NOT EXISTS(SELECT 1 FROM user_scheduled_tasks WHERE status='running') " +
    "AND NOT EXISTS(SELECT 1 FROM scheduled_tasks WHERE status='running') " +
    "RETURNING id,user_id,studio,topic,local_date"
  ).bind(now(), day, day, day, dailyLimit, day).first();
  if (!claimed) return { status: "idle" };
  try {
    const job = await createUserJob(env, claimed.user_id, claimed.studio, "daily_schedule", claimed.topic || "");
    const result = scheduledTaskResult(job);
    if (result.errorCode === "PROVIDER_QUOTA_EXCEEDED") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',error_code='WAITING_FOR_FREE_QUOTA',started_at=NULL,finished_at=NULL,job_id=NULL WHERE id=? AND user_id=?")
        .bind(claimed.id, claimed.user_id).run();
      const run = await env.DB.prepare("SELECT plan_json FROM user_daily_runs WHERE user_id=? AND local_date=?")
        .bind(claimed.user_id, day).first();
      let plan = {};
      try { plan = JSON.parse(run?.plan_json || "{}"); } catch {}
      plan.quotaPaused = true;
      plan.quotaPausedAt = now();
      await env.DB.prepare("UPDATE user_daily_runs SET plan_json=? WHERE user_id=? AND local_date=?")
        .bind(JSON.stringify(plan), claimed.user_id, day).run();
      return { status: "deferred", taskId: claimed.id, reason: "WAITING_FOR_FREE_QUOTA" };
    }
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status=?,error_code=?,finished_at=?,job_id=? WHERE id=? AND user_id=?")
      .bind(result.status, result.errorCode, now(), job?.id || null, claimed.id, claimed.user_id).run();
    await finalizeUserDays(env, claimed.local_date);
    return { status: result.status, taskId: claimed.id, jobId: job?.id || null };
  } catch (error) {
    const code = safeText(error?.message || "TASK_FAILED", 220);
    if (code === "USER_DAILY_JOB_LIMIT_REACHED") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',error_code=NULL,started_at=NULL,finished_at=NULL WHERE id=? AND user_id=?")
        .bind(claimed.id, claimed.user_id).run();
      return { status: "deferred", taskId: claimed.id, reason: code };
    }
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status='failed',error_code=?,finished_at=? WHERE id=? AND user_id=?")
      .bind(code, now(), claimed.id, claimed.user_id).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
      .bind(claimed.user_id, "scheduled_task_failed", JSON.stringify({ taskId: claimed.id, code }), now()).run();
    await finalizeUserDays(env, claimed.local_date);
    return { status: "failed", taskId: claimed.id, errorCode: code };
  }
}
async function runUserAutomation(env) {
  if (env.GEMINI_FREE_TIER_ONLY !== "true") return { status: "paused", reason: "FREE_TIER_NOT_CONFIRMED_ZERO_COST" };
  const clock = localClock();
  const accounts = await env.DB.prepare(
    "SELECT settings.user_id FROM user_agent_settings settings " +
    "JOIN provider_credentials credentials ON credentials.user_id=settings.user_id AND credentials.provider='gemini' " +
    "WHERE settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
    "ORDER BY settings.updated_at ASC"
  ).all();
  let planned = 0;
  for (const account of accounts.results || []) {
    try {
      await planUserLocalDay(env, account.user_id, clock.date);
      planned++;
    } catch (error) {
      await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
        .bind(account.user_id, "daily_plan_failed", JSON.stringify({ localDate: clock.date, code: safeText(error?.message || "PLAN_FAILED", 180) }), now()).run().catch(() => undefined);
    }
  }
  const result = await processNextUserScheduledTask(env);
  return { ...result, accountsPlanned: planned, localDate: clock.date, timezone: LOCAL_TIME_ZONE };
}

async function retryUserJob(env, userId, jobId, topic, forceLongVideo = false) {
  const row = await env.DB.prepare("SELECT * FROM user_jobs WHERE id=? AND user_id=?").bind(jobId, userId).first();
  if (!row) return null;
  if (row.status !== "failed") return await getJob(env, jobId, userId);
  const job = { id: row.id, user_id: userId, studio: row.studio, triggerType: row.trigger_type, topicHint: topic, status: "queued", title: row.title || "", summary: row.summary || "", forceLongVideo };
  await env.DB.prepare("UPDATE user_jobs SET status='queued',error_code=NULL,updated_at=? WHERE id=? AND user_id=?")
    .bind(now(), jobId, userId).run();
  await generateJob(env, job);
  return await getJob(env, jobId, userId);
}
const SHARED_DAILY_STUDIO_LIMITS = Object.freeze({ product: 2, shorts: 1, book: 1 });
async function nextSharedDailyStudio(env, userId, localDate, startingStudio = "product") {
  // Daily caps are consumed by approvals, not by rejected drafts. Keep one
  // unreviewed draft per studio in flight so the scheduler cannot flood the inbox.
  const approvedRows = await env.DB.prepare(
    "SELECT studio,COUNT(*) AS total FROM user_jobs WHERE user_id=? AND review_decision='approved' AND date(reviewed_at,'+3 hours')=? GROUP BY studio"
  ).bind(userId, localDate).all();
  const approved = new Map((approvedRows.results || []).map(row => [row.studio, Number(row.total || 0)]));
  const pendingRows = await env.DB.prepare(
    "SELECT DISTINCT studio FROM user_jobs WHERE user_id=? AND status='ready_for_review' AND COALESCE(review_decision,'')=''"
  ).bind(userId).all();
  const pending = new Set((pendingRows.results || []).map(row => row.studio));
  const start = STUDIO_SEQUENCE.indexOf(startingStudio);
  const ordered = STUDIO_SEQUENCE.map((_, index) => STUDIO_SEQUENCE[(Math.max(0, start) + index) % STUDIO_SEQUENCE.length]);
  return ordered.find(name => Number(approved.get(name) || 0) < SHARED_DAILY_STUDIO_LIMITS[name] && !pending.has(name)) || null;
}
export async function nextSharedDailySequencePosition(env, userId, startingPosition = 0, excludedJobId = null) {
  // Count generation attempts strictly within the rolling 24-hour window.
  // Each account gets its own product, Short, and long-video allowance.
  // A rejected item is excluded only while checking its immediate replacement;
  // earlier rejected attempts still count, preventing unlimited same-day retries.
  const rows = await env.DB.prepare(
    "SELECT CASE WHEN job.studio='product' THEN 'product' " +
    "WHEN job.studio='shorts' AND (json_extract(job.artifact_json,'$.output.videoMode')='long' OR json_extract(job.artifact_json,'$.output.format')='youtube_long' OR task.reason LIKE '%LONG_VIDEO%') THEN 'long' " +
    "WHEN job.studio='shorts' THEN 'shorts' END AS category,COUNT(*) AS total " +
    "FROM user_jobs job LEFT JOIN user_scheduled_tasks task ON task.job_id=job.id AND task.user_id=job.user_id " +
    "WHERE job.user_id=? AND job.studio IN ('product','shorts') " +
    "AND job.created_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours') " +
    "AND (? IS NULL OR job.id<>?) " +
    "GROUP BY category"
  ).bind(userId, excludedJobId, excludedJobId).all();
  const counts = new Map((rows.results || []).map(row => [row.category, Number(row.total || 0)]));
  const limits = { product: 1, shorts: 1, long: 1 };
  for (let offset = 0; offset < SEQUENCE_STEPS.length; offset++) {
    const position = ((Number(startingPosition) || 0) + offset) % SEQUENCE_STEPS.length;
    const step = SEQUENCE_STEPS[position];
    if (Number(counts.get(step) || 0) < limits[step]) return position;
  }
  return null;
}
async function runSharedSequence(env, dependencies = {}) {
  const clock = localClock();
  const state = await env.DB.prepare("SELECT * FROM shared_automation_state WHERE id=1").first();
  const sequenceState = await env.DB.prepare("SELECT sequence_position FROM shared_automation_sequence WHERE id=1").first();
  if (!state || !sequenceState) return { status: "not_configured", reason: "SHARED_AUTOMATION_MIGRATION_REQUIRED" };
  const sequencePosition = Number(sequenceState.sequence_position || 0);
  const batchUserId = state.batch_user_id || null;

  let task = null;
  let userId = state.active_user_id || null;
  let studio = state.active_studio || null;
  let topic = state.active_topic || "";
  let forceLongVideo = false;
  if (state.active_task_id) {
    task = await env.DB.prepare("SELECT * FROM user_scheduled_tasks WHERE id=? AND user_id=?")
      .bind(state.active_task_id, userId).first();
    if (!task) {
      await env.DB.prepare("UPDATE shared_automation_state SET active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1")
        .bind(now()).run();
      return { status: "recovered_missing_task" };
    }
    const activeSettings = await env.DB.prepare("SELECT automation_paused,emergency_stop FROM user_agent_settings WHERE user_id=?").bind(userId).first();
    if (!activeSettings || Number(activeSettings.automation_paused || 0) !== 0 || Number(activeSettings.emergency_stop || 0) !== 0) {
      // A paused account must not retain the global scheduler lock. Re-queue its
      // unfinished task so it can resume when that account is enabled again.
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',started_at=NULL WHERE id=? AND user_id=? AND status='running'")
        .bind(task.id, userId).run();
      await env.DB.prepare(
        "UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0," +
        "active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? " +
        "WHERE id=1 AND active_task_id=?"
      ).bind(userId, now(), task.id).run();
      return { status: "paused", reason: "ACCOUNT_AUTOMATION_PAUSED", taskId: task.id, lockReleased: true };
    }
    if (!task.job_id && !isMonthlyEbookTask(task)) {
      const taskPosition = sequencePositionForTask(task);
      const availablePosition = await nextSharedDailySequencePosition(env, userId, taskPosition ?? sequencePosition);
      const taskCategory = taskPosition === null ? null : SEQUENCE_STEPS[taskPosition];
      const availableCategory = availablePosition === null ? null : SEQUENCE_STEPS[availablePosition];
      if (availablePosition === null || availableCategory !== taskCategory) {
        await env.DB.prepare("UPDATE user_scheduled_tasks SET status='failed',error_code='WAITING_FOR_24H_GENERATION_LIMIT',finished_at=? WHERE id=? AND user_id=?")
          .bind(now(), task.id, userId).run();
        await env.DB.prepare("UPDATE shared_automation_state SET active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1")
          .bind(now()).run();
        return { status: "deferred", reason: "WAITING_FOR_24H_GENERATION_LIMIT", taskId: task.id };
      }
    }
    if (shouldWaitForQuotaReset(task, clock.date)) {
      await env.DB.prepare("UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0,active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1 AND active_task_id=?")
        .bind(userId, now(), task.id).run();
      return { status: "deferred", taskId: task.id, reason: "WAITING_FOR_FREE_QUOTA", resumeAfterLocalDate: clock.date };
    }
    if (task.error_code === "WAITING_FOR_FREE_QUOTA" && task.local_date < clock.date) {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET local_date=?,error_code=NULL WHERE id=? AND user_id=?")
        .bind(clock.date, task.id, userId).run();
      task.local_date = clock.date;
      task.error_code = null;
    }
    if (task.status === "running" && task.started_at && Date.now() - Date.parse(task.started_at) < 60 * 60 * 1000) {
      return { status: "busy", taskId: task.id };
    }
    if (task.status === "running" || task.status === "failed") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',started_at=NULL,error_code=CASE WHEN status='failed' THEN error_code ELSE 'WORKER_RESTART_RESUME' END WHERE id=? AND user_id=?")
        .bind(task.id, userId).run();
    }
    topic = task.topic || topic;
    studio = task.studio || studio;
    forceLongVideo = isSequenceLongVideoTask(task);
  } else {
    // Create monthly eBook batches independently for each active Gemini account.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO user_ebook_monthly_state(user_id,next_due_at,remaining_count,cycle_number,updated_at) " +
      "SELECT settings.user_id,strftime('%Y-%m-%dT%H:%M:%SZ','now','+30 days'),0,0,? FROM user_agent_settings settings " +
      "JOIN users ON users.id=settings.user_id WHERE settings.selected_provider='gemini'"
    ).bind(now()).run();
    const dueBatch = await env.DB.prepare(
      "SELECT monthly.user_id,monthly.cycle_number FROM user_ebook_monthly_state monthly " +
      "JOIN user_agent_settings settings ON settings.user_id=monthly.user_id " +
      "JOIN provider_credentials credentials ON credentials.user_id=settings.user_id AND credentials.provider='gemini' " +
      "WHERE monthly.remaining_count=0 AND monthly.next_due_at<=? AND settings.selected_provider='gemini' " +
      "AND settings.automation_paused=0 AND settings.emergency_stop=0 ORDER BY monthly.next_due_at ASC,settings.updated_at ASC LIMIT 1"
    ).bind(now()).first();
    if (dueBatch) {
      const cycle = Number(dueBatch.cycle_number || 0) + 1;
      const batchTaskIds = [];
      for (const ordinal of [1, 2]) {
        const reason = MONTHLY_EBOOK_REASON_PREFIX + cycle + ":" + ordinal;
        const proposedId = id();
        await env.DB.prepare(
          "INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?,?,'book',?,?,90,'queued',?)"
        ).bind(proposedId, dueBatch.user_id, clock.date, "Monthly eBook " + ordinal + " of 2", reason, now()).run();
        const actualTask = await env.DB.prepare("SELECT id FROM user_scheduled_tasks WHERE user_id=? AND reason=?")
          .bind(dueBatch.user_id, reason).first();
        if (!actualTask?.id) return { status: "deferred", reason: "MONTHLY_EBOOK_TASK_INSERT_NOT_CONFIRMED" };
        batchTaskIds.push(actualTask.id);
      }
      await env.DB.prepare(
        "UPDATE user_ebook_monthly_state SET remaining_count=2,cycle_number=?,task_one_id=?,task_two_id=?,updated_at=? WHERE user_id=? AND remaining_count=0"
      ).bind(cycle, batchTaskIds[0], batchTaskIds[1], now(), dueBatch.user_id).run();
    }
    // A monthly eBook batch is serviced before the next main-sequence item.
    const monthlyTask = await env.DB.prepare(
      "SELECT task.id,task.user_id,task.local_date,task.studio,task.topic,task.reason,task.status,task.job_id " +
      "FROM user_scheduled_tasks task JOIN user_agent_settings settings ON settings.user_id=task.user_id " +
      "JOIN provider_credentials credentials ON credentials.user_id=task.user_id AND credentials.provider='gemini' " +
      "WHERE task.status='queued' AND task.reason LIKE 'MONTHLY_EBOOK_BATCH:%' " +
      "AND settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
      "ORDER BY task.created_at ASC LIMIT 1"
    ).first();
    if (monthlyTask) {
      userId = monthlyTask.user_id;
      studio = "book";
      topic = monthlyTask.topic || "";
      task = monthlyTask;
      const lock = await env.DB.prepare(
        "UPDATE shared_automation_state SET active_task_id=?,active_user_id=?,active_studio='book',active_topic=?,updated_at=? WHERE id=1 AND active_task_id IS NULL RETURNING id"
      ).bind(task.id, userId, topic, now()).first();
      if (!lock) return { status: "busy" };
    } else {
      // Resume sequence tasks re-queued when an account was paused. These have
      // no deferred error code and must be reclaimed before creating fresh work.
      const queuedSequenceTask = await env.DB.prepare(
        "SELECT task.id,task.user_id,task.local_date,task.studio,task.topic,task.reason,task.status,task.job_id,task.error_code " +
        "FROM user_scheduled_tasks task JOIN user_agent_settings settings ON settings.user_id=task.user_id " +
        "JOIN provider_credentials credentials ON credentials.user_id=task.user_id AND credentials.provider='gemini' " +
        "WHERE task.status='queued' AND task.error_code IS NULL AND (task.reason LIKE 'SEQUENCE_STEP:%' OR task.reason LIKE 'SEQUENCE_V2_STEP:%') " +
        "AND settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
        "AND (?='' OR task.user_id=?) ORDER BY task.created_at ASC LIMIT 1"
      ).bind(batchUserId || "", batchUserId || "").first();
      if (queuedSequenceTask) {
        userId = queuedSequenceTask.user_id;
        studio = queuedSequenceTask.studio;
        topic = queuedSequenceTask.topic || "";
        task = queuedSequenceTask;
        forceLongVideo = isSequenceLongVideoTask(task);
        const lock = await env.DB.prepare(
          "UPDATE shared_automation_state SET active_task_id=?,active_user_id=?,active_studio=?,active_topic=?,updated_at=? WHERE id=1 AND active_task_id IS NULL RETURNING id"
        ).bind(task.id, userId, studio, topic, now()).first();
        if (!lock) return { status: "busy" };
      } else {
      const deferredTask = await env.DB.prepare(
        "SELECT task.id,task.user_id,task.local_date,task.studio,task.topic,task.reason,task.status,task.job_id,task.error_code " +
        "FROM user_scheduled_tasks task JOIN user_agent_settings settings ON settings.user_id=task.user_id " +
        "JOIN provider_credentials credentials ON credentials.user_id=task.user_id AND credentials.provider='gemini' " +
        "WHERE task.status='queued' AND task.reason NOT LIKE 'MONTHLY_EBOOK_BATCH:%' " +
        "AND ((task.error_code='WAITING_FOR_FREE_QUOTA' AND task.local_date<?) OR (task.error_code LIKE 'PROVIDER_REQUEST_FAILED_5%' AND task.started_at IS NOT NULL AND task.started_at<=strftime('%Y-%m-%dT%H:%M:%SZ','now','-15 minutes'))) " +
        "AND settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
        // Drain a user's historical Long Video backlog strictly oldest-first.
        // A newer pending Long Video cannot be retried while an older one is queued/running.
        "AND (task.reason NOT LIKE '%LONG_VIDEO%' OR NOT EXISTS (" +
        "SELECT 1 FROM user_scheduled_tasks older WHERE older.user_id=task.user_id " +
        "AND older.reason LIKE '%LONG_VIDEO%' AND older.status IN ('queued','running') AND older.created_at<task.created_at)) " +
        // Even after one backlog item succeeds, do not generate another Long Video for this account on the same local day.
        "AND (task.reason NOT LIKE '%LONG_VIDEO%' OR NOT EXISTS (" +
        "SELECT 1 FROM user_scheduled_tasks done_today WHERE done_today.user_id=task.user_id " +
        "AND done_today.reason LIKE '%LONG_VIDEO%' AND done_today.status='completed' " +
        "AND date(done_today.finished_at,'+3 hours')=?)) " +
        "AND (?='' OR task.user_id=?) ORDER BY task.created_at ASC LIMIT 1"
      ).bind(clock.date, clock.date, batchUserId || "", batchUserId || "").first();
      if (deferredTask) {
        userId = deferredTask.user_id; studio = deferredTask.studio; topic = deferredTask.topic || "";
        task = deferredTask; forceLongVideo = isSequenceLongVideoTask(task);
        const lock = await env.DB.prepare(
          "UPDATE shared_automation_state SET active_task_id=?,active_user_id=?,active_studio=?,active_topic=?,updated_at=? WHERE id=1 AND active_task_id IS NULL RETURNING id"
        ).bind(task.id, userId, studio, topic, now()).first();
        if (!lock) return { status: "busy" };
      } else {
      const accounts = await env.DB.prepare(
        "SELECT settings.user_id FROM user_agent_settings settings " +
        "JOIN provider_credentials credentials ON credentials.user_id=settings.user_id AND credentials.provider='gemini' " +
        "WHERE settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
        "AND NOT EXISTS (SELECT 1 FROM user_scheduled_tasks pending WHERE pending.user_id=settings.user_id AND pending.status IN ('queued','running') " +
        "AND ((pending.error_code='WAITING_FOR_FREE_QUOTA' AND pending.local_date>=?) " +
        "OR (pending.error_code LIKE 'PROVIDER_REQUEST_FAILED_5%' AND pending.started_at IS NOT NULL AND pending.started_at>strftime('%Y-%m-%dT%H:%M:%SZ','now','-15 minutes')) " +
        "OR pending.reason LIKE '%LONG_VIDEO%')) " +
        "ORDER BY CASE WHEN settings.user_id=? THEN 0 WHEN settings.user_id=? THEN 2 ELSE 1 END, settings.updated_at ASC"
      ).bind(clock.date, batchUserId || "", state.last_user_id || "").all();
      if (!(accounts.results || []).length) return { status: "idle", reason: "NO_ACTIVE_GEMINI_ACCOUNTS" };
      let selectedAccount = null;
      for (const candidate of accounts.results) {
        const availablePosition = await nextSharedDailySequencePosition(env, candidate.user_id, 0);
        if (availablePosition !== null) { selectedAccount = { user_id: candidate.user_id, position: availablePosition }; break; }
      }
      if (!selectedAccount) return { status: "idle", reason: "ALL_ACCOUNTS_AT_24_HOUR_GENERATION_LIMIT" };
      userId = selectedAccount.user_id;
      const position = selectedAccount.position;
      const sequenceStep = SEQUENCE_STEPS[position] || "product";
      studio = sequenceStep === "long" ? "shorts" : sequenceStep;
      forceLongVideo = sequenceStep === "long";
      let evidence;
      try { evidence = await (dependencies.trendEvidence || trendEvidence)(); }
      catch (error) { return { status: "deferred", reason: safeText(error?.message || "TREND_SOURCE_UNAVAILABLE", 180) }; }
      const topics = evidence.filter(item => ["trend_feed", "broad_research_feed", "evergreen_fallback"].includes(item.kind)).flatMap(feed => feed.topics || []);
      if (!topics.length) return { status: "deferred", reason: "NO_RESEARCH_TOPICS_AVAILABLE" };
      topic = safeText(topics[0], 120) + (forceLongVideo ? " — long video" : " — " + studio) + " — step " + (position + 1);
      const proposedTaskId = id();
      const reason = "SEQUENCE_V2_STEP:" + position + (forceLongVideo ? ":LONG_VIDEO" : "");
      const inserted = await env.DB.prepare(
        "INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,created_at) VALUES(?,?,?,?,?,?,50,'queued',?)"
      ).bind(proposedTaskId, userId, clock.date, studio, topic, reason, now()).run();
      const createdTask = Number(inserted.meta?.changes || 0) === 1;
      const existingTask = createdTask ? null : await env.DB.prepare(
        "SELECT id,status,job_id FROM user_scheduled_tasks WHERE user_id=? AND local_date=? AND studio=? AND topic=? AND reason=? AND status IN ('queued','running')"
      ).bind(userId, clock.date, studio, topic, reason).first();
      const taskId = createdTask ? proposedTaskId : existingTask?.id;
      if (!taskId) return { status: "deferred", reason: "TASK_ALREADY_EXISTS_FOR_SEQUENCE_STEP" };
      const lock = await env.DB.prepare(
        "UPDATE shared_automation_state SET active_task_id=?,active_user_id=?,active_studio=?,active_topic=?,updated_at=? WHERE id=1 AND active_task_id IS NULL RETURNING id"
      ).bind(taskId, userId, studio, topic, now()).first();
      if (!lock) {
        if (createdTask) await env.DB.prepare("DELETE FROM user_scheduled_tasks WHERE id=? AND user_id=? AND status='queued'").bind(taskId, userId).run();
        return { status: "busy" };
      }
      task = { id: taskId, user_id: userId, local_date: clock.date, studio, topic, reason, status: existingTask?.status || "queued", job_id: existingTask?.job_id || null };
      }
      }
    }
  }

  await env.DB.prepare("UPDATE user_scheduled_tasks SET status='running',started_at=?,error_code=NULL WHERE id=? AND user_id=?")
    .bind(now(), task.id, userId).run();
  try {
    const job = task.job_id
      ? await (dependencies.retryUserJob || retryUserJob)(env, userId, task.job_id, topic, forceLongVideo)
      : await (dependencies.createUserJob || createUserJob)(env, userId, studio, "continuous_sequence", topic, { forceLongVideo });
    if (job?.status === "ready_for_review") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='completed',job_id=?,error_code=NULL,finished_at=? WHERE id=? AND user_id=?")
        .bind(job.id, now(), task.id, userId).run();
      const monthlyTask = isMonthlyEbookTask(task);
      if (monthlyTask) {
        await env.DB.prepare(
          "UPDATE user_ebook_monthly_state SET remaining_count=MAX(0,remaining_count-1), " +
          "next_due_at=CASE WHEN remaining_count<=1 THEN strftime('%Y-%m-%dT%H:%M:%SZ','now','+30 days') ELSE next_due_at END, " +
          "task_one_id=CASE WHEN task_one_id=? THEN NULL ELSE task_one_id END, " +
          "task_two_id=CASE WHEN task_two_id=? THEN NULL ELSE task_two_id END, updated_at=? " +
          "WHERE user_id=? AND (task_one_id=? OR task_two_id=?)"
        ).bind(task.id, task.id, now(), userId, task.id, task.id).run();
      }
      const taskPosition = sequencePositionForTask(task);
      const nextPosition = monthlyTask ? sequencePosition : ((taskPosition === null ? sequencePosition : taskPosition) + 1) % SEQUENCE_STEPS.length;
      const nextStudio = sequenceStudioAt(nextPosition);
      await env.DB.prepare("UPDATE shared_automation_sequence SET sequence_position=?,updated_at=? WHERE id=1")
        .bind(nextPosition, now()).run();
      const batchState = nextAccountBatchState(state.batch_user_id, state.batch_completed_count, userId, monthlyTask);
      await env.DB.prepare(
        "UPDATE shared_automation_state SET next_studio=?,last_user_id=?,batch_user_id=?,batch_completed_count=?, " +
        "active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1"
      ).bind(nextStudio, userId, batchState.batchUserId, batchState.completedCount, now()).run();
      await env.DB.prepare("UPDATE user_agent_settings SET updated_at=? WHERE user_id=?").bind(now(), userId).run();
      await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
        .bind(userId, job.id, "shared_sequence_deliverable_ready", JSON.stringify({ studio, sequence: SEQUENCE_STEPS }), now()).run();
      return { status: "completed", studio, jobId: job.id, nextStudio };
    }

    const errorCode = safeText(job?.errorCode || "GENERATION_DID_NOT_COMPLETE", 220);
    if (errorCode === "PROVIDER_QUOTA_EXCEEDED" || errorCode === "WAITING_FOR_FREE_QUOTA") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',job_id=?,error_code='WAITING_FOR_FREE_QUOTA',local_date=?,started_at=NULL,finished_at=NULL WHERE id=? AND user_id=?")
        .bind(job?.id || task.job_id || null, clock.date, task.id, userId).run();
      await env.DB.prepare("UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0,active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1 AND active_task_id=?")
        .bind(userId, now(), task.id).run();
      return { status: "deferred", studio, taskId: task.id, reason: "WAITING_FOR_FREE_QUOTA" };
    }
    if (isTransientProviderError(errorCode)) {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',job_id=?,error_code=?,started_at=?,finished_at=NULL WHERE id=? AND user_id=?")
        .bind(job?.id || task.job_id || null, errorCode, now(), task.id, userId).run();
      await env.DB.prepare("UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0,active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1 AND active_task_id=?")
        .bind(userId, now(), task.id).run();
      return { status: "deferred", studio, taskId: task.id, reason: errorCode, retryOnNextCron: true, retryAfterMinutes: 15 };
    }
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status='failed',job_id=?,error_code=?,finished_at=? WHERE id=? AND user_id=?")
      .bind(job?.id || task.job_id || null, errorCode, now(), task.id, userId).run();
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',started_at=NULL,error_code=?,finished_at=NULL WHERE id=? AND user_id=?")
      .bind(errorCode, task.id, userId).run();
    return { status: "blocked", studio, taskId: task.id, errorCode, sequenceHeld: true };
  } catch (error) {
    const code = safeText(error?.message || "TASK_FAILED", 220);
    if (code === "PROVIDER_QUOTA_EXCEEDED") {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',error_code='WAITING_FOR_FREE_QUOTA',started_at=NULL,finished_at=NULL WHERE id=? AND user_id=?").bind(task.id, userId).run();
      await env.DB.prepare("UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0,active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1 AND active_task_id=?").bind(userId, now(), task.id).run();
      return { status: "deferred", studio, taskId: task.id, reason: "WAITING_FOR_FREE_QUOTA" };
    }
    if (isTransientProviderError(code)) {
      await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',error_code=?,started_at=?,finished_at=NULL WHERE id=? AND user_id=?").bind(code, now(), task.id, userId).run();
      await env.DB.prepare("UPDATE shared_automation_state SET last_user_id=?,batch_user_id=NULL,batch_completed_count=0,active_task_id=NULL,active_user_id=NULL,active_studio=NULL,active_topic=NULL,updated_at=? WHERE id=1 AND active_task_id=?").bind(userId, now(), task.id).run();
      return { status: "deferred", studio, taskId: task.id, reason: code, retryOnNextCron: true };
    }
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status='failed',error_code=?,finished_at=? WHERE id=? AND user_id=?")
      .bind(code, now(), task.id, userId).run();
    await env.DB.prepare("UPDATE user_scheduled_tasks SET status='queued',started_at=NULL,error_code=?,finished_at=NULL WHERE id=? AND user_id=?")
      .bind(code, task.id, userId).run();
    return { status: "blocked", studio, taskId: task.id, errorCode: code, sequenceHeld: true };
  }
}
async function finalizeUserDays(env, localDate) {
  const runs = await env.DB.prepare("SELECT user_id FROM user_daily_runs WHERE local_date=? AND status IN ('planned','failed')").bind(localDate).all();
  for (const item of runs.results || []) {
    const counts = await env.DB.prepare("SELECT status,COUNT(*) AS total FROM user_scheduled_tasks WHERE user_id=? AND local_date=? GROUP BY status")
      .bind(item.user_id, localDate).all();
    const report = buildDailyReport(localDate, counts.results || []);
    const runStatus = report.status === "completed" ? "completed" : "planned";
    await env.DB.prepare("UPDATE user_daily_runs SET status=?,completed_at=?,report_json=? WHERE user_id=? AND local_date=?")
      .bind(runStatus, report.completedAt, JSON.stringify(report), item.user_id, localDate).run();
  }
}
async function getJob(env, jobId, userId = null) {
  const row = userId
    ? await env.DB.prepare("SELECT * FROM user_jobs WHERE id=? AND user_id=?").bind(jobId, userId).first()
    : await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first();
  if (!row) return null;
  let artifact = null;
  if (row.artifact_json) {
    try { artifact = JSON.parse(row.artifact_json); } catch { artifact = null; }
  }
  return { id: row.id, studio: row.studio, trigger: row.trigger_type, status: row.status, title: row.title, summary: row.summary, evidence: JSON.parse(row.evidence_json || "[]"), qualityChecks: JSON.parse(row.qa_json || "{}"), artifact, errorCode: row.error_code, createdAt: row.created_at, updatedAt: row.updated_at, reviewDecision: row.review_decision };
}
async function userDailyBudget(env, userId) {
  const day = localClock().date;
  await env.DB.prepare("INSERT OR IGNORE INTO user_daily_limits(user_id,day_local) VALUES(?,?)").bind(userId, day).run();
  const limit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const reservation = await env.DB.prepare(
    "UPDATE user_daily_limits SET jobs_created=jobs_created+1 WHERE user_id=? AND day_local=? AND jobs_created < ? RETURNING jobs_created"
  ).bind(userId, day, limit).first();
  return Boolean(reservation);
}
async function createUserJob(env, userId, studio, triggerType = "daily_schedule", selectedTopic = "", options = {}) {
  if (!ALLOWED_STUDIOS.has(studio)) throw new Error("INVALID_STUDIO");
  const control = await env.DB.prepare("SELECT emergency_stop,automation_paused FROM user_agent_settings WHERE user_id=?").bind(userId).first();
  if (!control) throw new Error("USER_SETTINGS_NOT_FOUND");
  if (Number(control.emergency_stop || 0) !== 0) throw new Error("EMERGENCY_STOP_ACTIVE");
  if (Number(control.automation_paused || 0) !== 0) throw new Error("AUTOMATION_PAUSED");
  const provider = await env.DB.prepare("SELECT provider FROM provider_credentials WHERE user_id=?").bind(userId).first();
  if (!provider) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  // The deployed D1 schema only permits the established scheduled trigger value.
  // Continuous sequencing is still automated scheduling, so persist it compatibly.
  const persistedTriggerType = triggerType === "continuous_sequence" ? "daily_schedule" : triggerType;
  const job = { id: id(), user_id: userId, studio, triggerType: persistedTriggerType, topicHint: safeText(selectedTopic, 160), status: "queued", title: "", summary: "", forceLongVideo: options.forceLongVideo === true };
  await env.DB.prepare("INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
    .bind(job.id, userId, studio, persistedTriggerType, "queued", now(), now()).run();
  await auditJob(env, job, "job_created", { studio, triggerType: persistedTriggerType });
  await generateJob(env, job);
  return await getJob(env, job.id, userId);
}
async function automationPaused(env) {
  const row = await env.DB.prepare("SELECT automation_paused,emergency_stop FROM agent_settings WHERE id=1").first();
  return !row || Number(row.automation_paused) !== 0 || Number(row.emergency_stop) !== 0;
}
async function migrateOwnerData(request, env, user) {
  const expected = String(env.OWNER_MIGRATION_TOKEN || "");
  const supplied = String(request.headers.get("x-owner-migration-token") || "");
  if (expected.length < 32) return json({ error: "OWNER_MIGRATION_NOT_CONFIGURED" }, 503);
  const [expectedHash, suppliedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(supplied))
  ]);
  const a = new Uint8Array(expectedHash), b = new Uint8Array(suppliedHash);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  if (diff !== 0) return json({ error: "INVALID_OWNER_MIGRATION_TOKEN" }, 403);

  const existingGemini = await env.DB.prepare("SELECT user_id FROM provider_credentials WHERE user_id=? AND provider='gemini'").bind(user.id).first();
  const anyProvider = await env.DB.prepare("SELECT provider FROM provider_credentials WHERE user_id=? LIMIT 1").bind(user.id).first();
  let encryptedOwnerKey = null;
  if (!existingGemini && env.GEMINI_API_KEY) {
    try { encryptedOwnerKey = await encryptUserProviderCredential(env, "gemini", env.GEMINI_API_KEY); }
    catch { return json({ error: "OWNER_PROVIDER_KEY_ENCRYPTION_FAILED" }, 503); }
  }
  // An existing OpenAI key may be retained as user-owned data, but it is never
  // an eligible provider under the zero-cost policy and must not imply readiness.
  if (!anyProvider && !encryptedOwnerKey) return json({ error: "ADD_OR_CONFIGURE_OWNER_PROVIDER_KEY_FIRST" }, 409);
  const freeTierProviderConfigured = Boolean(existingGemini || encryptedOwnerKey);

  const statements = [
    env.DB.prepare("INSERT OR IGNORE INTO user_jobs(id,user_id,studio,trigger_type,status,title,summary,evidence_json,qa_json,artifact_json,artifact_mime,artifact_bytes,error_code,created_at,updated_at,reviewed_at,review_decision) " +
      "SELECT id,?,studio,trigger_type,status,title,summary,evidence_json,qa_json,artifact_json,artifact_mime,artifact_bytes,error_code,created_at,updated_at,reviewed_at,review_decision FROM jobs").bind(user.id),
    env.DB.prepare("INSERT OR IGNORE INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,job_id,error_code,created_at,started_at,finished_at) " +
      "SELECT id,?,local_date,studio,topic,reason,priority,status,job_id,error_code,created_at,started_at,finished_at FROM scheduled_tasks").bind(user.id),
    env.DB.prepare("INSERT OR IGNORE INTO user_daily_runs(user_id,local_date,status,planned_at,completed_at,plan_json,report_json,created_at) " +
      "SELECT ?,local_date,status,planned_at,completed_at,plan_json,report_json,created_at FROM daily_runs").bind(user.id),
    env.DB.prepare("INSERT OR IGNORE INTO user_daily_limits(user_id,day_local,jobs_created,model_calls) " +
      "SELECT ?,day_utc,jobs_created,model_calls FROM daily_limits").bind(user.id),
    env.DB.prepare("INSERT OR IGNORE INTO user_audit_log(legacy_id,user_id,job_id,event,detail_json,created_at) " +
      "SELECT id,?,job_id,event,detail_json,created_at FROM audit_log").bind(user.id),
    env.DB.prepare("UPDATE user_agent_settings SET automation_paused=COALESCE((SELECT automation_paused FROM agent_settings WHERE id=1),1), " +
      "emergency_stop=COALESCE((SELECT emergency_stop FROM agent_settings WHERE id=1),0),updated_at=? WHERE user_id=? " +
      "AND NOT EXISTS(SELECT 1 FROM user_migration_state WHERE user_id=? AND migration_key='legacy_owner_v1')").bind(now(), user.id, user.id),
    env.DB.prepare("INSERT OR IGNORE INTO user_migration_state(user_id,migration_key,migrated_at) VALUES(?,'legacy_owner_v1',?)").bind(user.id, now()),
    env.DB.prepare("UPDATE agent_settings SET automation_paused=1,updated_at=? WHERE id=1").bind(now())
  ];
  if (encryptedOwnerKey) {
    statements.push(env.DB.prepare("INSERT OR IGNORE INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES(?,'gemini',?,?)")
      .bind(user.id, encryptedOwnerKey, now()));
  }
  let results;
  try { results = await env.DB.batch(statements); }
  catch { return json({ error: "OWNER_DATA_MIGRATION_FAILED_NO_LEGACY_DATA_DELETED" }, 500); }
  const changed = results.map(result => Number(result.meta?.changes || 0));
  return json({
    ok: true,
    ownerDataMigrated: true,
    legacyDataPreserved: true,
    providerConfigured: freeTierProviderConfigured,
    migrated: {
      jobs: changed[0], scheduledTasks: changed[1], dailyRuns: changed[2],
      dailyLimits: changed[3], auditEntries: changed[4]
    }
  });
}

function rejectionReplacementBlockReason(settings, provider) {
  if (Number(settings?.emergency_stop || 0) !== 0) return "EMERGENCY_STOP_ACTIVE";
  if (Number(settings?.automation_paused || 0) !== 0) return "AUTOMATION_PAUSED";
  if (!provider) return "GEMINI_CREDENTIAL_MISSING";
  return null;
}
async function getDashboardSnapshot(env, userId) {
  const [published, sales, review] = await Promise.all([
    env.DB.prepare(
      "SELECT j.studio AS studio,COUNT(DISTINCT j.id) AS total FROM user_jobs j " +
      "WHERE j.user_id=? AND (" +
      "EXISTS (SELECT 1 FROM user_publish_jobs p WHERE p.user_id=j.user_id AND p.source_job_id=j.id AND p.status='published') " +
      "OR (j.studio='product' AND EXISTS (SELECT 1 FROM user_gumroad_drafts g WHERE g.user_id=j.user_id AND g.source_job_id=j.id AND g.status='published'))" +
      ") GROUP BY j.studio"
    ).bind(userId).all(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM user_sales_entries WHERE user_id=?").bind(userId).first(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM user_jobs WHERE user_id=? AND status='ready_for_review' AND COALESCE(review_decision,'')='' AND studio IN ('product','shorts','book')").bind(userId).first()
  ]);
  const counts = Object.fromEntries((published.results || []).map(row => [row.studio, Number(row.total || 0)]));
  return {
    publishedBooks: counts.book || 0,
    publishedProducts: counts.product || 0,
    publishedVideos: counts.shorts || 0,
    recordedSales: Number(sales?.total || 0),
    awaitingReview: Number(review?.total || 0),
    updatedAt: now(),
    accountScoped: true,
    salesNote: "Recorded sales means actual ledger entries, not estimated revenue."
  };
}
async function getResearchSnapshot() {
  const feeds = await trendEvidence();
  const ideas = [];
  const seen = new Set();
  for (const feed of feeds) {
    for (const topic of feed.topics || []) {
      const normalized = String(topic).trim().toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      const fallback = feed.kind === "evergreen_fallback";
      ideas.push({
        title: safeText(topic, 160),
        category: fallback ? "Evergreen idea" : "Live trend signal",
        region: feed.region || "General",
        geo: feed.geo || null,
        signal: fallback ? "Not a live trend; evergreen discovery idea only." : "Appears in a public Google Trends RSS feed; this is not proof of buyer intent or sales demand.",
        competition: "Competition and verified sales are not measured by this feed.",
        source: feed.source || null,
        retrievedAt: feed.retrievedAt || now(),
        kind: feed.kind || "trend_feed"
      });
    }
  }
  return {
    status: feeds.some(feed => feed.kind === "trend_feed") ? "live_signals" : "evergreen_fallback",
    retrievedAt: now(),
    sourceCount: feeds.filter(feed => feed.kind === "trend_feed").length,
    ideas: ideas.slice(0, 40),
    limitations: [
      "Google Trends is a discovery signal, not verified purchase intent or sales demand.",
      "Public RSS coverage can be incomplete or temporarily unavailable.",
      "Competition, pricing and conversion data are not verified by this research feed."
    ]
  };
}
function nextGeminiDailyReset(nowDate = new Date()) {
  const zone = "America/Los_Angeles";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(nowDate).map(part => [part.type, part.value]));
  const nextDay = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1));
  const localMidnightAsUtc = Date.UTC(nextDay.getUTCFullYear(), nextDay.getUTCMonth(), nextDay.getUTCDate());
  // Determine the Pacific offset at the target local midnight, not "now";
  // this handles a daylight-saving transition between now and the reset.
  const offsetLabel = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
    .formatToParts(new Date(localMidnightAsUtc)).find(part => part.type === "timeZoneName")?.value || "GMT-8";
  const offset = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(offsetLabel);
  const offsetMinutes = offset ? (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] || 0)) : -480;
  return new Date(localMidnightAsUtc - offsetMinutes * 60000).toISOString();
}
async function getGeminiQuotaMonitor(env, userId) {
  const row = await env.DB.prepare(
    "SELECT t.error_code AS task_error,j.error_code AS job_error,t.created_at AS task_created,t.finished_at AS task_finished,j.updated_at AS job_updated " +
    "FROM user_scheduled_tasks t LEFT JOIN user_jobs j ON j.id=t.job_id AND j.user_id=t.user_id " +
    "WHERE t.user_id=? AND (t.error_code IS NOT NULL OR j.error_code IS NOT NULL) " +
    "ORDER BY COALESCE(j.updated_at,t.finished_at,t.created_at) DESC LIMIT 1"
  ).bind(userId).first();
  const errorCode = safeText(row?.job_error || row?.task_error || "", 120);
  const isQuota = errorCode === "PROVIDER_QUOTA_EXCEEDED" || errorCode === "WAITING_FOR_FREE_QUOTA";
  const transient = isTransientProviderError(errorCode);
  const status = isQuota ? "quota_exhausted" : transient ? "temporary_server_error" :
    errorCode === "PROVIDER_AUTH_FAILED" ? "authentication_error" : errorCode ? "other_error" : "no_recent_error";
  const resetAt = nextGeminiDailyReset();
  return {
    provider: "gemini",
    status,
    lastErrorCode: errorCode || null,
    lastErrorAt: row?.job_updated || row?.task_finished || row?.task_created || null,
    resetAt,
    resetTimeZone: "America/Los_Angeles",
    resetConfidence: "estimated",
    resetExplanation: "Gemini daily request quota is generally reset at midnight Pacific Time. Exact account/project reset metadata is not exposed by this monitor.",
    quotaMetric: isQuota ? "not_identified_by_api_response" : null,
    retryAfter: transient ? "Next scheduled retry (15-minute Worker Cron); this is not a quota reset." : null,
    billingStatus: "not_verifiable_by_worker",
    billingNote: "The Worker cannot inspect Google Cloud Billing or project eligibility. Verify billing is disabled in Google Cloud and the project is Free Tier in AI Studio before enabling generation.",
    note: "Quota is shared by API keys belonging to the same Google Cloud project; this endpoint cannot identify whether different accounts use separate projects."
  };
}
const GEMINI_TTS_MODEL = "gemini-3.8-flash-tts";
const GEMINI_TTS_LANGUAGES = new Set(["English", "Hindi"]);
export function validateGeminiTtsLanguage(language) {
  const value = safeText(language, 20);
  if (!GEMINI_TTS_LANGUAGES.has(value)) throw new Error("NARRATION_LANGUAGE_UNSUPPORTED");
  return value;
}
const GEMINI_TTS_VOICES = new Set(["Zephyr","Puck","Charon","Kore","Fenrir","Leda","Orus","Aoede","Callirrhoe","Autonoe","Enceladus","Iapetus","Umbriel","Algieba","Despina","Erinome","Algenib","Rasalgethi","Laomedeia","Achernar","Alnilam","Schedar","Gacrux","Pulcherrima","Achird","Zubenelgenubi","Vindemiatrix","Sadachbia","Sadaltager","Sulafat"]);

const GEMINI_TTS_TRANSIENT_STATUSES = new Set([500, 502, 503, 504]);

function narrationProviderError(status) {
  return new Error(status === 401 || status === 403 ? "NARRATION_PROVIDER_AUTH_OR_FREE_TIER_UNAVAILABLE" :
    status === 429 ? "NARRATION_FREE_TIER_QUOTA_EXCEEDED" :
    "NARRATION_PROVIDER_REQUEST_FAILED_" + status);
}

export function extractGeminiTtsAudio(payload) {
  // Gemini's Interactions API returns audio in model_output step content.
  // generateContent returns inlineData/inline_data in candidate parts.
  // Keep explicit audio paths first, then walk supported response envelopes
  // so harmless envelope changes do not turn a valid synthesis into "missing".
  const candidates = [];
  const add = value => {
    if (typeof value === "string" && value.length >= 100) candidates.push(value);
  };
  add(payload?.output_audio?.data);
  for (const step of payload?.steps || []) {
    if (step?.type && step.type !== "model_output") continue;
    for (const part of step?.content || []) {
      if (part?.type === "audio") add(part.data);
    }
  }
  for (const candidate of payload?.candidates || []) {
    for (const part of candidate?.content?.parts || []) {
      const inline = part?.inlineData || part?.inline_data;
      if (inline && (!inline.mimeType && !inline.mime_type ||
          String(inline.mimeType || inline.mime_type).toLowerCase().startsWith("audio/"))) {
        add(inline.data);
      }
    }
  }
  // Some API revisions wrap the same audio object in output/content/result.
  const seen = new Set();
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (value.type === "audio") add(value.data);
    if (value.output_audio && typeof value.output_audio === "object") add(value.output_audio.data);
    for (const [key, child] of Object.entries(value)) {
      if ((key === "inlineData" || key === "inline_data") && child && typeof child === "object") {
        const mime = String(child.mimeType || child.mime_type || "");
        if (!mime || mime.toLowerCase().startsWith("audio/")) add(child.data);
      } else if (child && typeof child === "object") {
        visit(child, depth + 1);
      }
    }
  };
  visit(payload);
  // A three-scene narration chunk can exceed 8 MB when Gemini returns uncompressed WAV.
  // Keep a bounded 16 MB base64 ceiling per chunk; Android decodes and stores each chunk separately.
  const audio = candidates.find(value => value.length <= 16_000_000);
  if (!audio) {
    if (candidates.length) throw new Error("NARRATION_AUDIO_TOO_LARGE");
    throw new Error("NARRATION_AUDIO_MISSING");
  }
  // Reject obviously malformed base64 before passing it to storage/export.
  if (audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) {
    throw new Error("NARRATION_AUDIO_INVALID_BASE64");
  }
  return audio;
}

async function readGeminiTtsResponse(response) {
  if (!response.ok) throw narrationProviderError(response.status);
  return extractGeminiTtsAudio(await response.json());
}

function narrationRetryDelay(response, attempt) {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter >= 0) return Math.min(1200, retryAfter * 1000);
  return [350, 900][attempt] || 900;
}

async function requestGeminiTtsAudioWithModel(apiKey, text, voice = "Kore", style = "Natural, warm, conversational narrator; varied emphasis and clear pacing.", model = GEMINI_TTS_MODEL) {
  const transcript = String(text || "").trim();
  if (!apiKey || typeof apiKey !== "string") throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  if (!transcript || transcript.length > 5000) throw new Error("NARRATION_TEXT_MUST_BE_1_TO_5000_CHARACTERS");
  if (!GEMINI_TTS_VOICES.has(voice)) throw new Error("NARRATION_VOICE_UNSUPPORTED");
  const delivery = safeText(style, 160) || "Natural, warm, conversational narrator; varied emphasis and clear pacing.";
  const interactionsUrl = "https://generativelanguage.googleapis.com/v1beta/interactions";
  const interactionsBody = {
    model: model,
    input: [{ type: "user_input", content: [{
      type: "text",
      text: transcript,
      annotations: [{ type: "speech_metadata", style: delivery }]
    }]}],
    response_format: { type: "audio" },
    generation_config: { speech_config: [{ voice }] }
  };

  // Keep the preferred expressive Interactions API, but recover from transient
  // upstream 5xx responses before attempting the same model through generateContent.
  let lastTransientStatus = 503;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(interactionsUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(interactionsBody)
    });
    if (response.ok) {
      const audio = await readGeminiTtsResponse(response);
      return { audioBase64: audio, mimeType: "audio/wav", model: model, voice };
    }
    if (response.status === 429 || response.status === 401 || response.status === 403 ||
        !GEMINI_TTS_TRANSIENT_STATUSES.has(response.status)) {
      throw narrationProviderError(response.status);
    }
    lastTransientStatus = response.status;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, narrationRetryDelay(response, attempt)));
  }

  // Same Gemini model, same user-owned key and same free-tier policy; only the
  // documented generateContent transport is used as a recovery path.
  const fallbackResponse = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
    {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{
          text: transcript,
          speechMetadata: { style: delivery }
        }]}],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { voice } }
        }
      })
    }
  );
  if (!fallbackResponse.ok) {
    const status = fallbackResponse.status;
    if (status === 429 || status === 401 || status === 403) throw narrationProviderError(status);
    throw narrationProviderError(GEMINI_TTS_TRANSIENT_STATUSES.has(status) ? status : lastTransientStatus);
  }
  const audio = await readGeminiTtsResponse(fallbackResponse);
  return { audioBase64: audio, mimeType: "audio/wav", model: model, voice };
}


export async function requestGeminiTtsAudio(apiKey, text, voice = "Kore", style = "Natural, warm, conversational narrator; varied emphasis and clear pacing.") {
  try {
    return await requestGeminiTtsAudioWithModel(apiKey, text, voice, style, "gemini-3.8-flash-tts");
  } catch (error) {
    if (String(error?.message || "") !== "NARRATION_FREE_TIER_QUOTA_EXCEEDED") throw error;
    // TTS models have separate project quotas. Try the free Flash-Lite TTS
    // model with the same user-owned key before reporting exhausted quota.
    try {
      return await requestGeminiTtsAudioWithModel(apiKey, text, voice, style, "gemini-3.8-flash-lite-tts");
    } catch (fallbackError) {
      if (String(fallbackError?.message || "") === "NARRATION_FREE_TIER_QUOTA_EXCEEDED") {
        throw new Error("NARRATION_FREE_TIER_QUOTA_EXCEEDED");
      }
      throw fallbackError;
    }
  }
}

async function generateUserNarration(env, userId, body) {
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 5000) throw new Error("NARRATION_TEXT_MUST_BE_1_TO_5000_CHARACTERS");
  const language = validateGeminiTtsLanguage(body?.language);
  const voice = GEMINI_TTS_VOICES.has(body?.voice) ? body.voice : "Kore";
  const style = safeText(body?.style || "Natural, warm, conversational narrator; varied emphasis and clear pacing.", 160);
  const configured = await loadUserProviderCredential(env, userId);
  const credential = [configured.primary, configured.fallback].find(item => item?.provider === "gemini");
  if (!credential) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  return requestGeminiTtsAudio(credential.apiKey, text, voice, style);
}

async function authorizeDraftCleanup(request, env) {
  const expected = String(env.OWNER_MIGRATION_TOKEN || "");
  const supplied = String(request.headers.get("x-owner-migration-token") || "");
  if (expected.length < 32 || supplied.length < 32) return false;
  const [expectedHash, suppliedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(supplied))
  ]);
  const a = new Uint8Array(expectedHash), b = new Uint8Array(suppliedHash);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
const PENDING_DRAFT_CANDIDATE_WHERE =
  "status='ready_for_review' AND review_decision IS NULL AND studio IN ('product','shorts','book') " +
  "AND NOT EXISTS (SELECT 1 FROM user_publish_jobs p WHERE p.user_id=user_jobs.user_id AND p.source_job_id=user_jobs.id) " +
  "AND NOT EXISTS (SELECT 1 FROM user_gumroad_drafts g WHERE g.user_id=user_jobs.user_id AND g.source_job_id=user_jobs.id)";
async function handleDraftCleanup(request, env) {
  if (!await authorizeDraftCleanup(request, env)) return json({ error: "DRAFT_CLEANUP_UNAUTHORIZED" }, 403);
  const counts = await env.DB.prepare(
    "SELECT user_id AS accountId,studio,COUNT(*) AS drafts FROM user_jobs WHERE " +
    PENDING_DRAFT_CANDIDATE_WHERE + " GROUP BY user_id,studio ORDER BY user_id,studio"
  ).all();
  const eligible = counts.results || [];
  const total = eligible.reduce((sum, row) => sum + Number(row.drafts || 0), 0);
  const protectedRows = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM user_jobs WHERE status='ready_for_review' AND review_decision IS NULL " +
    "AND studio IN ('product','shorts','book') AND (" +
    "EXISTS (SELECT 1 FROM user_publish_jobs p WHERE p.user_id=user_jobs.user_id AND p.source_job_id=user_jobs.id) " +
    "OR EXISTS (SELECT 1 FROM user_gumroad_drafts g WHERE g.user_id=user_jobs.user_id AND g.source_job_id=user_jobs.id))"
  ).first();
  if (request.method === "GET") return json({
    ok: true, dryRun: true, eligibleDrafts: total, byAccountAndStudio: eligible,
    protectedLinkedDrafts: Number(protectedRows?.total || 0),
    scope: "unreviewed ready_for_review drafts across product, shorts (including long videos), and book studios; publishing-linked records are protected",
    automationChanged: false
  });
  if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
  if (body?.confirm !== "DELETE_ALL_PENDING_DRAFTS_FOR_ALL_ACCOUNTS") {
    return json({ error: "EXPLICIT_CLEANUP_CONFIRMATION_REQUIRED" }, 400);
  }
  const accountCount = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();
  if (Number(accountCount?.total || 0) < 3) return json({ error: "THREE_PRIVATE_ACCOUNTS_REQUIRED_FOR_GLOBAL_CLEANUP" }, 409);
  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM users u LEFT JOIN user_agent_settings s ON s.user_id=u.id " +
    "WHERE s.user_id IS NULL OR COALESCE(s.automation_paused,0)!=1 OR COALESCE(s.emergency_stop,0)!=0"
  ).first();
  if (Number(active?.total || 0) > 0) return json({ error: "ALL_ACCOUNTS_MUST_REMAIN_PAUSED" }, 409);
  if (total === 0) return json({ ok: true, deletedDrafts: 0, remainingEligibleDrafts: 0, byAccountAndStudio: [], idempotent: true });
  const stamp = now();
  const statements = eligible.map(row => env.DB.prepare(
    "INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)"
  ).bind(row.accountId, "pending_draft_cleanup", JSON.stringify({
    studio: row.studio, eligibleDrafts: Number(row.drafts), scope: "all_accounts_pending_drafts",
    protectedPublishingRecords: true
  }), stamp));
  statements.push(env.DB.prepare("DELETE FROM user_jobs WHERE " + PENDING_DRAFT_CANDIDATE_WHERE));
  const results = await env.DB.batch(statements);
  const deletedDrafts = Number(results[results.length - 1]?.meta?.changes || 0);
  const remaining = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM user_jobs WHERE " + PENDING_DRAFT_CANDIDATE_WHERE
  ).first();
  const remainingEligibleDrafts = Number(remaining?.total || 0);
  return json({
    ok: remainingEligibleDrafts === 0 && deletedDrafts === total,
    deletedDrafts, remainingEligibleDrafts, byAccountAndStudio: eligible,
    protectedLinkedDrafts: Number(protectedRows?.total || 0),
    idempotent: true, automationChanged: false
  }, remainingEligibleDrafts === 0 && deletedDrafts === total ? 200 : 500);
}

export async function loadGumroadOptimizationStatus(env, userId) {
  const rows = await env.DB.prepare(
    "SELECT event,detail_json FROM user_audit_log WHERE user_id=? AND event IN ('gumroad_product_optimization_generated','gumroad_product_listing_optimized') ORDER BY id DESC LIMIT 500"
  ).bind(userId).all();
  const optimizedProductIds = new Set();
  const appliedProductIds = new Set();
  for (const row of rows.results || []) {
    try {
      const details = JSON.parse(row.detail_json || "{}");
      const productId = safeText(details.productId || "", 120);
      if (!productId) continue;
      optimizedProductIds.add(productId);
      if (row.event === "gumroad_product_listing_optimized") appliedProductIds.add(productId);
    } catch { /* Ignore malformed historical audit entries. */ }
  }
  return { optimizedProductIds: [...optimizedProductIds], appliedProductIds: [...appliedProductIds] };
}

async function handleUserApi(request, env, url, user) {
  // Isolated Trading identity handoff. This handler is reached only after the /v2
  // bearer-session gate authenticates the account; never trust a client-supplied user ID.
  const tradingIdentityStaging = url.pathname === "/v2/trading/staging/identity-token";
  if (url.pathname === "/v2/trading/identity-token" || tradingIdentityStaging) {
    // The staging issuer must never be usable from the production Agent Worker.
    if (tradingIdentityStaging && env.APP_ENV !== "staging") return json({ error: "NOT_FOUND" }, 404);
    if (request.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405);
    if (String(env.TRADING_IDENTITY_HMAC_SECRET || "").length < 32) {
      return json({ error: "TRADING_IDENTITY_NOT_CONFIGURED" }, 503);
    }
    try {
      const issued = await createTradingIdentityToken(
        user, env, undefined, tradingIdentityStaging ? { environment: "staging" } : {}
      );
      const audience = tradingIdentityStaging ? "xau-trading-staging" : (env.TRADING_TOKEN_AUDIENCE || "xau-trading");
      return json({ ...issued, tokenType: "Bearer", audience });
    } catch (error) {
      const code = safeText(error?.message || "TRADING_IDENTITY_ISSUE_FAILED", 100);
      return json({ error: code }, code === "TRADING_IDENTITY_SECRET_NOT_CONFIGURED" ? 503 : 500);
    }
  }
  if (url.pathname === "/v2/product-optimizer/status" && request.method === "GET") {
    try { return json({ ok: true, ...(await loadGumroadOptimizationStatus(env, user.id)) }); }
    catch (error) { return json({ error: safeText(error?.message || "PRODUCT_OPTIMIZATION_STATUS_FAILED", 140) }, 502); }
  }
  const productOptimizerAnalyze = url.pathname.match(/^\/v2\/product-optimizer\/products\/([^/]+)\/analyze$/);
  if (productOptimizerAnalyze && request.method === "POST") {
    let productId;
    try { productId = decodeURIComponent(productOptimizerAnalyze[1]); } catch { return json({ error: "GUMROAD_PRODUCT_ID_INVALID" }, 400); }
    try {
      const products = await getGumroadProductsForUser(env, user);
      const product = products.find(item => item.id === productId);
      if (!product) return json({ error: "GUMROAD_PRODUCT_NOT_FOUND_OR_NOT_OWNED" }, 404);
      await env.DB.prepare("UPDATE user_daily_limits SET model_calls=model_calls+1 WHERE user_id=? AND day_local=?")
        .bind(user.id, localClock().date).run();
      const modelOutput = await callModel(env, buildProductOptimizationPrompt(product), 5000, user.id);
      const optimization = validateProductOptimization(modelOutput);
      const timestamp = now();
      await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
        .bind(user.id, "gumroad_product_optimization_generated", JSON.stringify({
          productId, published: product.published, fileAuditStatus: optimization.fileAudit.status
        }), timestamp).run();
      return json({
        ok: true, product, optimization, approvalRequired: true,
        applyEndpoint: "/v2/product-optimizer/products/" + encodeURIComponent(productId) + "/apply",
        note: "This is a proposed listing revision only. Nothing has been changed on Gumroad. Downloadable file contents were not inspected."
      });
    } catch (error) {
      return json({ error: safeText(error?.message || "PRODUCT_OPTIMIZATION_FAILED", 140) }, 502);
    }
  }
  const productOptimizerApply = url.pathname.match(/^\/v2\/product-optimizer\/products\/([^/]+)\/apply$/);
  if (productOptimizerApply && request.method === "PUT") {
    if (request.headers.get("x-product-update-confirmed") !== "true") {
      return json({ error: "EXPLICIT_PRODUCT_UPDATE_APPROVAL_REQUIRED" }, 400);
    }
    let productId, body;
    try {
      productId = decodeURIComponent(productOptimizerApply[1]);
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 12000) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_PRODUCT_UPDATE_REQUEST" }, 400); }
    try {
      const updates = {
        name: body?.title,
        description: body?.description,
        summary: body?.applySummary === true ? body?.customSummary : null,
        tags: body?.applyTags === true ? body?.tags : null,
        price: body?.applyPrice === true ? body?.suggestedPriceMinor : null
      };
      const result = await applyGumroadProductMetadata(env, user, productId, updates);
      return json({ ...result, approvalRecorded: true, tagsRequireManualApplication: true });
    } catch (error) {
      return json({ error: safeText(error?.message || "GUMROAD_PRODUCT_UPDATE_FAILED", 140) }, 502);
    }
  }
  if (url.pathname === "/v2/admin/draft-cleanup") return await handleDraftCleanup(request, env);
  const sceneAssetPrefix = "/v2/scene-visuals/assets/";
  if (url.pathname.startsWith(sceneAssetPrefix) && request.method === "GET") {
    if (!env.SCENE_VISUALS_BUCKET) return json({ error: "SCENE_VISUAL_STORAGE_NOT_CONFIGURED" }, 503);
    let objectKey;
    try { objectKey = decodeURIComponent(url.pathname.slice(sceneAssetPrefix.length)); }
    catch { return json({ error: "SCENE_VISUAL_ASSET_KEY_INVALID" }, 400); }
    if (!objectKey || objectKey.includes("..") || objectKey.startsWith("/") || !objectKey.startsWith(user.id + "/")) {
      return json({ error: "SCENE_VISUAL_ASSET_NOT_FOUND" }, 404);
    }
    const object = await env.SCENE_VISUALS_BUCKET.get(objectKey);
    if (!object || object.customMetadata?.ownerUserId !== user.id) return json({ error: "SCENE_VISUAL_ASSET_NOT_FOUND" }, 404);
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("Cache-Control", "private, max-age=3600");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Disposition", "inline");
    return new Response(object.body, { headers });
  }
  if (url.pathname === "/v2/image-generation/quota" && request.method === "GET") {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS image_generation_daily_usage (day_utc TEXT NOT NULL, user_id TEXT NOT NULL, neurons_reserved REAL NOT NULL DEFAULT 0, images_generated INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY(day_utc,user_id))").run();
    const day = new Date().toISOString().slice(0,10);
    const rows = await env.DB.prepare("SELECT neurons_reserved,images_generated FROM image_generation_daily_usage WHERE day_utc=? AND user_id=?").bind(day,user.id).first();
    const total = await env.DB.prepare("SELECT COALESCE(SUM(neurons_reserved),0) AS neurons_reserved FROM image_generation_daily_usage WHERE day_utc=?").bind(day).first();
    return json({provider:"FLUX.2 Klein 4B",freeOnly:true,dayUtc:day,account:{neuronsReserved:Number(rows?.neurons_reserved||0),imagesGenerated:Number(rows?.images_generated||0),softDailyNeuronAllocation:fluxImageEngineLimits.accountSoftDailyNeurons},shared:{neuronsReserved:Number(total?.neurons_reserved||0),dailyNeuronCap:fluxImageEngineLimits.globalDailyNeurons},paidFallback:false});
  }
  if (url.pathname === "/v2/scene-visuals/generate" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 12000) return json({error:"BODY_TOO_LARGE"},413);
      body = JSON.parse(raw);
    } catch { return json({error:"INVALID_JSON"},400); }
    try {
      const result = await generateFluxSceneImage({
        prompt: body?.prompt,
        sceneIndex: Number(body?.sceneIndex),
        userId: user.id,
        env,
        width: Number(body?.width || 1024),
        height: Number(body?.height || 768),
        referenceAssetKeys: Array.isArray(body?.referenceAssetKeys) ? body.referenceAssetKeys : []
      });
      return json({ok:true,visual:result,freeOnly:true,paidFallback:false});
    } catch (error) {
      const code = safeText(error?.message || "FLUX_IMAGE_GENERATION_FAILED",120);
      const invalidInput = code === "FLUX_PROMPT_INVALID" || code === "FLUX_SCENE_INDEX_INVALID" || code === "FLUX_IMAGE_DIMENSIONS_INVALID" || code === "FLUX_REFERENCE_DIMENSIONS_INVALID" || code === "FLUX_REFERENCE_LIMIT_EXCEEDED" || code === "FLUX_REFERENCE_NOT_FOUND";
      const retryableFluxFailure = code === "FREE_IMAGE_QUOTA_EXHAUSTED" || code === "FLUX_IMAGE_ENGINE_NOT_CONFIGURED" ||
        /(?:429|5\d\d|RATE_LIMIT|TEMPORAR|UNAVAIL|OVERLOAD|QUOTA)/i.test(code);
      if (!invalidInput && retryableFluxFailure && body?.referenceOnly !== true) {
        try {
          const fallback = await submitHordeSceneImage({
            prompt: body?.prompt, sceneIndex: Number(body?.sceneIndex), userId: user.id, env
          });
          return json({ ok: true, visual: fallback, fallbackFrom: "FLUX", freeOnly: true, paidFallback: false }, 202);
        } catch (hordeError) {
          const fallbackCode = safeText(hordeError?.message || "HORDE_IMAGE_GENERATION_FAILED",140);
          return json({ error: "ALL_FREE_IMAGE_PROVIDERS_UNAVAILABLE", fluxError: code, hordeError: fallbackCode, retryable: true, freeOnly: true, paidFallback: false }, 503);
        }
      }
      const status = invalidInput ? 400 : code === "FREE_IMAGE_QUOTA_EXHAUSTED" ? 429 :
        code === "FLUX_IMAGE_ENGINE_NOT_CONFIGURED" ? 503 : 502;
      return json({error:code,freeOnly:true,paidFallback:false},status);
    }
  }
  if (url.pathname === "/v2/scene-visuals/horde" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 12000) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    try {
      const result = await submitHordeSceneImage({
        prompt: body?.prompt,
        sceneIndex: Number(body?.sceneIndex),
        userId: user.id,
        env
      });
      return json({ ok: true, visual: result, freeOnly: true, paidFallback: false }, 202);
    } catch (error) {
      const code = safeText(error?.message || "HORDE_IMAGE_GENERATION_FAILED", 140);
      const status = code === "HORDE_PROMPT_INVALID" || code === "HORDE_SCENE_INDEX_INVALID" ? 400 :
        code === "HORDE_IMAGE_ENGINE_NOT_CONFIGURED" || code === "HORDE_MODEL_CATALOG_UNAVAILABLE" ? 503 :
        code === "HORDE_SHARED_DAILY_CAP_REACHED" ? 429 : 502;
      return json({ error: code, freeOnly: true, paidFallback: false }, status);
    }
  }
  const hordeStatusMatch = url.pathname.match(/^\/v2\/scene-visuals\/horde\/([a-f0-9-]+)$/i);
  if (hordeStatusMatch && request.method === "GET") {
    const row = await env.DB.prepare(
      "SELECT id,horde_request_id AS hordeRequestId,status,scene_index AS sceneIndex,model_name AS modelName,license_expression AS licenseExpression,license_url AS licenseUrl,asset_key AS assetKey,error_code AS errorCode,created_at AS createdAt,updated_at AS updatedAt FROM horde_image_jobs WHERE id=? AND user_id=?"
    ).bind(hordeStatusMatch[1], user.id).first();
    if (!row) return json({ error: "HORDE_IMAGE_JOB_NOT_FOUND" }, 404);
    const asset = row.status === "complete" && row.assetKey ? {
      sceneIndex: Number(row.sceneIndex), provider: "AI Horde", model: row.modelName,
      sourceUrl: "https://aihorde.net/api/v2/generate/status/" + row.hordeRequestId,
      creator: "AI Horde community worker", assetId: row.hordeRequestId, retrievedAt: row.updatedAt,
      licenseName: "AI Horde model license: " + row.licenseExpression, licenseVersion: "model-reference-v2",
      licenseUrl: row.licenseUrl, licenseVerified: true, commercialUse: true, modificationsAllowed: true,
      attributionRequired: true,
      attributionText: "AI Horde model: " + row.modelName + " | Model license: " + row.licenseExpression + " | " + row.licenseUrl,
      assetKey: row.assetKey,
      imageUrl: "/v2/scene-visuals/assets/" + encodeURIComponent(row.assetKey)
    } : null;
    return json({ jobId: row.id, status: row.status, sceneIndex: Number(row.sceneIndex), model: row.modelName, asset, error: row.errorCode || null, updatedAt: row.updatedAt, freeOnly: true, paidFallback: false });
  }
  if (url.pathname === "/v2/scene-visuals" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 8192) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    try {
      const result = await searchCommonsSceneVisuals(body?.scenes, fetch, env, user.id);
      return json(result);
    } catch (error) {
      const code = safeText(error?.message || "SCENE_VISUAL_SEARCH_FAILED", 120);
      const rateLimited = code === "OPENVERSE_RATE_LIMITED" || code === "PIXABAY_RATE_LIMITED";
      const status = code === "SCENE_VISUAL_BRIEFS_INVALID" ? 400 : rateLimited ? 429 : 502;
      return json({
        error: code,
        visualsReady: false,
        retryable: rateLimited,
        ...(rateLimited ? { retryAfterSeconds: Math.max(1, Math.min(300, Number(error?.retryAfterSeconds) || 30)) } : {}),
        ...(Array.isArray(error?.providerDiagnostics) ? { providerDiagnostics: error.providerDiagnostics } : {})
      }, status, rateLimited ? { "retry-after": String(Math.max(1, Math.min(300, Number(error?.retryAfterSeconds) || 30))) } : {});
    }
  }
  if (url.pathname === "/v2/narration" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 8192) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    try {
      const result = await generateUserNarration(env, user.id, body);
      return json(result);
    } catch (error) {
      const code = safeText(error?.message || "NARRATION_GENERATION_FAILED", 120);
      const status = code === "AI_PROVIDER_NOT_CONFIGURED" ? 503 :
        code === "NARRATION_TEXT_MUST_BE_1_TO_5000_CHARACTERS" || code === "NARRATION_VOICE_UNSUPPORTED" ? 400 :
        code.includes("QUOTA_EXCEEDED") ? 429 :
        code.includes("AUTH_OR_FREE_TIER_UNAVAILABLE") ? 403 : 502;
      return json({ error: code }, status);
    }
  }
  if (url.pathname === "/v2/shorts/preferences" && request.method === "GET") {
    const preferences = await loadShortsPreferences(env, user.id);
    const row = await env.DB.prepare("SELECT updated_at FROM user_shorts_preferences WHERE user_id=?").bind(user.id).first();
    return json({ preferences, saved: Boolean(row), updatedAt: row?.updated_at || null });
  }
  if (url.pathname === "/v2/shorts/preferences" && request.method === "PUT") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    let preferences;
    try { preferences = normalizeShortsPreferences(body); }
    catch (error) { return json({ error: safeText(error?.message || "INVALID_SHORTS_PREFERENCES", 120) }, 400); }
    const updatedAt = now();
    await env.DB.prepare("INSERT INTO user_shorts_preferences(user_id,duration_seconds,category_description,language,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET duration_seconds=excluded.duration_seconds,category_description=excluded.category_description,language=excluded.language,updated_at=excluded.updated_at")
      .bind(user.id, preferences.durationSeconds, preferences.categoryDescription, preferences.language, updatedAt).run();
    await env.DB.prepare("INSERT INTO user_youtube_video_preferences(user_id,video_mode,long_duration_minutes,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET video_mode=excluded.video_mode,long_duration_minutes=excluded.long_duration_minutes,updated_at=excluded.updated_at")
      .bind(user.id, preferences.videoMode, preferences.longDurationMinutes, updatedAt).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
      .bind(user.id, "shorts_preferences_saved", JSON.stringify(preferences), updatedAt).run();
    return json({ ok: true, preferences, saved: true, updatedAt });
  }
  if (url.pathname === "/v2/dashboard" && request.method === "GET") {
    return json(await getDashboardSnapshot(env, user.id));
  }
  if (url.pathname === "/v2/research" && request.method === "GET") {
    return json(await getResearchSnapshot());
  }
  if (url.pathname === "/v2/quota-monitor" && request.method === "GET") {
    return json(await getGeminiQuotaMonitor(env, user.id));
  }
  if (url.pathname === "/v2/readiness" && request.method === "GET") {
    const [settings, credentials, migration] = await Promise.all([
      env.DB.prepare("SELECT automation_paused,emergency_stop,selected_provider,fallback_provider,updated_at FROM user_agent_settings WHERE user_id=?")
        .bind(user.id).first(),
      env.DB.prepare("SELECT provider FROM provider_credentials WHERE user_id=? ORDER BY provider")
        .bind(user.id).all(),
      env.DB.prepare("SELECT migrated_at FROM user_migration_state WHERE user_id=? AND migration_key='legacy_owner_v1'")
        .bind(user.id).first()
    ]);
    const availableProviders = (credentials.results || []).map(row => row.provider);
    const selectedProvider = settings?.selected_provider || "gemini";
    const providerConfigured = selectedProvider === "gemini" && availableProviders.includes("gemini") && env.GEMINI_FREE_TIER_ONLY === "true";
    const automationPaused = !settings || Number(settings.automation_paused) !== 0 || Number(settings.emergency_stop) !== 0;
    const emergencyStop = !settings || Number(settings.emergency_stop) !== 0;
    const encryptionKeyValid = hasValidCredentialEncryptionKey(env);
    return json({
      ok: true,
      account: { id: user.id, email: user.email, emailVerified: true },
      backend: { databaseBound: Boolean(env.DB), encryptionKeyValid },
      aiCostPolicy: { mode: "free_only", openaiApiEnabled: false, geminiFreeTierOnlyFlagSet: env.GEMINI_FREE_TIER_ONLY === "true", googleCloudBillingStatus: "not_verifiable_by_worker" },
      provider: {
        selected: selectedProvider,
        fallback: settings?.fallback_provider || null,
        available: availableProviders,
        configured: providerConfigured
      },
      automation: { paused: automationPaused, emergencyStop },
      ownerMigration: { completed: Boolean(migration), migratedAt: migration?.migrated_at || null, legacyGeminiKeyAvailable: Boolean(env.GEMINI_API_KEY) && !Boolean(migration) },
      readyForGeneration: Boolean(env.DB && encryptionKeyValid && providerConfigured && !automationPaused)
    });
  }
  if (url.pathname === "/v2/trading/market" && request.method === "GET") {
    return json(await getXauMarketSnapshot());
  }
  if (url.pathname === "/v2/trading/personal-market" && request.method === "GET") {
    const personalUserId = String(env.XAU_PERSONAL_USER_ID || "").trim();
    if (!personalUserId || user.id !== personalUserId) {
      return json({ error: "PERSONAL_MARKET_NOT_ENABLED_FOR_ACCOUNT" }, 403);
    }
    if (!env.TWELVE_DATA_API_KEY) {
      return json({ available: false, status: "not_configured", source: "TWELVE_DATA_PERSONAL",
        signal: "NO_TRADE", signalReason: "The personal Twelve Data Worker secret is not configured." }, 503);
    }
    return json(await getPersonalTwelveDataSnapshot(env.TWELVE_DATA_API_KEY));
  }
  if (url.pathname === "/v2/owner-migration" && request.method === "POST") {
    return migrateOwnerData(request, env, user);
  }
  if (url.pathname === "/v2/control" && request.method === "GET") {
    const row = await env.DB.prepare("SELECT automation_paused,emergency_stop,updated_at FROM user_agent_settings WHERE user_id=?")
      .bind(user.id).first();
    return json({ automationPaused: !row || Number(row.automation_paused) !== 0 || Number(row.emergency_stop) !== 0,
      emergencyStop: !row || Number(row.emergency_stop) !== 0, updatedAt: row?.updated_at || null });
  }
  if (url.pathname === "/v2/control" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    if (!body || typeof body.paused !== "boolean") return json({ error: "PAUSED_MUST_BE_BOOLEAN" }, 400);
    const current = await env.DB.prepare("SELECT emergency_stop FROM user_agent_settings WHERE user_id=?").bind(user.id).first();
    const emergencyStop = typeof body.emergencyStop === "boolean" ? body.emergencyStop : Number(current?.emergency_stop || 0) !== 0;
    if (Number(current?.emergency_stop || 0) !== 0 && !emergencyStop && body.clearEmergencyStop !== true) return json({ error: "CLEAR_EMERGENCY_STOP_EXPLICITLY" }, 409);
    if (emergencyStop && !body.paused) return json({ error: "EMERGENCY_STOP_REQUIRES_PAUSED" }, 409);
    const paused = body.paused || emergencyStop;
    await env.DB.prepare("UPDATE user_agent_settings SET automation_paused=?,emergency_stop=?,updated_at=? WHERE user_id=?")
      .bind(paused ? 1 : 0, emergencyStop ? 1 : 0, now(), user.id).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
      .bind(user.id, emergencyStop ? "emergency_stop_changed" : "automation_pause_changed", JSON.stringify({ paused, emergencyStop }), now()).run();
    return json({ ok: true, automationPaused: paused, emergencyStop });
  }
  if (url.pathname === "/v2/sales" && request.method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT id,entry_type AS entryType,amount_minor AS amountMinor,currency,channel,external_ref AS externalRef,source,occurred_at AS occurredAt,note,created_at AS createdAt " +
      "FROM user_sales_entries WHERE user_id=? ORDER BY occurred_at DESC,created_at DESC LIMIT 200"
    ).bind(user.id).all();
    const totals = new Map();
    for (const row of rows.results || []) {
      const current = totals.get(row.currency) || { currency: row.currency, salesMinor: 0, refundsMinor: 0, feesMinor: 0, expensesMinor: 0, netMinor: 0 };
      const amount = Number(row.amountMinor);
      if (row.entryType === "sale") current.salesMinor += amount;
      if (row.entryType === "refund") current.refundsMinor += amount;
      if (row.entryType === "fee") current.feesMinor += amount;
      if (row.entryType === "expense") current.expensesMinor += amount;
      current.netMinor = current.salesMinor - current.refundsMinor - current.feesMinor - current.expensesMinor;
      totals.set(row.currency, current);
    }
    return json({ entries: rows.results || [], totals: [...totals.values()], actualOnly: true, note: "Only actual entries recorded or imported are included; estimates and unverified revenue are excluded." });
  }
  if (url.pathname === "/v2/sales" && request.method === "POST") {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    const entryType = ["sale", "refund", "fee", "expense"].includes(body?.entryType) ? body.entryType : "";
    const amountMinor = Number(body?.amountMinor);
    const currency = String(body?.currency || "").toUpperCase();
    const channel = safeText(body?.channel, 80);
    const source = body?.source === "imported" ? "imported" : body?.source === "manual" || body?.source == null ? "manual" : "";
    const occurredAt = safeText(body?.occurredAt, 40);
    const externalRef = safeText(body?.externalRef, 160) || null;
    const note = safeText(body?.note, 500);
    if (!entryType || !Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > 100000000000 ||
        !/^[A-Z]{3}$/.test(currency) || !channel || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(occurredAt) ||
        !source || (source === "imported" && !externalRef)) return json({ error: "INVALID_SALES_ENTRY" }, 400);
    const entryId = id();
    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO user_sales_entries(id,user_id,entry_type,amount_minor,currency,channel,external_ref,source,occurred_at,note,created_at) " +
      "VALUES(?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(entryId, user.id, entryType, amountMinor, currency, channel, externalRef, source, occurredAt, note, now()).run();
    const created = Number(inserted.meta?.changes || 0) === 1;
    if (created) {
      await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
        .bind(user.id, "sales_entry_recorded", JSON.stringify({ entryType, amountMinor, currency, channel, source }), now()).run();
    }
    return json({ ok: true, created, duplicateIgnored: !created, entryId: created ? entryId : null }, created ? 201 : 200);
  }
  if (url.pathname === "/v2/schedule" && request.method === "GET") {
    const local = localClock();
    const tasks = await env.DB.prepare("SELECT id,local_date AS localDate,studio,topic,status,error_code AS errorCode,job_id AS jobId,created_at AS createdAt,finished_at AS finishedAt FROM user_scheduled_tasks WHERE user_id=? ORDER BY created_at DESC LIMIT 10")
      .bind(user.id).all();
    const sharedState = await env.DB.prepare("SELECT next_studio,active_studio,active_task_id,active_user_id,updated_at FROM shared_automation_state WHERE id=1").first();
    const latestJob = await env.DB.prepare("SELECT id,studio,status,title,error_code AS errorCode,created_at AS createdAt,updated_at AS updatedAt FROM user_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 1")
      .bind(user.id).first();
    return json({ localDate: local.date,
      sequential: true, scheduleMode: "continuous", automationMode: "continuous_shared_sequence",
      nextStudio: sharedState?.active_studio || sharedState?.next_studio || "product",
      activeTask: Boolean(sharedState?.active_task_id), activeTaskId: sharedState?.active_user_id === user.id ? sharedState?.active_task_id || null : null,
      latestTask: (tasks.results || [])[0] || null,
      tasks: tasks.results || [], latestJob: latestJob || null });
  }
  if (url.pathname === "/v2/schedule/overview" && request.method === "GET") {
    const state = await env.DB.prepare("SELECT * FROM shared_automation_state WHERE id=1").first();
    const sequenceState = await env.DB.prepare("SELECT sequence_position FROM shared_automation_sequence WHERE id=1").first();
    if (!state || !sequenceState) return json({ timezone: "Asia/Riyadh", updatedAt: now(), active: null, queue: [], note: "Shared sequence status is not configured yet." });
    const durationRows = await env.DB.prepare(
      "SELECT studio,started_at AS startedAt,finished_at AS finishedAt FROM user_scheduled_tasks " +
      "WHERE status='completed' AND started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 60"
    ).all();
    const samples = { product: [], shorts: [], book: [] };
    for (const row of durationRows.results || []) {
      const began = Date.parse(row.startedAt || "");
      const ended = Date.parse(row.finishedAt || "");
      if (Number.isFinite(began) && Number.isFinite(ended) && ended > began && samples[row.studio]) samples[row.studio].push(ended - began);
    }
    const median = {};
    for (const studio of ["product", "shorts", "book"]) {
      const values = samples[studio].sort((a,b)=>a-b);
      median[studio] = values.length ? values[Math.floor(values.length / 2)] : null;
    }
    const accountNumberSql = "(SELECT COUNT(*) FROM users prior WHERE prior.created_at < account.created_at OR (prior.created_at=account.created_at AND prior.id<=account.id))";
    const rows = await env.DB.prepare(
      "SELECT task.id,task.user_id AS userId,task.studio,task.status,task.local_date AS localDate,task.started_at AS startedAt,task.created_at AS createdAt,task.error_code AS errorCode,task.reason," + accountNumberSql + " AS accountNumber " +
      "FROM user_scheduled_tasks task JOIN users account ON account.id=task.user_id " +
      "JOIN user_agent_settings settings ON settings.user_id=task.user_id " +
      "JOIN provider_credentials credentials ON credentials.user_id=task.user_id AND credentials.provider='gemini' " +
      "WHERE task.status IN ('queued','running') AND settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
      "AND (task.reason LIKE 'SEQUENCE_STEP:%' OR task.reason LIKE 'SEQUENCE_V2_STEP:%' OR task.reason LIKE 'MONTHLY_EBOOK_BATCH:%' OR task.error_code='WAITING_FOR_FREE_QUOTA' OR task.error_code LIKE 'PROVIDER_REQUEST_FAILED_5%') " +
      "AND (?='' OR task.user_id=?) " +
      "ORDER BY CASE WHEN task.status='running' THEN 0 WHEN task.reason LIKE 'MONTHLY_EBOOK_BATCH:%' THEN 1 WHEN task.reason LIKE 'SEQUENCE_STEP:%' OR task.reason LIKE 'SEQUENCE_V2_STEP:%' THEN 2 ELSE 3 END,task.created_at ASC LIMIT 8"
    ).bind(state.batch_user_id || "", state.batch_user_id || "").all();
    let queueRows = (rows.results || []).filter(row => row.id !== state.active_task_id);
    let inferredNext = false;
    if (!queueRows.length && !state.active_task_id) {
      const accounts = await env.DB.prepare(
        "SELECT settings.user_id AS userId,users.created_at AS createdAt,users.id AS accountId " +
        "FROM user_agent_settings settings JOIN users ON users.id=settings.user_id " +
        "JOIN provider_credentials credentials ON credentials.user_id=settings.user_id AND credentials.provider='gemini' " +
        "WHERE settings.selected_provider='gemini' AND settings.automation_paused=0 AND settings.emergency_stop=0 " +
        "ORDER BY CASE WHEN settings.user_id=? THEN 0 WHEN settings.user_id=? THEN 2 ELSE 1 END,settings.updated_at ASC"
      ).bind(state.batch_user_id || "", state.last_user_id || "").all();
      for (const candidate of accounts.results || []) {
        const position = await nextSharedDailySequencePosition(env, candidate.userId, 0);
        if (position === null) continue;
        const studioStep = SEQUENCE_STEPS[position] || "product";
        const studio = studioStep === "long" ? "shorts" : studioStep;
        const accountNumber = await env.DB.prepare(
          "SELECT COUNT(*) AS n FROM users prior WHERE prior.created_at < ? OR (prior.created_at=? AND prior.id<=?)"
        ).bind(candidate.createdAt, candidate.createdAt, candidate.accountId).first();
        queueRows = [{
          userId: candidate.userId, studio, status: "next", localDate: localClock().date,
          startedAt: null, createdAt: null, accountNumber: Number(accountNumber?.n || 1),
          reason: "NEXT_SHARED_SEQUENCE_STEP", errorCode: null
        }];
        inferredNext = true;
        break;
      }
    }
    const nowMs = Date.now();
    let cursor = nowMs;
    const activeTask = state.active_task_id
      ? await env.DB.prepare(
          "SELECT task.id,task.user_id AS userId,task.studio,task.started_at AS startedAt,task.status,task.local_date AS localDate," + accountNumberSql + " AS accountNumber " +
          "FROM user_scheduled_tasks task JOIN users account ON account.id=task.user_id WHERE task.id=? AND task.user_id=?"
        ).bind(state.active_task_id, state.active_user_id || "").first()
      : null;
    const activeDuration = activeTask ? median[activeTask.studio] : null;
    const activeEnd = activeTask?.startedAt && activeDuration
      ? Date.parse(activeTask.startedAt) + activeDuration : nowMs;
    if (activeTask) cursor = Math.max(nowMs, activeEnd);
    const nextCronTick = (value) => {
      const date = new Date(value);
      date.setUTCMinutes(Math.floor(date.getUTCMinutes() / 15) * 15 + 15, 0, 0);
      return date.getTime();
    };
    cursor = nextCronTick(cursor);
    const queue = [];
    for (const row of queueRows) {
      const duration = median[row.studio];
      const startAt = row.status === "running" ? row.startedAt : new Date(cursor).toISOString();
      const approvalAt = startAt && duration ? new Date(Date.parse(startAt) + duration).toISOString() : null;
      queue.push({
        account: "Account " + row.accountNumber,
        isYourAccount: row.userId === user.id,
        studio: row.studio,
        status: row.status === "running" ? "running" : (inferredNext ? "next" : "waiting"),
        localDate: row.localDate,
        estimatedStartAt: startAt,
        estimatedApprovalAt: approvalAt,
        estimateBasis: duration ? "recent median generation time and 15-minute Worker cadence" : "no reliable recent duration sample",
        timingIsApproximate: true,
        waitingReason: row.errorCode || null
      });
      if (row.status !== "running") cursor += Math.max(15 * 60 * 1000, duration || 15 * 60 * 1000);
    }
    return json({
      timezone: "Asia/Riyadh",
      updatedAt: now(),
      cronIntervalMinutes: 15,
      sequencePosition: Number(sequenceState.sequence_position || 0),
      active: activeTask ? {
        account: "Account " + activeTask.accountNumber,
        isYourAccount: activeTask.userId === user.id,
        studio: activeTask.studio,
        startedAt: activeTask.startedAt || null
      } : null,
      queue,
      note: "This view reads the live shared scheduler state and its queued sequence tasks. If no task has been created yet, it shows the next eligible account and sequence step. Times are approximate and may change due to research, rendering, Worker execution, free-tier quota or provider availability."
    });
  }
  if (url.pathname === "/v2/jobs" && request.method === "GET") {
    const studio = url.searchParams.get("studio");
    const visibleJobsSql = "SELECT id,studio,status,title,summary,review_decision AS reviewDecision,error_code AS errorCode,created_at AS createdAt,updated_at AS updatedAt " +
      "FROM user_jobs WHERE user_id=? AND NOT EXISTS (" +
      "SELECT 1 FROM user_publish_jobs published WHERE published.user_id=user_jobs.user_id " +
      "AND published.source_job_id=user_jobs.id AND published.status='published' " +
      "AND ((user_jobs.studio='product' AND published.platform='gumroad') OR (user_jobs.studio='shorts' AND published.platform='youtube'))) " +
      "AND NOT (user_jobs.studio='product' AND EXISTS (" +
      "SELECT 1 FROM user_gumroad_drafts gumroad WHERE gumroad.user_id=user_jobs.user_id " +
      "AND gumroad.source_job_id=user_jobs.id AND gumroad.status='published')) ";
    const rows = studio && ALLOWED_STUDIOS.has(studio)
      ? await env.DB.prepare(visibleJobsSql + "AND studio=? ORDER BY created_at DESC LIMIT 30").bind(user.id, studio).all()
      : await env.DB.prepare(visibleJobsSql + "ORDER BY created_at DESC LIMIT 30").bind(user.id).all();
    if (url.searchParams.get("summary") === "1") return json({ jobs: rows.results || [] });
    const jobs = [];
    for (const row of rows.results || []) jobs.push(await getJob(env, row.id, user.id));
    return json({ jobs });
  }
  if (url.pathname === "/v2/jobs" && request.method === "POST") return json({ error: "MANUAL_GENERATION_DISABLED_AUTONOMOUS_QUEUE_ONLY" }, 403);
  const exportMatch = url.pathname.match(new RegExp("^/v2/jobs/([a-f0-9-]+)/export-verification$", "i"));
  if (exportMatch && request.method === "POST") {
    if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/zip")) return json({ error: "ZIP_PRODUCT_FILE_REQUIRED" }, 415);
    // Authorize the account-owned job before reading an attacker-controlled archive.
    const job = await env.DB.prepare("SELECT id,studio,status,artifact_json,qa_json FROM user_jobs WHERE id=? AND user_id=?")
      .bind(exportMatch[1], user.id).first();
    if (!job) return json({ error: "JOB_NOT_FOUND" }, 404);
    if (job.studio !== "product" || job.status !== "ready_for_review") return json({ error: "PRODUCT_EXPORT_NOT_ALLOWED" }, 409);
    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > 50 * 1024 * 1024) return json({ error: "PRODUCT_EXPORT_SIZE_INVALID" }, 413);
    let report;
    try { report = await inspectProductZip(await readRequestBodyAtMost(request, 50 * 1024 * 1024)); }
    catch (error) { return json({ error: safeText(error?.message || "PRODUCT_EXPORT_INVALID", 120) }, 400); }
    let artifact;
    try { artifact = JSON.parse(job.artifact_json || "{}"); } catch { return json({ error: "ARTIFACT_INVALID" }, 409); }
    const output = artifact.output || {};
    const files = Array.isArray(output.files) ? output.files : [];
    const expected = ["README.md", "product/cover.jpg", ...productExportFileNames(files).map(name => "product/" + name)];
    // The Android exporter adds this generated workbook for budget-themed products.
    // Keep the server-side manifest in lockstep with the exact client export rules.
    const budgetText = [output.title, output.customerProblem, output.listingDescription, output.summary]
      .join(" ").toLowerCase();
    if (budgetText.includes("budget") || budgetText.includes("budgeting")) {
      expected.push("product/Zero-Friction-Budget-Workbook.xlsx");
    }
    if (files.length < 2 || expected.length !== report.entries.length || expected.some(name => !report.entries.includes(name))) {
      return json({ error: "EXPORT_MANIFEST_DOES_NOT_MATCH_APPROVED_ARTIFACT" }, 409);
    }
    const verifiedAt = now();
    artifact.exportVerification = { sha256: report.sha256, bytes: report.bytes, entries: expected, verifiedAt };
    const qa = Array.isArray(artifact.qualityChecks) ? artifact.qualityChecks : [];
    const check = qa.find(item => item?.check === "final_deliverable_export");
    if (check) { check.passed = true; check.detail = "Worker inspected the uploaded ZIP structure and local headers, matched every file to the approved artifact manifest, and computed SHA-256 from the uploaded bytes."; }
    else qa.push({ check: "final_deliverable_export", passed: true, detail: "Worker inspected the uploaded ZIP and matched it to the approved artifact manifest." });
    artifact.qualityChecks = qa;
    await env.DB.prepare("UPDATE user_jobs SET artifact_json=?,qa_json=?,updated_at=? WHERE id=? AND user_id=?")
      .bind(JSON.stringify(artifact), JSON.stringify(qa), verifiedAt, job.id, user.id).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, job.id, "product_export_verified", JSON.stringify({ bytes: report.bytes, sha256: report.sha256, entries: report.entries.length }), verifiedAt).run();
    return json({ ok: true, verified: true, qualityChecks: qa, exportVerification: artifact.exportVerification });
  }
  const deleteMatch = url.pathname.match(/^\/v2\/jobs\/([a-f0-9-]+)$/i);
  if (deleteMatch && request.method === "DELETE") {
    const jobId = deleteMatch[1];
    const existing = await env.DB.prepare(
      "SELECT id,studio,status,review_decision FROM user_jobs WHERE id=? AND user_id=?"
    ).bind(jobId, user.id).first();
    if (!existing) return json({ error: "JOB_NOT_FOUND" }, 404);
    if (existing.status !== "ready_for_review" || ![null, "", "approved"].includes(existing.review_decision)) {
      return json({ error: "JOB_NOT_ELIGIBLE_FOR_DELETION" }, 409);
    }
    const removed = await env.DB.prepare(
      "DELETE FROM user_jobs WHERE id=? AND user_id=? AND status='ready_for_review' " +
      "AND (review_decision IS NULL OR review_decision='' OR review_decision='approved') " +
      "AND NOT EXISTS (SELECT 1 FROM user_publish_jobs p WHERE p.user_id=user_jobs.user_id AND p.source_job_id=user_jobs.id) " +
      "AND NOT EXISTS (SELECT 1 FROM user_gumroad_drafts g WHERE g.user_id=user_jobs.user_id AND g.source_job_id=user_jobs.id)"
    ).bind(jobId, user.id).run();
    if (Number(removed.meta?.changes || 0) !== 1) {
      return json({ error: "JOB_PROTECTED_OR_ALREADY_CHANGED" }, 409);
    }
    await env.DB.prepare(
      "INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,NULL,?,?,?)"
    ).bind(user.id, "content_draft_deleted", JSON.stringify({
      jobId, studio: existing.studio, previousReviewDecision: existing.review_decision || null,
      note: "User deleted one draft from Approval Center; publishing-linked records are protected."
    }), now()).run();
    return json({ ok: true, deleted: true, jobId, publishingAuthorized: false });
  }
  const match = url.pathname.match(new RegExp("^/v2/jobs/([a-f0-9-]+)(?:/(review))?$", "i"));
  if (match && request.method === "GET" && !match[2]) {
    const job = await getJob(env, match[1], user.id);
    return job ? json({ job }) : json({ error: "NOT_FOUND" }, 404);
  }
  if (match && request.method === "POST" && match[2]) {
    let body;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return json({ error: "BODY_TOO_LARGE" }, 413);
      body = JSON.parse(raw);
    } catch { return json({ error: "INVALID_JSON" }, 400); }
    const decision = body?.decision === "approve" ? "approved" : body?.decision === "reject" ? "rejected" : "";
    if (!decision) return json({ error: "INVALID_REVIEW_DECISION" }, 400);
    const existing = await env.DB.prepare("SELECT status,studio,title,summary,artifact_json,review_decision FROM user_jobs WHERE id=? AND user_id=?").bind(match[1], user.id).first();
    if (!existing || existing.status !== "ready_for_review" || existing.review_decision) return json({ error: "JOB_NOT_READY_FOR_REVIEW" }, 409);
    const reviewedAt = now();
    const reviewUpdate = await env.DB.prepare("UPDATE user_jobs SET status=?,review_decision=?,reviewed_at=?,updated_at=? WHERE id=? AND user_id=? AND status='ready_for_review' AND review_decision IS NULL")
      .bind(decision === "approved" ? "ready_for_review" : "rejected", decision, reviewedAt, reviewedAt, match[1], user.id).run();
    if (Number(reviewUpdate.meta?.changes || 0) !== 1) return json({ error: "JOB_ALREADY_REVIEWED" }, 409);
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, match[1], "content_reviewed", JSON.stringify({ decision, note: "Approval covers content review only; it does not authorize publishing." }), now()).run();
    let replacement = null;
    let replacementReason = null;
    if (decision === "rejected") {
      const settings = await env.DB.prepare("SELECT emergency_stop,automation_paused FROM user_agent_settings WHERE user_id=?").bind(user.id).first();
      const provider = await env.DB.prepare("SELECT provider FROM provider_credentials WHERE user_id=? AND provider='gemini'").bind(user.id).first();
      const blockedReason = rejectionReplacementBlockReason(settings, provider);
      if (blockedReason) {
        replacementReason = blockedReason;
      } else {
        let rejectedArtifact = {};
        try { rejectedArtifact = JSON.parse(existing.artifact_json || "{}"); } catch {}
        const rejectedOutput = rejectedArtifact.output || {};
        const replacementMode = existing.studio === "shorts" && (rejectedOutput.videoMode === "long" || rejectedOutput.format === "youtube_long") ? "long" : existing.studio;
        const replacementStart = replacementMode === "product" ? 0 : replacementMode === "shorts" ? 1 : 2;
        const replacementPosition = await nextSharedDailySequencePosition(env, user.id, replacementStart, match[1]);
        if (replacementPosition === null || SEQUENCE_STEPS[replacementPosition] !== replacementMode) {
          replacementReason = "DAILY_24_HOUR_GENERATION_LIMIT_REACHED";
        } else {
        const avoidPrevious = JSON.stringify({ title: existing.title, summary: existing.summary, topic: rejectedOutput.topic || rejectedOutput.title || "" });
        const replacementJob = {
          id: id(), user_id: user.id, studio: existing.studio,
          // Long-form jobs are stored in the Shorts studio; preserve the rejected
          // job's actual mode explicitly so replacement generation cannot become a Short.
          forceLongVideo: replacementMode === "long",
          triggerType: "daily_schedule", topicHint: "", avoidPrevious, status: "queued", title: "", summary: ""
        };
        await env.DB.prepare("INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)")
          .bind(replacementJob.id, user.id, replacementJob.studio, "daily_schedule", "queued", now(), now()).run();
        await auditJob(env, replacementJob, "rejection_replacement_created", { rejectedJobId: match[1], studio: existing.studio });
        await generateJob(env, replacementJob);
        replacement = await getJob(env, replacementJob.id, user.id);
        if (replacement?.status !== "ready_for_review") replacementReason = replacement?.errorCode || "REPLACEMENT_GENERATION_FAILED";
        }
      }
    }
    const replacementQueued = replacement?.status === "ready_for_review";
    return json({ ok: true, decision, replacementQueued, replacement, replacementReason, publishingAuthorized: false });
  }
  return json({ error: "NOT_FOUND" }, 404);
}
function credentialEncryptionKeyDecodedBytes(env) {
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) return 0;
  try { return atob(env.USER_CREDENTIALS_ENCRYPTION_KEY).length; }
  catch { return -1; }
}
function hasValidCredentialEncryptionKey(env) {
  return credentialEncryptionKeyDecodedBytes(env) === 32;
}
async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/connect" && request.method === "GET") return oauthConnectPage();
  if (url.pathname === "/setup-passphrases" && request.method === "GET") return passphraseSetupPage();
  // Resolve account-auth routes first. All /v2 routes, including publishing
  // connect/status endpoints, must pass through the same authenticated-user
  // gate before routePublishing sees them. Calling routePublishing with a null
  // user first caused it to return a generic UNAUTHORIZED response and bypass
  // the safe session diagnostic below.
  const accountResponse = await routeUserAuth(request, env, url);
  if (accountResponse) return accountResponse;
  if (url.pathname.startsWith("/v2/")) {
    const user = await authenticateUser(request, env);
    if (!user) return json({ error: "UNAUTHORIZED", diagnostic: await sessionRejectionCode(request, env) }, 401);
    const publishingResponse = await routePublishing(request, env, url, user);
    if (publishingResponse) return publishingResponse;
    return handleUserApi(request, env, url, user);
  }
  // OAuth callbacks and other public publishing routes are intentionally
  // handled without a signed-in app session; /v2 endpoints never reach here.
  const publicPublishingResponse = await routePublishing(request, env, url, null);
  if (publicPublishingResponse) return publicPublishingResponse;
  if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, service: "MyEarning AI Agent", configured: Boolean(env.DB && hasValidCredentialEncryptionKey(env)), legacyConfigured: Boolean(env.APP_ACCESS_TOKEN && env.GEMINI_API_KEY && env.DB), diagnostics: { databaseBound: Boolean(env.DB), encryptionKeyPresent: Boolean(env.USER_CREDENTIALS_ENCRYPTION_KEY), encryptionKeyValid: hasValidCredentialEncryptionKey(env), encryptionKeyDecodedBytes: credentialEncryptionKeyDecodedBytes(env) } });
  if (!await authorized(request, env)) return json({ error: "UNAUTHORIZED" }, 401);
  if (url.pathname === "/v1/schedule" && request.method === "GET") {
    const local = localClock();
    const tasks = await env.DB.prepare("SELECT id,studio,topic,priority,status,error_code,job_id FROM scheduled_tasks WHERE local_date=? ORDER BY priority DESC,created_at ASC").bind(local.date).all();
    const run = await env.DB.prepare("SELECT status,planned_at,completed_at,report_json FROM daily_runs WHERE local_date=?").bind(local.date).first();
    return json({ localDate: local.date, scheduleMode: "continuous", sequential: true, planStatus: run?.status || "not_started", plannedAt: run?.planned_at || null, completedAt: run?.completed_at || null, tasks: tasks.results || [], report: run?.report_json ? JSON.parse(run.report_json) : null });
  }
  if (url.pathname === "/v1/control" && request.method === "GET") {
    const row = await env.DB.prepare("SELECT automation_paused,emergency_stop,updated_at FROM agent_settings WHERE id=1").first();
    return json({ automationPaused: !row || Number(row.automation_paused) !== 0 || Number(row.emergency_stop) !== 0, emergencyStop: !row || Number(row.emergency_stop) !== 0, updatedAt: row?.updated_at || null });
  }
  if (url.pathname === "/v1/control" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
    if (typeof body.paused !== "boolean") return json({ error: "PAUSED_MUST_BE_BOOLEAN" }, 400);
    const current = await env.DB.prepare("SELECT emergency_stop FROM agent_settings WHERE id=1").first();
    const emergencyStop = typeof body.emergencyStop === "boolean" ? body.emergencyStop : Number(current?.emergency_stop || 0) !== 0;
    if (Number(current?.emergency_stop || 0) !== 0 && !emergencyStop && body.clearEmergencyStop !== true) return json({ error: "CLEAR_EMERGENCY_STOP_EXPLICITLY" }, 409);
    if (emergencyStop && !body.paused) return json({ error: "EMERGENCY_STOP_REQUIRES_PAUSED" }, 409);
    const paused = body.paused || emergencyStop;
    await env.DB.prepare("UPDATE agent_settings SET automation_paused=?,emergency_stop=?,updated_at=? WHERE id=1")
      .bind(paused ? 1 : 0, emergencyStop ? 1 : 0, now()).run();
    await audit(env, null, emergencyStop ? "emergency_stop_changed" : "automation_pause_changed", { paused, emergencyStop });
    return json({ ok: true, automationPaused: paused, emergencyStop });
  }
  if (url.pathname === "/v1/jobs" && request.method === "GET") {
    const studio = url.searchParams.get("studio");
    if (url.searchParams.get("summary") === "1") {
      const rows = studio && ALLOWED_STUDIOS.has(studio)
        ? await env.DB.prepare("SELECT id,studio,status,title,summary,review_decision,error_code,created_at,updated_at FROM jobs WHERE studio=? ORDER BY created_at DESC LIMIT 30").bind(studio).all()
        : await env.DB.prepare("SELECT id,studio,status,title,summary,review_decision,error_code,created_at,updated_at FROM jobs ORDER BY created_at DESC LIMIT 30").all();
      return json({ jobs: (rows.results || []).map(row => ({
        id: row.id, studio: row.studio, status: row.status, title: row.title, summary: row.summary,
        reviewDecision: row.review_decision, errorCode: row.error_code, createdAt: row.created_at, updatedAt: row.updated_at
      })) });
    }
    const rows = studio && ALLOWED_STUDIOS.has(studio)
      ? await env.DB.prepare("SELECT id FROM jobs WHERE studio=? ORDER BY created_at DESC LIMIT 30").bind(studio).all()
      : await env.DB.prepare("SELECT id FROM jobs ORDER BY created_at DESC LIMIT 30").all();
    const jobs = [];
    for (const row of rows.results || []) jobs.push(await getJob(env, row.id));
    return json({ jobs });
  }
  if (url.pathname === "/v1/jobs" && request.method === "POST") return json({ error: "MANUAL_GENERATION_DISABLED_AUTONOMOUS_QUEUE_ONLY" }, 403);
  const match = url.pathname.match(/^\/v1\/jobs\/([a-f0-9-]+)(?:\/(review))?$/i);
  if (match && request.method === "GET" && !match[2]) {
    const job = await getJob(env, match[1]);
    return job ? json({ job }) : json({ error: "NOT_FOUND" }, 404);
  }
  if (match && request.method === "POST" && match[2]) {
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
    const decision = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : "";
    if (!decision) return json({ error: "INVALID_REVIEW_DECISION" }, 400);
    const existing = await env.DB.prepare("SELECT status FROM jobs WHERE id=?").bind(match[1]).first();
    if (!existing || existing.status !== "ready_for_review") return json({ error: "JOB_NOT_READY_FOR_REVIEW" }, 409);
    await env.DB.prepare("UPDATE jobs SET status=?,review_decision=?,reviewed_at=?,updated_at=? WHERE id=?")
      .bind(decision === "approved" ? "ready_for_review" : "rejected", decision, now(), now(), match[1]).run();
    await audit(env, match[1], "content_reviewed", { decision, note: "Approval covers content review only; it does not authorize publishing." });
    return json({ ok: true, decision, publishingAuthorized: false });
  }
  return json({ error: "NOT_FOUND" }, 404);
}
export default {
  fetch: handle,
  async scheduled(event, env, ctx) {
    if (!env.DB || env.GEMINI_FREE_TIER_ONLY !== "true") return;
    ctx.waitUntil(env.DB.prepare("DELETE FROM auth_rate_limits WHERE window_started_at < unixepoch()-86400").run().catch(() => undefined));
    ctx.waitUntil(processHordeImageQueue(env).then(result => {
      if (result.processed) console.log(JSON.stringify({ event: "horde_image_queue", ...result }));
    }).catch(error => console.error(JSON.stringify({ event: "horde_image_queue_failed", errorCode: safeText(error?.message || "HORDE_QUEUE_FAILED", 120) }))));
    // Use the shared Product → Product → Short → Long Video sequence for every account.
    // Two eBooks per account are queued separately every 30 days. Active work is
    // preserved across Cron runs and quota-paused work resumes on the next local day.
    ctx.waitUntil((async () => {
      try {
        const result = await runSharedSequence(env);
        console.log(JSON.stringify({ event: "automation_cron", scheduledTime: event?.scheduledTime || null, cron: event?.cron || null, ...result }));
      } catch (error) {
        console.error(JSON.stringify({ event: "automation_cron_failed", scheduledTime: event?.scheduledTime || null, errorCode: safeText(error?.message || "SCHEDULER_FAILED", 180) }));
      }
    })());
  }
};

export { PENDING_DRAFT_CANDIDATE_WHERE, mergeBookCatalogEvidence, openLibraryBookEvidence, validateOutput, normalizeShortsPreferences, loadShortsPreferences, parseShortsCategoryResearch, shortsCategoryEvidence, localClock, isLongVideoScheduleDay, scheduledTaskResult, buildDailyReport, callModel, isBookPublishingDay, maxDemandCandidates, nextSharedDailyStudio, createUserJob, processNextUserScheduledTask, runSharedSequence, nextStudioInSequence, nextAvailableStudio, sequenceStudioAt, SEQUENCE_STEPS, shouldWaitForQuotaReset, isTransientProviderError, nextGeminiDailyReset, sequencePositionForTask, isSequenceLongVideoTask, reserveUniqueContent, rejectionReplacementBlockReason, longVideoRepairTargets };