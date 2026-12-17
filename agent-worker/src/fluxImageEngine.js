const MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
const OUTPUT_WIDTH = 1024;
const OUTPUT_HEIGHT = 768;
const NEURONS_PER_OUTPUT_TILE = 26.05;
const NEURONS_PER_INPUT_TILE = 5.37;
const GLOBAL_DAILY_BUDGET = 9000;
const ACCOUNT_DAILY_BUDGET = 3000;
const MAX_REFERENCES = 4;
const MAX_PROMPT_LENGTH = 3000;

function utcDay() {
  return new Date().toISOString().slice(0, 10);
}
function safePrompt(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_PROMPT_LENGTH);
}
function tiles(width, height) {
  return Math.ceil(width / 512) * Math.ceil(height / 512);
}
function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function resultImage(result) {
  const value = result?.image || result?.result?.image;
  if (typeof value !== "string" || value.length < 100) throw new Error("FLUX_IMAGE_RESULT_MISSING");
  return base64ToBytes(value);
}
async function ensureUsageTable(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS image_generation_daily_usage (day_utc TEXT NOT NULL, user_id TEXT NOT NULL, neurons_reserved REAL NOT NULL DEFAULT 0, images_generated INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, PRIMARY KEY(day_utc,user_id))").run();
}
async function reserveUsage(db, userId, neurons) {
  await ensureUsageTable(db);
  const day = utcDay();
  const otherUnused = `(SELECT COALESCE(SUM(MAX(0, ${ACCOUNT_DAILY_BUDGET} - COALESCE(other_usage.neurons_reserved,0))),0) FROM users other LEFT JOIN image_generation_daily_usage other_usage ON other_usage.day_utc=? AND other_usage.user_id=other.id WHERE other.id<>? AND other.disabled_at IS NULL)`;
  const row = await db.prepare(
    "INSERT INTO image_generation_daily_usage(day_utc,user_id,neurons_reserved,images_generated,updated_at) " +
    "SELECT ?,?,?,0,? WHERE (SELECT COALESCE(SUM(neurons_reserved),0) FROM image_generation_daily_usage WHERE day_utc=?) + ? <= ? " +
    "AND ? <= " + ACCOUNT_DAILY_BUDGET + " + " + otherUnused + " " +
    "ON CONFLICT(day_utc,user_id) DO UPDATE SET neurons_reserved=neurons_reserved+excluded.neurons_reserved,updated_at=excluded.updated_at " +
    "WHERE (SELECT COALESCE(SUM(neurons_reserved),0) FROM image_generation_daily_usage WHERE day_utc=excluded.day_utc) + excluded.neurons_reserved <= ? " +
    "AND (SELECT neurons_reserved FROM image_generation_daily_usage WHERE day_utc=excluded.day_utc AND user_id=excluded.user_id) + excluded.neurons_reserved <= " + ACCOUNT_DAILY_BUDGET +
    " + (SELECT COALESCE(SUM(MAX(0, " + ACCOUNT_DAILY_BUDGET + " - COALESCE(other_usage.neurons_reserved,0))),0) FROM users other LEFT JOIN image_generation_daily_usage other_usage ON other_usage.day_utc=excluded.day_utc AND other_usage.user_id=other.id WHERE other.id<>excluded.user_id AND other.disabled_at IS NULL) " +
    "RETURNING neurons_reserved"
  ).bind(day,userId,neurons,new Date().toISOString(),day,neurons,GLOBAL_DAILY_BUDGET,neurons,day,userId,GLOBAL_DAILY_BUDGET).first();
  if (!row) throw new Error("FREE_IMAGE_QUOTA_EXHAUSTED");
  return { day, neurons };
}
async function releaseUsage(db, reservation) {
  await db.prepare("UPDATE image_generation_daily_usage SET neurons_reserved=MAX(0,neurons_reserved-?),updated_at=? WHERE day_utc=? AND user_id=?")
    .bind(reservation.neurons,new Date().toISOString(),reservation.day,reservation.userId).run();
}
async function loadReference(env, userId, key) {
  if (typeof key !== "string" || !key.startsWith(userId + "/") || key.includes("..") || key.startsWith("/")) throw new Error("FLUX_REFERENCE_NOT_FOUND");
  const object = await env.SCENE_VISUALS_BUCKET.get(key);
  if (!object || object.customMetadata?.ownerUserId !== userId) throw new Error("FLUX_REFERENCE_NOT_FOUND");
  const width = Number(object.customMetadata?.width || 0);
  const height = Number(object.customMetadata?.height || 0);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width >= 512 || height >= 512) throw new Error("FLUX_REFERENCE_DIMENSIONS_INVALID");
  const mime = object.httpMetadata?.contentType || "image/png";
  if (!["image/png","image/jpeg","image/webp"].includes(mime)) throw new Error("FLUX_REFERENCE_MIME_INVALID");
  return new Blob([await object.arrayBuffer()], { type: mime });
}
export function estimateFluxNeurons(width, height, referenceCount = 0) {
  const w = Number(width), h = Number(height), refs = Number(referenceCount);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 256 || h < 256 ||
      !Number.isInteger(refs) || refs < 0 || refs > MAX_REFERENCES) {
    throw new Error("FLUX_ESTIMATE_INPUT_INVALID");
  }
  return Number((tiles(w, h) * NEURONS_PER_OUTPUT_TILE +
    refs * NEURONS_PER_INPUT_TILE).toFixed(2));
}

export async function generateFluxSceneImage({ prompt, sceneIndex, userId, env, referenceAssetKeys = [], width = OUTPUT_WIDTH, height = OUTPUT_HEIGHT }) {
  if (!env?.AI || !env?.DB || !env?.SCENE_VISUALS_BUCKET) throw new Error("FLUX_IMAGE_ENGINE_NOT_CONFIGURED");
  const cleanPrompt = safePrompt(prompt);
  if (cleanPrompt.length < 20) throw new Error("FLUX_PROMPT_INVALID");
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0 || sceneIndex > 11) throw new Error("FLUX_SCENE_INDEX_INVALID");
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 256 || height < 256 || width > 1920 || height > 1920) throw new Error("FLUX_IMAGE_DIMENSIONS_INVALID");
  if (!Array.isArray(referenceAssetKeys) || referenceAssetKeys.length > MAX_REFERENCES) throw new Error("FLUX_REFERENCE_LIMIT_EXCEEDED");
  const references = [];
  for (const key of referenceAssetKeys) references.push(await loadReference(env,userId,key));
  const estimatedNeurons = estimateFluxNeurons(width,height,references.length);
  const reservation = await reserveUsage(env.DB,userId,estimatedNeurons);
  reservation.userId = userId;
  try {
    const form = new FormData();
    form.append("prompt", cleanPrompt);
    form.append("width", String(width));
    form.append("height", String(height));
    form.append("guidance", "3.5");
    references.forEach((blob,index) => form.append("input_image_" + index,blob,"reference-" + index + ".png"));
    const serialized = new Response(form);
    const inference = await env.AI.run(MODEL,{multipart:{body:serialized.body,contentType:serialized.headers.get("content-type")}});
    const bytes = resultImage(inference);
    if (bytes.byteLength < 1024 || bytes.byteLength > 15 * 1024 * 1024) throw new Error("FLUX_IMAGE_SIZE_INVALID");
    const mime = inference?.mime_type || inference?.content_type || "image/png";
    if (!["image/png","image/jpeg","image/webp"].includes(mime)) throw new Error("FLUX_IMAGE_MIME_INVALID");
    const key = userId + "/flux/" + crypto.randomUUID() + ".png";
    await env.SCENE_VISUALS_BUCKET.put(key,bytes,{
      httpMetadata:{contentType:mime,cacheControl:"private, max-age=31536000, immutable"},
      customMetadata:{ownerUserId:userId,provider:"Cloudflare Workers AI",model:MODEL,sceneIndex:String(sceneIndex),generatedAt:new Date().toISOString(),estimatedNeurons:String(estimatedNeurons),width:String(width),height:String(height)}
    });
    await env.DB.prepare("UPDATE image_generation_daily_usage SET images_generated=images_generated+1,updated_at=? WHERE day_utc=? AND user_id=?")
      .bind(new Date().toISOString(),reservation.day,userId).run();
    return {sceneIndex,provider:"FLUX.2 Klein 4B",model:MODEL,assetKey:key,imageUrl:"/v2/scene-visuals/assets/"+encodeURIComponent(key),mime,width,height,estimatedNeurons,sourceUrl:"https://huggingface.co/black-forest-labs/FLUX.2-klein-4B",creator:"Black Forest Labs",assetId:key,retrievedAt:new Date().toISOString(),licenseName:"Apache-2.0",licenseVersion:"2.0",licenseUrl:"https://www.apache.org/licenses/LICENSE-2.0",commercialUse:true,modificationsAllowed:true,attributionRequired:false,attributionText:"FLUX.2 Klein 4B by Black Forest Labs | Apache-2.0 | https://www.apache.org/licenses/LICENSE-2.0",licenseVerified:true};
  } catch (error) {
    await releaseUsage(env.DB,reservation).catch(()=>undefined);
    throw error;
  }
}
export const fluxImageEngineLimits = Object.freeze({globalDailyNeurons:GLOBAL_DAILY_BUDGET,accountSoftDailyNeurons:ACCOUNT_DAILY_BUDGET,outputWidth:OUTPUT_WIDTH,outputHeight:OUTPUT_HEIGHT});
