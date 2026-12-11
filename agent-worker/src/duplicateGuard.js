const encoder = new TextEncoder();

function normalize(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim().replace(/\s+/g, " ");
}
function words(value) {
  const ignored = new Set(["the","and","for","with","that","this","from","your","you","are","was","were","will","have","has","had","into","about","their","they","them","then","than","when","what","where","which","while","also","can","could","should","would","not","but","all","any","our","out","use","using","how","why","who","its","it's","a","an","to","of","in","on","at","by","is","it","as","or","be","we","i"]);
  return normalize(value).split(" ").filter(token => token.length > 2 && !ignored.has(token));
}
function outputText(studio, output) {
  if (studio === "shorts") {
    return [output.title, output.summary, output.topic, output.hook, output.script,
      ...(output.scenes || []).flatMap(scene => [scene.caption, scene.voiceover, scene.visualBrief])].join(" ");
  }
  if (studio === "book") {
    return [output.title, output.subtitle, output.summary, ...(output.chapters || []).flatMap(chapter => [chapter.title, chapter.body])].join(" ");
  }
  return [output.title, output.summary, output.customerProblem, output.instructions,
    ...(output.files || []).flatMap(file => [file.name, file.content])].join(" ");
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function shingles(value, max = 700) {
  const tokens = words(value);
  const result = [];
  for (let i = 0; i + 2 < tokens.length; i++) result.push(tokens.slice(i, i + 3).join(" "));
  if (result.length <= max) return [...new Set(result)];
  const sampled = [];
  for (let i = 0; i < max; i++) sampled.push(result[Math.floor(i * (result.length - 1) / (max - 1))]);
  return [...new Set(sampled)];
}
async function hashedShingles(value, max = 96) {
  const raw = shingles(value, max);
  return Promise.all(raw.map(sha256));
}
function overlap(left, right) {
  const a = new Set(left || []), b = new Set(right || []);
  if (!a.size || !b.size) return { score: 0, shared: 0 };
  let shared = 0;
  for (const item of a) if (b.has(item)) shared++;
  return { score: shared / (a.size + b.size - shared), shared };
}
export async function buildContentSignature(studio, output) {
  const title = String(output.title || "");
  const topic = String(output.topic || output.customerProblem || output.subtitle || title);
  const body = outputText(studio, output).slice(0, 120000);
  return {
    fingerprint: await sha256(studio + "\n" + normalize(title) + "\n" + normalize(body)),
    titleSignature: await hashedShingles(title, 24),
    topicHash: await sha256(normalize(topic)),
    contentSignature: await hashedShingles(body, 96)
  };
}

// This registry stores only one-way hashes, never another account's draft or text.
// It is global by design so all three trusted accounts share duplicate protection.
async function seedHistoricalContent(env) {
  const state = await env.DB.prepare("SELECT value FROM global_content_registry_state WHERE key='historical_backfill_v1'").first();
  if (state) return;
  const historical = await env.DB.prepare(
    "SELECT studio,user_id,artifact_json FROM (" +
    "SELECT studio,user_id,artifact_json,created_at FROM user_jobs WHERE artifact_json IS NOT NULL " +
    "UNION ALL SELECT studio,NULL AS user_id,artifact_json,created_at FROM jobs WHERE artifact_json IS NOT NULL" +
    ") ORDER BY created_at DESC LIMIT 150"
  ).all();
  for (const row of historical.results || []) {
    try {
      const artifact = JSON.parse(row.artifact_json);
      const output = artifact.output;
      if (!output || !output.title) continue;
      const title = String(output.title || "");
      const topic = String(output.topic || output.customerProblem || output.subtitle || title);
      const fingerprint = await sha256(row.studio + "\n" + normalize(title) + "\n" + normalize(outputText(row.studio, output)));
      await env.DB.prepare(
        "INSERT OR IGNORE INTO global_content_fingerprints(fingerprint,studio,user_id,title_signature,topic_hash,content_signature,created_at) VALUES(?,?,?,?,?,?,?)"
      ).bind(fingerprint, row.studio, row.user_id || null, JSON.stringify(await hashedShingles(title, 24)),
        await sha256(normalize(topic)), JSON.stringify(await hashedShingles(outputText(row.studio, output), 96)),
        artifact.generatedAt || new Date().toISOString()).run();
    } catch {}
  }
  await env.DB.prepare("INSERT OR IGNORE INTO global_content_registry_state(key,value,updated_at) VALUES('historical_backfill_v1','done',?)")
    .bind(new Date().toISOString()).run();
}

export async function reserveUniqueContent(env, studio, output, userId = null) {
  await seedHistoricalContent(env);
  const signature = await buildContentSignature(studio, output);
  const rows = await env.DB.prepare(
    "SELECT fingerprint,title_signature,topic_hash,content_signature FROM global_content_fingerprints WHERE studio=? ORDER BY created_at DESC LIMIT 5000"
  ).bind(studio).all();
  for (const row of rows.results || []) {
    if (row.fingerprint === signature.fingerprint) return { unique: false, reason: "exact_match" };
    let priorTitle = [], priorContent = [];
    try { priorTitle = JSON.parse(row.title_signature || "[]"); } catch {}
    try { priorContent = JSON.parse(row.content_signature || "[]"); } catch {}
    const titleOverlap = overlap(signature.titleSignature, priorTitle);
    if (titleOverlap.score >= 0.8 && titleOverlap.shared >= 3) return { unique: false, reason: "similar_title" };
    const contentOverlap = overlap(signature.contentSignature, priorContent);
    if (row.topic_hash === signature.topicHash && contentOverlap.score >= 0.45 && contentOverlap.shared >= 8) {
      return { unique: false, reason: "same_topic_similar_content" };
    }
    if (contentOverlap.score >= 0.68 && contentOverlap.shared >= 12) return { unique: false, reason: "similar_content" };
  }
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO global_content_fingerprints(fingerprint,studio,user_id,title_signature,topic_hash,content_signature,created_at) VALUES(?,?,?,?,?,?,?)"
  ).bind(signature.fingerprint, studio, userId, JSON.stringify(signature.titleSignature), signature.topicHash,
    JSON.stringify(signature.contentSignature), new Date().toISOString()).run();
  if (Number(inserted.meta?.changes || 0) !== 1) return { unique: false, reason: "concurrent_exact_match" };
  return { unique: true, checkedAgainst: (rows.results || []).length };
}
