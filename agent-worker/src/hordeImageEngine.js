const HORDE_API = "https://aihorde.net/api";
const MODEL_REFERENCE_API = "https://models.aihorde.net/api/model_references/v2/image_generation?commercial_use=allowed";
const MAX_PROMPT_LENGTH = 3000;
const OUTPUT_WIDTH = 768;
const OUTPUT_HEIGHT = 512;
const OUTPUT_STEPS = 20;
const GLOBAL_DAILY_REQUEST_CAP = 30;
const PER_USER_SOFT_ALLOCATION = 10;

function safePrompt(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_PROMPT_LENGTH);
}
function utcDay() { return new Date().toISOString().slice(0, 10); }
function safeModelName(value) {
  return typeof value === "string" && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value);
}
async function ensureTables(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS horde_image_daily_usage (day_utc TEXT NOT NULL,user_id TEXT NOT NULL,requests_reserved INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL,PRIMARY KEY(day_utc,user_id))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS horde_image_jobs (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,horde_request_id TEXT NOT NULL UNIQUE,prompt TEXT NOT NULL,scene_index INTEGER NOT NULL,model_name TEXT NOT NULL,license_expression TEXT NOT NULL,license_url TEXT NOT NULL,status TEXT NOT NULL,next_poll_at TEXT NOT NULL,asset_key TEXT,error_code TEXT,attempts INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_horde_image_jobs_poll ON horde_image_jobs(status,next_poll_at)").run();
}
export async function chooseLicensedOnlineModel(fetchImpl = fetch) {
  const [licenseResponse, statusResponse] = await Promise.all([
    fetchImpl(MODEL_REFERENCE_API, { headers: { accept: "application/json" }, cf: { cacheTtl: 300 } }),
    fetchImpl(HORDE_API + "/v2/status/models", { headers: { accept: "application/json" }, cf: { cacheTtl: 5 } })
  ]);
  if (!licenseResponse.ok || !statusResponse.ok) throw new Error("HORDE_MODEL_CATALOG_UNAVAILABLE");
  const licensed = await licenseResponse.json();
  const online = await statusResponse.json();
  if (!licensed || typeof licensed !== "object" || !Array.isArray(online)) throw new Error("HORDE_MODEL_CATALOG_INVALID");
  const onlineByName = new Map(online.filter(item => safeModelName(item?.name) && Number(item?.count || 0) > 0).map(item => [item.name, item]));
  const candidates = Object.values(licensed).filter(model =>
    safeModelName(model?.name) &&
    model?.nsfw !== true &&
    model?.licensing?.commercial_use === "allowed" &&
    typeof model?.licensing?.license_expression === "string" &&
    model.licensing.license_expression.length > 0 &&
    onlineByName.has(model.name)
  ).map(model => ({ model, live: onlineByName.get(model.name) }));
  candidates.sort((a,b) => Number(a.live.eta ?? 1e9) - Number(b.live.eta ?? 1e9));
  const chosen = candidates[0];
  if (!chosen) throw new Error("HORDE_NO_LICENSED_MODEL_AVAILABLE");
  const licenseUrl = "https://models.aihorde.net/api/model_references/v2/licensing/models/image_generation/" + encodeURIComponent(chosen.model.name);
  return {
    name: chosen.model.name,
    licenseExpression: chosen.model.licensing.license_expression,
    licenseUrl,
    etaSeconds: Number(chosen.live.eta || 0),
    onlineWorkers: Number(chosen.live.count || 0)
  };
}
async function reserveHordeUsage(db, userId, cap = GLOBAL_DAILY_REQUEST_CAP) {
  await ensureTables(db);
  const day = utcDay();
  const stamp = new Date().toISOString();
  const otherUnused = `(SELECT COALESCE(SUM(MAX(0, ${PER_USER_SOFT_ALLOCATION} - COALESCE(other_usage.requests_reserved,0))),0) FROM users other LEFT JOIN horde_image_daily_usage other_usage ON other_usage.day_utc=? AND other_usage.user_id=other.id WHERE other.id<>? AND other.disabled_at IS NULL)`;
  const row = await db.prepare(
    "INSERT INTO horde_image_daily_usage(day_utc,user_id,requests_reserved,updated_at) " +
    "SELECT ?,?,1,? WHERE (SELECT COALESCE(SUM(requests_reserved),0) FROM horde_image_daily_usage WHERE day_utc=?) < ? " +
    "AND 1 <= " + PER_USER_SOFT_ALLOCATION + " + " + otherUnused + " " +
    "ON CONFLICT(day_utc,user_id) DO UPDATE SET requests_reserved=requests_reserved+1,updated_at=excluded.updated_at " +
    "WHERE (SELECT COALESCE(SUM(requests_reserved),0) FROM horde_image_daily_usage WHERE day_utc=excluded.day_utc) < ? " +
    "AND (SELECT requests_reserved FROM horde_image_daily_usage WHERE day_utc=excluded.day_utc AND user_id=excluded.user_id) + 1 <= " + PER_USER_SOFT_ALLOCATION +
    " + (SELECT COALESCE(SUM(MAX(0, " + PER_USER_SOFT_ALLOCATION + " - COALESCE(other_usage.requests_reserved,0))),0) FROM users other LEFT JOIN horde_image_daily_usage other_usage ON other_usage.day_utc=excluded.day_utc AND other_usage.user_id=other.id WHERE other.id<>excluded.user_id AND other.disabled_at IS NULL) " +
    "RETURNING requests_reserved"
  ).bind(day,userId,stamp,day,cap,day,userId,cap).first();
  if (!row) throw new Error("HORDE_SHARED_DAILY_CAP_REACHED");
  const all = await db.prepare("SELECT COALESCE(SUM(requests_reserved),0) AS total FROM horde_image_daily_usage WHERE day_utc=?").bind(day).first();
  const account = await db.prepare("SELECT requests_reserved FROM horde_image_daily_usage WHERE day_utc=? AND user_id=?").bind(day,userId).first();
  return { day, total: Number(all?.total || 0), account: Number(account?.requests_reserved || 0), softAllocation: PER_USER_SOFT_ALLOCATION, globalCap: cap };
}
async function releaseHordeUsage(db, userId, day) {
  await db.prepare("UPDATE horde_image_daily_usage SET requests_reserved=MAX(0,requests_reserved-1),updated_at=? WHERE day_utc=? AND user_id=?")
    .bind(new Date().toISOString(),day,userId).run();
}
export async function submitHordeSceneImage({ prompt, sceneIndex, userId, env, fetchImpl = fetch }) {
  if (!env?.DB || !env?.SCENE_VISUALS_BUCKET || !env?.AI_HORDE_API_KEY) throw new Error("HORDE_IMAGE_ENGINE_NOT_CONFIGURED");
  const cleanPrompt = safePrompt(prompt);
  if (cleanPrompt.length < 20) throw new Error("HORDE_PROMPT_INVALID");
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex > 17) throw new Error("HORDE_SCENE_INDEX_INVALID");
  const cap = Math.max(3, Math.min(90, Number(env.AI_HORDE_GLOBAL_DAILY_REQUEST_CAP || GLOBAL_DAILY_REQUEST_CAP)));
  const reservation = await reserveHordeUsage(env.DB,userId,cap);
  try {
    const model = await chooseLicensedOnlineModel(fetchImpl);
    const response = await fetchImpl(HORDE_API + "/v2/generate/async", {
      method: "POST",
      headers: {
        "apikey": env.AI_HORDE_API_KEY,
        "Client-Agent": "MyEarningAI:1.0:https://github.com/digihisaab320-dev/AI-Earning-Agent",
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        prompt: cleanPrompt,
        models: [model.name],
        params: { width: OUTPUT_WIDTH, height: OUTPUT_HEIGHT, steps: OUTPUT_STEPS, n: 1, cfg_scale: 7, sampler_name: "k_euler_a" },
        nsfw: false,
        censor_nsfw: true,
        trusted_workers: false
      })
    });
    if (response.status !== 202 && !response.ok) {
      const body = await response.json().catch(() => ({}));
      const code = String(body?.rc || body?.message || "HORDE_SUBMIT_FAILED").replace(/[^A-Za-z0-9_]/g,"_").slice(0,100);
      throw new Error("HORDE_SUBMIT_" + response.status + "_" + code);
    }
    const accepted = await response.json();
    if (typeof accepted?.id !== "string" || accepted.id.length < 10 || accepted.id.length > 100) throw new Error("HORDE_REQUEST_ID_MISSING");
    const localId = crypto.randomUUID();
    const stamp = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO horde_image_jobs(id,user_id,horde_request_id,prompt,scene_index,model_name,license_expression,license_url,status,next_poll_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
    ).bind(localId,userId,accepted.id,cleanPrompt,sceneIndex,model.name,model.licenseExpression,model.licenseUrl,"queued",new Date(Date.now()+60000).toISOString(),stamp,stamp).run();
    return {
      jobId: localId, provider: "AI Horde", status: "queued", sceneIndex,
      model: model.name, licenseExpression: model.licenseExpression, licenseUrl: model.licenseUrl,
      queueEtaSeconds: model.etaSeconds, onlineWorkers: model.onlineWorkers,
      sharedUsage: reservation, paidFallback: false
    };
  } catch (error) {
    await releaseHordeUsage(env.DB,userId,reservation.day).catch(()=>undefined);
    throw error;
  }
}
async function downloadHordeImage(url, fetchImpl) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("HORDE_IMAGE_URL_INVALID"); }
  const host = parsed.hostname.toLowerCase();
  const isIpLiteral = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isIpLiteral ||
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".internal") || !host.includes(".")) {
    throw new Error("HORDE_IMAGE_URL_REFUSED");
  }
  const response = await fetchImpl(parsed.toString(), { redirect: "error" });
  if (!response.ok) throw new Error("HORDE_IMAGE_DOWNLOAD_FAILED_" + response.status);
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
  if (!["image/png","image/jpeg","image/webp"].includes(mime)) throw new Error("HORDE_IMAGE_MIME_INVALID");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength < 1024 || bytes.byteLength > 15 * 1024 * 1024) throw new Error("HORDE_IMAGE_SIZE_INVALID");
  return { bytes, mime };
}
export async function processHordeImageQueue(env, fetchImpl = fetch, limit = 8) {
  if (!env?.DB || !env?.SCENE_VISUALS_BUCKET || !env?.AI_HORDE_API_KEY) return { processed: 0, skipped: true };
  await ensureTables(env.DB);
  const due = await env.DB.prepare(
    "SELECT * FROM horde_image_jobs WHERE status IN ('queued','processing') AND next_poll_at<=? ORDER BY created_at LIMIT ?"
  ).bind(new Date().toISOString(),Math.max(1,Math.min(20,limit))).all();
  let processed = 0;
  for (const job of due.results || []) {
    try {
      const check = await fetchImpl(HORDE_API + "/v2/generate/check/" + encodeURIComponent(job.horde_request_id), {
        headers: { apikey: env.AI_HORDE_API_KEY, "Client-Agent": "MyEarningAI:1.0:https://github.com/digihisaab320-dev/AI-Earning-Agent" }
      });
      if (check.status === 404) {
        await env.DB.prepare("UPDATE horde_image_jobs SET status='failed',error_code='HORDE_REQUEST_EXPIRED',updated_at=? WHERE id=?")
          .bind(new Date().toISOString(),job.id).run();
        processed++; continue;
      }
      if (!check.ok) throw new Error("HORDE_STATUS_CHECK_FAILED_" + check.status);
      const state = await check.json();
      if (state.faulted) {
        await env.DB.prepare("UPDATE horde_image_jobs SET status='failed',error_code='HORDE_GENERATION_FAULTED',updated_at=? WHERE id=?")
          .bind(new Date().toISOString(),job.id).run();
        processed++; continue;
      }
      if (!state.done) {
        await env.DB.prepare("UPDATE horde_image_jobs SET status='processing',next_poll_at=?,updated_at=? WHERE id=?")
          .bind(new Date(Date.now()+60000).toISOString(),new Date().toISOString(),job.id).run();
        processed++; continue;
      }
      const full = await fetchImpl(HORDE_API + "/v2/generate/status/" + encodeURIComponent(job.horde_request_id), {
        headers: { apikey: env.AI_HORDE_API_KEY, "Client-Agent": "MyEarningAI:1.0:https://github.com/digihisaab320-dev/AI-Earning-Agent" }
      });
      if (!full.ok) throw new Error("HORDE_RESULT_FETCH_FAILED_" + full.status);
      const payload = await full.json();
      const generation = Array.isArray(payload.generations) ? payload.generations.find(item => item?.state !== "censored" && typeof item?.img === "string") : null;
      if (!generation) throw new Error("HORDE_GENERATION_IMAGE_MISSING");
      const image = await downloadHordeImage(generation.img,fetchImpl);
      const key = job.user_id + "/horde/" + crypto.randomUUID() + (image.mime === "image/jpeg" ? ".jpg" : image.mime === "image/webp" ? ".webp" : ".png");
      await env.SCENE_VISUALS_BUCKET.put(key,image.bytes,{
        httpMetadata:{contentType:image.mime,cacheControl:"private, max-age=31536000, immutable"},
        customMetadata:{
          ownerUserId:job.user_id,provider:"AI Horde",model:job.model_name,
          licenseExpression:job.license_expression,licenseUrl:job.license_url,
          sceneIndex:String(job.scene_index),generatedAt:new Date().toISOString(),
          hordeRequestId:job.horde_request_id,seed:String(generation.seed ?? "")
        }
      });
      await env.DB.prepare("UPDATE horde_image_jobs SET status='complete',asset_key=?,next_poll_at=?,updated_at=? WHERE id=?")
        .bind(key,new Date().toISOString(),new Date().toISOString(),job.id).run();
      processed++;
    } catch (error) {
      const message = String(error?.message || "HORDE_QUEUE_PROCESSING_FAILED").slice(0,120);
      const attempts = Number(job.attempts || 0) + 1;
      if (attempts >= 5) {
        await env.DB.prepare("UPDATE horde_image_jobs SET status='failed',error_code=?,attempts=?,updated_at=? WHERE id=?")
          .bind(message,attempts,new Date().toISOString(),job.id).run();
      } else {
        await env.DB.prepare("UPDATE horde_image_jobs SET status='processing',next_poll_at=?,error_code=?,attempts=?,updated_at=? WHERE id=?")
          .bind(new Date(Date.now()+Math.min(15,attempts*2)*60000).toISOString(),message,attempts,new Date().toISOString(),job.id).run();
      }
      processed++;
    }
  }
  return { processed, skipped: false };
}
export const hordeImageEngineLimits = Object.freeze({ globalDailyRequestCap: GLOBAL_DAILY_REQUEST_CAP, perUserSoftAllocation: PER_USER_SOFT_ALLOCATION, outputWidth: OUTPUT_WIDTH, outputHeight: OUTPUT_HEIGHT, outputSteps: OUTPUT_STEPS });
