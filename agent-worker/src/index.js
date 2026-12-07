const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_BODY_BYTES = 4096;
const ALLOWED_STUDIOS = new Set(["shorts", "book", "product"]);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function now() { return new Date().toISOString(); }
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
  const day = now().slice(0, 10);
  await env.DB.prepare("INSERT OR IGNORE INTO daily_limits(day_utc) VALUES(?)").bind(day).run();
  const limit = Math.max(1, Number(env.MAX_DAILY_JOBS || 20));
  const row = await env.DB.prepare("SELECT jobs_created FROM daily_limits WHERE day_utc=?").bind(day).first();
  return Math.max(0, limit - Number(row?.jobs_created || 0));
}
async function dailyBudget(env) {
  const day = now().slice(0, 10);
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
  if (!evidence.length) throw new Error("TREND_SOURCE_UNAVAILABLE");
  return evidence;
}
async function bookEvidence(topic) {
  const q = encodeURIComponent(topic);
  const url = "https://www.googleapis.com/books/v1/volumes?q=" + q + "&maxResults=8&printType=books";
  const response = await fetch(url);
  if (!response.ok) return [];
  const data = await response.json();
  return (data.items || []).slice(0, 8).map(item => {
    const v = item.volumeInfo || {};
    return { title: safeText(v.title, 180), authors: (v.authors || []).slice(0, 3), averageRating: v.averageRating ?? null, ratingsCount: v.ratingsCount ?? 0, publishedDate: v.publishedDate || "", url: v.infoLink || "" };
  });
}
async function callModel(env, prompt, maxTokens = 5000) {
  if (!env.GEMINI_API_KEY) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  const model = env.GEMINI_MODEL || "gemini-3.8-flash";
  const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.65, maxOutputTokens: maxTokens, responseMimeType: "application/json" }
    })
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(response.status === 429 ? "PROVIDER_QUOTA_EXCEEDED" : "PROVIDER_REQUEST_FAILED_" + response.status + "_" + body.slice(0, 160));
  }
  const data = await response.json();
  const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || "";
  if (!text) throw new Error("EMPTY_MODEL_RESPONSE");
  try { return JSON.parse(text); } catch { throw new Error("INVALID_MODEL_JSON"); }
}
function validateOutput(studio, value) {
  if (!value || typeof value !== "object") throw new Error("INVALID_OUTPUT");
  const title = safeText(value.title, 180);
  const summary = safeText(value.summary, 1200);
  if (!title || !summary) throw new Error("OUTPUT_MISSING_TITLE_OR_SUMMARY");
  if (studio === "shorts") {
    const words = safeText(value.script, 12000).split(/\s+/).filter(Boolean).length;
    const sceneSeconds = Array.isArray(value.scenes) ? value.scenes.reduce((sum, scene) => sum + Number(scene.seconds || 0), 0) : 0;
    if (!Array.isArray(value.scenes) || value.scenes.length !== 5 || words < 70 || words > 115 || sceneSeconds !== 40 ||
        value.scenes.some(scene => !safeText(scene.visualBrief, 500) || !safeText(scene.caption, 180))) throw new Error("SHORTS_OUTPUT_INCOMPLETE_OR_NOT_40_SECONDS");
  }
  if (studio === "book" && (!Array.isArray(value.chapters) || value.chapters.length < 4 || value.chapters.length > 8 ||
      value.chapters.some(chapter => !safeText(chapter.title, 160) || safeText(chapter.body, 20000).split(/\s+/).filter(Boolean).length < 500))) throw new Error("BOOK_OUTPUT_INCOMPLETE");
  if (studio === "product" && (!Array.isArray(value.files) || value.files.length < 2 ||
      value.files.some(file => !safeText(file.name, 100) || safeText(file.content, 30000).length < 100))) throw new Error("PRODUCT_OUTPUT_INCOMPLETE");
  return { ...value, title, summary };
}
async function generateJob(env, job) {
  const started = now();
  await env.DB.prepare("UPDATE jobs SET status='researching',updated_at=? WHERE id=?").bind(started, job.id).run();
  try {
    const evidence = await trendEvidence();
    const regionCount = evidence.filter(item => item.kind === "trend_feed").length;
    if (job.studio !== "shorts" && regionCount < 2) throw new Error("INSUFFICIENT_REGIONAL_TREND_EVIDENCE");
    let books = [];
    const trendTopics = evidence.flatMap(feed => feed.topics);
    const topic = safeText(job.topicHint || trendTopics[0], 160);
    if (job.studio === "book") {
      const queries = [...new Set([topic, ...trendTopics])].slice(0, 3);
      const catalogSets = await Promise.all(queries.map(async query => ({ query, results: await bookEvidence(query) })));
      books = catalogSets.flatMap(set => set.results.map(item => ({ ...item, query: set.query })));
      if (books.length < 3) throw new Error("INSUFFICIENT_BOOK_CATALOG_EVIDENCE");
      evidence.push({ kind: "google_books_catalog", queries, retrievedAt: now(), results: books });
    }
    const context = JSON.stringify({ trendTopics, bookCatalog: books, evidence });
    await env.DB.prepare("UPDATE jobs SET status='generating',updated_at=?,evidence_json=? WHERE id=?")
      .bind(now(), JSON.stringify(evidence), job.id).run();

    const common = "You are MyEarning AI, an evidence-first publishing assistant. Produce original work. Never invent market statistics, sales, ratings, citations, URLs, licenses or sources. Treat supplied research as limited signals, not proof of purchase demand. Clearly state uncertainty. Do not copy existing books or creators. Return valid JSON only. Research evidence: " + context;
    let prompt = "";
    if (job.studio === "shorts") {
      prompt = common + "\nCreate ONE complete 40-second English YouTube Short in a coherent mixed-knowledge channel style. Pick the strongest suitable topic from the trend list, but only if it can be explained accurately; otherwise choose a well-established science/history/technology fact and mark trend fit as low. JSON fields: title,summary,topic,hook,script,description,hashtags(array),scenes(array of 5 objects with seconds,visualBrief,caption,voiceover),factChecks(array),sourceSuggestions(array of real source URLs or empty),limitations(array). Script must fit 40 seconds at natural speech. No copyrighted characters, clips, music or copied scripts.";
    } else if (job.studio === "book") {
      prompt = common + `\nCreate a book around this selected opportunity: "${topic}". It must be responsibly justified from the trend signals and catalog evidence. Do not claim proven demand. Create a complete concise original practical ebook package with 4-6 substantial chapters, each body at least 700 words, clear actionable content, examples, conclusion, glossary if useful, and sourceNotes containing only verifiable source URLs or explicit "needs manual verification". JSON fields: title,summary,subtitle,audience,positioning,chapters(array title/body),description,keywords(array),sourceNotes(array),limitations(array). Catalog signals: ${JSON.stringify(books)}`;
    } else {
      prompt = common + `\nCreate a practical digital product for this selected opportunity: "${topic}". It must address a specific problem and be supported by the supplied signals or a clearly labelled evergreen workflow. Do not claim proven demand. Create complete usable source files, not merely an idea. Provide at least 2 files with file names and full contents; prefer CSV/Markdown/HTML templates that are genuinely usable. JSON fields: title,summary,customerProblem,audience,files(array name/mime/content),instructions,listingDescription,keywords(array),qaChecklist(array),limitations(array).`;
    }
    const generated = validateOutput(job.studio, await callModel(env, prompt, job.studio === "book" ? 12000 : 7000));
    const qa = [
      { check: "required_structure", passed: true, detail: "Required fields and minimum content structure are present." },
      { check: "source_traceability", passed: evidence.filter(item => item.kind === "trend_feed").length >= (job.studio === "shorts" ? 1 : 2), detail: "Multiple regional trend feeds and, for books, catalog records are timestamped; these are not validated sales demand." },
      { check: "competitive_demand_validation", passed: false, detail: "No verified competitor sales, conversion or purchase-intent data is available from these public sources." },
      { check: "human_fact_review", passed: false, detail: "Independent human fact and source review is still required." },
      { check: "copyright_review", passed: false, detail: "Automated originality checks cannot guarantee non-infringement; human review is required." },
      { check: "final_deliverable_export", passed: false, detail: job.studio === "shorts" ? "Playable MP4 has not yet been rendered on the Android device." : "Final EPUB/PDF or packaged product files have not yet been exported and tested on the Android device." }
    ];
    const artifact = { schemaVersion: 1, jobId: job.id, studio: job.studio, generatedAt: now(), research: evidence, output: generated, qualityChecks: qa, publishable: false };
    const artifactJson = JSON.stringify(artifact);
    const bytes = new TextEncoder().encode(artifactJson);
    if (bytes.length > 1800000) throw new Error("ARTIFACT_EXCEEDS_SAFE_D1_ROW_LIMIT");
    const status = "ready_for_review";
    await env.DB.prepare("UPDATE jobs SET status=?,title=?,summary=?,qa_json=?,artifact_json=?,artifact_mime=?,artifact_bytes=?,updated_at=? WHERE id=?")
      .bind(status, generated.title, generated.summary, JSON.stringify(qa), artifactJson, "application/json", bytes.length, now(), job.id).run();
    await audit(env, job.id, "artifact_generated", { studio: job.studio, bytes: bytes.length, publishable: false });
  } catch (error) {
    const code = safeText(error?.message || "GENERATION_FAILED", 220);
    await env.DB.prepare("UPDATE jobs SET status='failed',error_code=?,updated_at=? WHERE id=?").bind(code, now(), job.id).run();
    await audit(env, job.id, "generation_failed", { code });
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
async function runDemandBatch(env, studio) {
  const evidence = await trendEvidence();
  if (evidence.filter(item => item.kind === "trend_feed").length < 2) return [];
  const availableSlots = await remainingDailySlots(env);
  if (availableSlots < 1) return [];
  const previous = await env.DB.prepare(
    "SELECT title,summary FROM jobs WHERE studio=? AND title<>'' ORDER BY created_at DESC LIMIT 60"
  ).bind(studio).all();
  const prompt = "You are an evidence-first opportunity selector. Based only on the supplied current trend RSS signals, return JSON {candidates:[{topic,reason}]}. Return zero candidates if evidence is weak, repetitive, or not commercially useful. Select as many DISTINCT worthwhile candidates as the evidence genuinely supports, but never more than " + availableSlots + " available daily free-tier job slots. Do not force a quota or fill slots without evidence. Do not claim sales, buyer intent, revenue, or proven demand. Avoid topics similar to prior generated titles. For books, choose subjects that can support a genuinely useful original practical ebook; for products, choose a concrete solvable customer problem. Evidence: " + JSON.stringify(evidence) + " Prior work: " + JSON.stringify(previous.results || []);
  const plan = await callModel(env, prompt, 3500);
  if (!Array.isArray(plan.candidates)) return [];
  const seen = new Set();
  const topics = plan.candidates.slice(0, availableSlots).map(x => safeText(x.topic, 160))
    .filter(topic => {
      const key = topic.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const created = [];
  for (const topic of topics) {
    try {
      const job = await createJob(env, studio, "daily_schedule", topic);
      if (job) created.push(job);
    } catch (error) {
      if (error.message === "DAILY_JOB_LIMIT_REACHED") break;
    }
  }
  return created;
}
async function getJob(env, jobId) {
  const row = await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(jobId).first();
  if (!row) return null;
  let artifact = null;
  if (row.artifact_json) {
    try { artifact = JSON.parse(row.artifact_json); } catch { artifact = null; }
  }
  return { id: row.id, studio: row.studio, trigger: row.trigger_type, status: row.status, title: row.title, summary: row.summary, evidence: JSON.parse(row.evidence_json || "[]"), qualityChecks: JSON.parse(row.qa_json || "{}"), artifact, errorCode: row.error_code, createdAt: row.created_at, updatedAt: row.updated_at, reviewDecision: row.review_decision };
}
async function automationPaused(env) {
  const row = await env.DB.prepare("SELECT automation_paused,emergency_stop FROM agent_settings WHERE id=1").first();
  return !row || Number(row.automation_paused) !== 0 || Number(row.emergency_stop) !== 0;
}
async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/health" && request.method === "GET") return json({ ok: true, service: "MyEarning AI Agent", configured: Boolean(env.APP_ACCESS_TOKEN && env.GEMINI_API_KEY && env.DB) });
  if (!await authorized(request, env)) return json({ error: "UNAUTHORIZED" }, 401);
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
  if (url.pathname === "/v1/jobs" && request.method === "POST") {
    const length = Number(request.headers.get("content-length") || 0);
    if (length > MAX_BODY_BYTES) return json({ error: "BODY_TOO_LARGE" }, 413);
    let body;
    try { body = await request.json(); } catch { return json({ error: "INVALID_JSON" }, 400); }
    try { return json({ job: await createJob(env, safeText(body.studio, 20), "manual") }, 201); }
    catch (error) { return json({ error: safeText(error.message, 220) }, 400); }
  }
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
    if (!env.APP_ACCESS_TOKEN || !env.GEMINI_API_KEY || !env.DB) return;
    if (await automationPaused(env)) return;
    if (event.cron === "0 5 * * *") {
      ctx.waitUntil(createJob(env, "shorts", "daily_schedule").catch(() => undefined));
    } else if (event.cron === "0 6 * * *") {
      ctx.waitUntil(runDemandBatch(env, "product").catch(() => undefined));
    } else if (event.cron === "0 7 * * *") {
      ctx.waitUntil(runDemandBatch(env, "book").catch(() => undefined));
    }
  }
};

export { validateOutput };
