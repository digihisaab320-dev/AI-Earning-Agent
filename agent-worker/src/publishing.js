const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
const YOUTUBE_READ_SCOPE = "https://www.googleapis.com/auth/youtube.readonly";
const enc = new TextEncoder();
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}
function b64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function unb64(value) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}
async function hash(value) {
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))));
}
function randomToken(size = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
async function encryptionKey(env) {
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) throw new Error("PUBLISHING_ENCRYPTION_NOT_CONFIGURED");
  const raw = unb64(env.USER_CREDENTIALS_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error("PUBLISHING_ENCRYPTION_NOT_CONFIGURED");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encrypt(env, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await encryptionKey(env), enc.encode(value));
  return b64(iv) + "." + b64(new Uint8Array(cipher));
}
async function decrypt(env, value) {
  const [iv, cipher] = String(value || "").split(".");
  if (!iv || !cipher) throw new Error("TOKEN_CIPHERTEXT_INVALID");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await encryptionKey(env), unb64(cipher));
  return new TextDecoder().decode(plain);
}
function safe(value, max = 180) {
  return String(value || "").replace(/[\x00-\x1F\x7F]/g, " ").trim().slice(0, max);
}
function escapeHtml(value) { return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
function page(title, message, ok = false, platform = "youtube") {
  title = escapeHtml(title);
  message = escapeHtml(message);
  const color = ok ? "#137333" : "#b3261e";
  const deepLink = ok ? `<p><a href="myearningai://oauth/success?platform=${encodeURIComponent(platform)}">Return to MyEarning AI</a></p>` : "";
  const browserLink = ok ? `<p><a href="/connect">Return to account connections</a></p>` : "";
  return new Response(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;color:#172033"><h2 style="color:${color}">${title}</h2><p>${message}</p>${deepLink}${browserLink}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }
  });
}
async function startYouTube(request, env, user) {
  const missingConfig = ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REDIRECT_URI"].filter(name => !env[name]);
  if (missingConfig.length) return json({ error: "YOUTUBE_OAUTH_NOT_CONFIGURED", missingConfiguration: missingConfig }, 503);
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) return json({ error: "PUBLISHING_ENCRYPTION_NOT_CONFIGURED" }, 503);
  const state = randomToken(32);
  const created = new Date().toISOString();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO user_oauth_states(id,user_id,platform,state_hash,redirect_uri,expires_at,created_at) VALUES(?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), user.id, "youtube", await hash(state), env.GOOGLE_OAUTH_REDIRECT_URI, expires, created).run();
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.searchParams.set("client_id", env.GOOGLE_OAUTH_CLIENT_ID);
  auth.searchParams.set("redirect_uri", env.GOOGLE_OAUTH_REDIRECT_URI);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", YOUTUBE_SCOPE + " " + YOUTUBE_READ_SCOPE + " https://www.googleapis.com/auth/userinfo.profile");
  auth.searchParams.set("access_type", "offline");
  auth.searchParams.set("prompt", "consent");
  auth.searchParams.set("include_granted_scopes", "true");
  auth.searchParams.set("state", state);
  return json({ ok: true, authorizationUrl: auth.toString(), expiresAt: expires });
}
async function callbackYouTube(request, env, url) {
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const providerError = url.searchParams.get("error");
  if (providerError) return page("YouTube connection cancelled", "Google authorization was not completed.");
  if (!state || !code || state.length > 200) return page("Connection failed", "The authorization response was incomplete.");
  const row = await env.DB.prepare(
    "UPDATE user_oauth_states SET consumed_at=? WHERE state_hash=? AND platform='youtube' AND consumed_at IS NULL AND expires_at>? RETURNING user_id,redirect_uri"
  ).bind(new Date().toISOString(), await hash(state), new Date().toISOString()).first();
  if (!row) return page("Connection expired", "Please return to MyEarning AI and start the connection again.");
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) return page("Setup required", "The YouTube connection service is not fully configured.");
  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
        redirect_uri: row.redirect_uri, grant_type: "authorization_code"
      })
    });
    if (!tokenResponse.ok) return page("Authorization failed", "Google could not complete the account connection. Please retry.");
    const token = await tokenResponse.json();
    if (!token.access_token) return page("Authorization failed", "Google did not return an access token.");
    const grantedScopes = String(token.scope || "").split(" ").filter(Boolean);
    if (!grantedScopes.includes(YOUTUBE_SCOPE) || !grantedScopes.includes(YOUTUBE_READ_SCOPE)) {
      return page("Permission not granted", "MyEarning AI needs YouTube upload and channel-read permissions. Please reconnect and approve both requested permissions.");
    }
    const channelResponse = await fetch("https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { authorization: "Bearer " + token.access_token }
    });
    if (!channelResponse.ok) {
      const channelError = await channelResponse.json().catch(() => ({}));
      const reason = safe(channelError.error?.errors?.[0]?.reason || channelError.error?.status || "", 80);
      if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") {
        return page("YouTube API setup required", "The YouTube Data API v3 is not enabled for the Google Cloud project used by this OAuth app. Enable YouTube Data API v3, then reconnect.");
      }
      if (channelResponse.status === 403) {
        return page("YouTube channel permission denied", "Google authorization succeeded, but channel access was denied. Reconnect and approve YouTube channel-read permission for the same Google account.");
      }
      return page("Channel lookup failed", "YouTube could not complete the channel lookup. Please retry; if it continues, check that YouTube Data API v3 is enabled.");
    }
    const channelData = await channelResponse.json();
    const channel = channelData.items?.[0];
    if (!channel?.id) return page("YouTube channel not found", "Create a YouTube channel for this Google account, then connect again.");
    const accessCipher = await encrypt(env, token.access_token);
    const refreshCipher = token.refresh_token ? await encrypt(env, token.refresh_token) : null;
    const timestamp = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO user_platform_connections(id,user_id,platform,external_account_id,account_label,access_token_ciphertext,refresh_token_ciphertext,token_expires_at,scopes_json,connection_status,metadata_json,created_at,updated_at) " +
      "VALUES(?,?,'youtube',?,?,?,?,?,?,'active',?,?,?) ON CONFLICT(user_id,platform) DO UPDATE SET " +
      "external_account_id=excluded.external_account_id,account_label=excluded.account_label,access_token_ciphertext=excluded.access_token_ciphertext," +
      "refresh_token_ciphertext=COALESCE(excluded.refresh_token_ciphertext,user_platform_connections.refresh_token_ciphertext)," +
      "token_expires_at=excluded.token_expires_at,scopes_json=excluded.scopes_json,connection_status='active',metadata_json=excluded.metadata_json,updated_at=excluded.updated_at"
    ).bind(
      crypto.randomUUID(), row.user_id, channel.id, safe(channel.snippet?.title), accessCipher, refreshCipher,
      new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString(),
      JSON.stringify(String(token.scope || YOUTUBE_SCOPE).split(" ")),
      JSON.stringify({ channelTitle: safe(channel.snippet?.title), channelUrl: "https://www.youtube.com/channel/" + channel.id }),
      timestamp, timestamp
    ).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
      .bind(row.user_id, "youtube_account_connected", JSON.stringify({ channelId: channel.id }), timestamp).run();
    return page("YouTube connected", "Your YouTube channel " + safe(channel.snippet?.title) + " is now securely connected to this MyEarning AI account.", true);
  } catch {
    return page("Connection could not be saved", "A secure connection error occurred. No token details were displayed. Please retry.");
  }
}
async function startGumroad(request, env, user) {
  // Support the original Cloudflare secret/variable name as well as the newer
  // explicit OAuth name. Never expose the redirect URI or credential values.
  const redirectUri = env.GUMROAD_OAUTH_REDIRECT_URI || env.GUMROAD_REDIRECT_URI;
  const missingConfig = [
    ...["GUMROAD_CLIENT_ID", "GUMROAD_CLIENT_SECRET"].filter(name => !env[name]),
    ...(!redirectUri ? ["GUMROAD_REDIRECT_URI"] : [])
  ];
  if (missingConfig.length) return json({ error: "GUMROAD_OAUTH_NOT_CONFIGURED", missingConfiguration: missingConfig }, 503);
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) return json({ error: "PUBLISHING_ENCRYPTION_NOT_CONFIGURED" }, 503);
  const state = randomToken(32);
  const created = new Date().toISOString();
  const expires = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO user_oauth_states(id,user_id,platform,state_hash,redirect_uri,expires_at,created_at) VALUES(?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), user.id, "gumroad", await hash(state), redirectUri, expires, created).run();
  const auth = new URL("https://gumroad.com/oauth/authorize");
  auth.searchParams.set("client_id", env.GUMROAD_CLIENT_ID);
  auth.searchParams.set("redirect_uri", redirectUri);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", "edit_products");
  auth.searchParams.set("state", state);
  return json({ ok: true, authorizationUrl: auth.toString(), expiresAt: expires });
}
async function callbackGumroad(request, env, url) {
  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  if (url.searchParams.get("error")) return page("Gumroad connection cancelled", "Gumroad authorization was not completed.");
  if (!state || !code || state.length > 200) return page("Connection failed", "The authorization response was incomplete.");
  const row = await env.DB.prepare(
    "UPDATE user_oauth_states SET consumed_at=? WHERE state_hash=? AND platform='gumroad' AND consumed_at IS NULL AND expires_at>? RETURNING user_id,redirect_uri"
  ).bind(new Date().toISOString(), await hash(state), new Date().toISOString()).first();
  if (!row) return page("Connection expired", "Please return to MyEarning AI and start the connection again.");
  if (!env.GUMROAD_CLIENT_ID || !env.GUMROAD_CLIENT_SECRET) return page("Setup required", "The Gumroad connection service is not fully configured.");
  try {
    const tokenResponse = await fetch("https://api.gumroad.com/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: env.GUMROAD_CLIENT_ID, client_secret: env.GUMROAD_CLIENT_SECRET,
        redirect_uri: row.redirect_uri, grant_type: "authorization_code"
      })
    });
    if (!tokenResponse.ok) return page("Authorization failed", "Gumroad could not complete the account connection. Please retry.");
    const token = await tokenResponse.json();
    if (!token.access_token) return page("Authorization failed", "Gumroad did not return an access token.");
    const profileResponse = await fetch("https://api.gumroad.com/v2/user?access_token=" + encodeURIComponent(token.access_token));
    if (!profileResponse.ok) return page("Account lookup failed", "Gumroad authorized the account, but the seller profile could not be read.");
    const profile = await profileResponse.json();
    const seller = profile.user || profile;
    if (profile.success === false) return page("Account lookup failed", "Gumroad did not confirm the seller account.");
    const externalId = safe(seller.user_id || seller.id || seller.email, 180);
    if (!externalId) return page("Account lookup failed", "Gumroad did not return a stable seller account identifier.");
    const accessCipher = await encrypt(env, token.access_token);
    const timestamp = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO user_platform_connections(id,user_id,platform,external_account_id,account_label,access_token_ciphertext,refresh_token_ciphertext,token_expires_at,scopes_json,connection_status,metadata_json,created_at,updated_at) " +
      "VALUES(?,?,'gumroad',?,?,?,NULL,?,?, 'active',?,?,?) ON CONFLICT(user_id,platform) DO UPDATE SET " +
      "external_account_id=excluded.external_account_id,account_label=excluded.account_label,access_token_ciphertext=excluded.access_token_ciphertext," +
      "token_expires_at=excluded.token_expires_at,scopes_json=excluded.scopes_json,connection_status='active',metadata_json=excluded.metadata_json,updated_at=excluded.updated_at"
    ).bind(
      crypto.randomUUID(), row.user_id, externalId, safe(seller.name || seller.username || seller.email || "Gumroad seller"),
      accessCipher, token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000).toISOString() : null,
      JSON.stringify(["edit_products"]), JSON.stringify({ profileUrl: safe(seller.url || seller.profile_url || ""), currency: safe(seller.currency || seller.default_currency || "") }), timestamp, timestamp
    ).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
      .bind(row.user_id, "gumroad_account_connected", JSON.stringify({ sellerId: externalId }), timestamp).run();
    return page("Gumroad connected", "Your Gumroad seller account is securely connected to this MyEarning AI account.", true, "gumroad");
  } catch {
    return page("Connection could not be saved", "A secure connection error occurred. No token details were displayed. Please retry.");
  }
}
async function gumroadToken(env, userId) {
  const row = await env.DB.prepare(
    "SELECT access_token_ciphertext,token_expires_at,connection_status FROM user_platform_connections WHERE user_id=? AND platform='gumroad'"
  ).bind(userId).first();
  if (!row || row.connection_status !== "active") throw new Error("GUMROAD_NOT_CONNECTED");
  const expiresAt = Date.parse(row.token_expires_at || "");
  if (row.token_expires_at && (!Number.isFinite(expiresAt) || expiresAt <= Date.now() + 60000)) {
    await env.DB.prepare("UPDATE user_platform_connections SET connection_status='reauthorization_required',updated_at=? WHERE user_id=? AND platform='gumroad'")
      .bind(new Date().toISOString(), userId).run();
    throw new Error("GUMROAD_REAUTHORIZATION_REQUIRED");
  }
  return decrypt(env, row.access_token_ciphertext);
}
async function gumroadApi(path, token, method, form) {
  const url = new URL("https://api.gumroad.com/v2" + path);
  url.searchParams.set("access_token", token);
  const response = await fetch(url, {
    method,
    headers: form ? { "content-type": "application/x-www-form-urlencoded" } : {},
    body: form ? form.toString() : undefined
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.success === false) throw new Error("GUMROAD_API_" + response.status);
  return body;
}
async function loadGumroadIdentity(env, userId) {
  const connection = await env.DB.prepare(
    "SELECT external_account_id,account_label,connection_status,metadata_json FROM user_platform_connections WHERE user_id=? AND platform='gumroad'"
  ).bind(userId).first();
  if (!connection) return { connected: false, verified: false, error: "GUMROAD_NOT_CONNECTED" };
  if (connection.connection_status !== "active") {
    return { connected: true, verified: false, label: safe(connection.account_label), error: "GUMROAD_REAUTHORIZATION_REQUIRED" };
  }
  try {
    const accessToken = await gumroadToken(env, userId);
    const profile = await gumroadApi("/user", accessToken, "GET", null);
    const seller = profile.user || profile;
    const accountId = safe(seller.user_id || seller.id || seller.email, 180);
    if (profile.success === false || !accountId) {
      return { connected: true, verified: false, error: "GUMROAD_IDENTITY_UNAVAILABLE" };
    }
    if (accountId !== String(connection.external_account_id || "")) {
      return { connected: true, verified: false, error: "GUMROAD_IDENTITY_MISMATCH" };
    }
    const metadata = (() => { try { return JSON.parse(connection.metadata_json || "{}"); } catch { return {}; } })();
    return {
      connected: true, verified: true, accessToken, accountId,
      name: safe(seller.name || seller.username || connection.account_label, 180),
      username: safe(seller.username, 100),
      email: safe(seller.email, 180),
      profileUrl: safe(seller.url || seller.profile_url || seller.user_url || metadata.profileUrl || "", 500),
      currency: safe(seller.currency || seller.default_currency || metadata.currency || "", 12).toUpperCase()
    };
  } catch (error) {
    return { connected: true, verified: false, label: safe(connection.account_label), error: safe(error?.message || "GUMROAD_IDENTITY_LOOKUP_FAILED", 120) };
  }
}
async function createGumroadDraft(request, env, user) {
  const jobId = safe(request.headers.get("x-source-job-id"), 80);
  const decodeProductHeader = value => { try { return decodeURIComponent(String(value || "").replace(/\+/g, " ")); } catch { return ""; } };
  const productName = safe(decodeProductHeader(request.headers.get("x-product-name")), 100);
  const description = safe(decodeProductHeader(request.headers.get("x-product-description")), 5000);
  const priceMinor = Number(request.headers.get("x-product-price-minor"));
  if (!jobId || !productName || !description || !Number.isSafeInteger(priceMinor) || priceMinor < 1 || priceMinor > 100000000) {
    return json({ error: "INVALID_GUMROAD_PRODUCT_METADATA" }, 400);
  }
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/zip")) return json({ error: "ZIP_PRODUCT_FILE_REQUIRED" }, 415);
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > 95 * 1024 * 1024) return json({ error: "PRODUCT_FILE_SIZE_OUT_OF_RANGE" }, 413);
  const job = await env.DB.prepare("SELECT id,title,status,review_decision,reviewed_at,artifact_json FROM user_jobs WHERE id=? AND user_id=?")
    .bind(jobId, user.id).first();
  if (!job) return json({ error: "JOB_NOT_FOUND" }, 404);
  if (job.status !== "ready_for_review" || job.review_decision !== "approved" || !job.reviewed_at) return json({ error: "CONTENT_APPROVAL_REQUIRED" }, 409);
  let artifact;
  try { artifact = JSON.parse(job.artifact_json || "{}"); } catch { return json({ error: "ARTIFACT_INVALID" }, 409); }
  const verification = artifact.exportVerification;
  if (!verification || !/^[a-f0-9]{64}$/.test(String(verification.sha256 || "")) ||
      Number(verification.bytes) !== bytes.byteLength || !Array.isArray(verification.entries)) {
    return json({ error: "VERIFIED_PRODUCT_EXPORT_REQUIRED" }, 409);
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actualSha256 = [...digest].map(value => value.toString(16).padStart(2, "0")).join("");
  if (actualSha256 !== verification.sha256) return json({ error: "PRODUCT_EXPORT_DIGEST_MISMATCH" }, 409);
  if (safe(job.title, 100) !== productName || safe(artifact.output?.listingDescription, 5000) !== description) {
    return json({ error: "PRODUCT_METADATA_DOES_NOT_MATCH_APPROVED_ARTIFACT" }, 409);
  }
  const existing = await env.DB.prepare("SELECT id,external_product_id,external_url,status,product_name,price_minor FROM user_gumroad_drafts WHERE user_id=? AND source_job_id=?")
    .bind(user.id, jobId).first();
  if (existing) return json({ ok: true, alreadyCreated: true, draftId: existing.id, productId: existing.external_product_id, productUrl: existing.external_url, status: existing.status });
  const identity = await loadGumroadIdentity(env, user.id);
  if (!identity.verified) return json({ error: identity.error || "GUMROAD_IDENTITY_NOT_VERIFIED" }, 409);
  const token = identity.accessToken;
  const currency = identity.currency || "ACCOUNT_DEFAULT";
  const claimTimestamp = new Date().toISOString();
  const claimId = crypto.randomUUID();
  const initialClaim = await env.DB.prepare(
    "INSERT OR IGNORE INTO user_gumroad_draft_creation_claims(id,user_id,source_job_id,gumroad_account_id,status,created_at,updated_at) VALUES(?,?,?,?,'creating',?,?)"
  ).bind(claimId, user.id, jobId, identity.accountId, claimTimestamp, claimTimestamp).run();
  let creationClaimed = Number(initialClaim?.meta?.changes || 0) > 0;
  if (!creationClaimed) {
    const retryClaim = await env.DB.prepare(
      "UPDATE user_gumroad_draft_creation_claims SET status='creating',updated_at=? WHERE user_id=? AND source_job_id=? AND gumroad_account_id=? AND status='failed'"
    ).bind(claimTimestamp, user.id, jobId, identity.accountId).run();
    creationClaimed = Number(retryClaim?.meta?.changes || 0) > 0;
  }
  if (!creationClaimed) return json({ error: "GUMROAD_DRAFT_CREATION_REQUIRES_RECONCILIATION" }, 409);
  let productCreateStarted = false;
  try {
    const presignForm = new URLSearchParams({ filename: "myearning-product.zip", file_size: String(bytes.byteLength) });
    const presign = await gumroadApi("/files/presign", token, "POST", presignForm);
    const part = presign.parts?.[0];
    if (!presign.upload_id || !presign.key || !part?.presigned_url || presign.parts.length !== 1) throw new Error("GUMROAD_UPLOAD_SESSION_INVALID");
    const uploadUrl = new URL(part.presigned_url);
    if (uploadUrl.protocol !== "https:" || !(uploadUrl.hostname === "s3.amazonaws.com" || uploadUrl.hostname.endsWith(".amazonaws.com"))) {
      throw new Error("GUMROAD_UPLOAD_HOST_INVALID");
    }
    const uploaded = await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "application/zip" }, body: bytes });
    const etag = uploaded.headers.get("etag");
    if (!uploaded.ok || !etag) throw new Error("GUMROAD_FILE_UPLOAD_FAILED");
    const completeForm = new URLSearchParams();
    completeForm.set("upload_id", presign.upload_id);
    completeForm.set("key", presign.key);
    completeForm.set("parts[][part_number]", String(part.part_number || 1));
    completeForm.set("parts[][etag]", etag);
    const complete = await gumroadApi("/files/complete", token, "POST", completeForm);
    if (!complete.file_url) throw new Error("GUMROAD_FILE_FINALIZATION_FAILED");
    const productForm = new URLSearchParams();
    productForm.set("name", productName);
    productForm.set("price", String(priceMinor));
    productForm.set("description", description);
    productForm.set("published", "false");
    productForm.set("files[][url]", complete.file_url);
    productForm.set("files[][name]", "MyEarning product package.zip");
    // From this point onward a network error can mean Gumroad created the
    // product but its response was lost. Keep the durable claim blocking retries.
    productCreateStarted = true;
    const product = await gumroadApi("/products", token, "POST", productForm);
    const external = product.product || product;
    const externalId = safe(external.id, 100);
    if (!externalId) throw new Error("GUMROAD_PRODUCT_CREATE_FAILED");
    const timestamp = new Date().toISOString();
    const draftId = crypto.randomUUID();
    const productUrl = safe(external.short_url || external.url || "", 500);
    // Persist the draft, its seller binding, and the completed claim atomically.
    // If this batch fails after Gumroad created the product, the 'creating' claim
    // remains and prevents a second external product from being created on retry.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO user_gumroad_drafts(id,user_id,source_job_id,external_product_id,external_url,product_name,price_minor,currency,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?, 'draft',?,?)"
      ).bind(draftId, user.id, jobId, externalId, productUrl, productName, priceMinor, currency, timestamp, timestamp),
      env.DB.prepare(
        "INSERT INTO user_gumroad_draft_accounts(draft_id,user_id,source_job_id,gumroad_account_id,created_at) VALUES(?,?,?,?,?)"
      ).bind(draftId, user.id, jobId, identity.accountId, timestamp),
      env.DB.prepare(
        "UPDATE user_gumroad_draft_creation_claims SET status='completed',updated_at=? WHERE user_id=? AND source_job_id=? AND status='creating'"
      ).bind(timestamp, user.id, jobId)
    ]);
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, jobId, "gumroad_draft_created", JSON.stringify({ productId: externalId, priceMinor, currency }), timestamp).run();
    return json({ ok: true, draftId, productId: externalId, productUrl, status: "draft", priceMinor, currency });
  } catch (error) {
    // Only failures before the product-create request are known not to have
    // produced an external product. Those claims may be safely retried.
    if (!productCreateStarted) {
      await env.DB.prepare(
        "UPDATE user_gumroad_draft_creation_claims SET status='failed',updated_at=? WHERE user_id=? AND source_job_id=? AND status='creating'"
      ).bind(new Date().toISOString(), user.id, jobId).run();
    }
    return json({ error: safe(error?.message || "GUMROAD_DRAFT_CREATE_FAILED", 120) }, 502);
  }
}
async function listGumroadDrafts(env, user) {
  const rows = await env.DB.prepare(
    "SELECT draft.id,draft.source_job_id,draft.external_product_id,draft.external_url,draft.product_name,draft.price_minor,draft.currency," +
    "CASE WHEN draft.status='published' OR EXISTS (" +
    "SELECT 1 FROM user_publish_jobs published WHERE published.user_id=draft.user_id " +
    "AND published.source_job_id=draft.source_job_id AND published.platform='gumroad' AND published.status='published'" +
    ") THEN 'published' ELSE draft.status END AS status," +
    "draft.publish_confirmed_at,draft.created_at,draft.updated_at FROM user_gumroad_drafts draft " +
    "WHERE draft.user_id=? ORDER BY draft.created_at DESC"
  ).bind(user.id).all();
  return json({ drafts: rows.results || [] });
}
export async function getGumroadProductsForUser(env, user) {
  const identity = await loadGumroadIdentity(env, user.id);
  if (!identity.verified) throw new Error(identity.error || "GUMROAD_IDENTITY_NOT_VERIFIED");
  const products = [];
  const seenIds = new Set();
  let nextPath = "/products";
  for (let page = 0; page < 10 && nextPath; page++) {
    const response = await gumroadApi(nextPath, identity.accessToken, "GET", null);
    const rows = Array.isArray(response.products) ? response.products : [];
    const freshRows = rows.filter(product => product?.id && !seenIds.has(String(product.id)));
    for (const product of freshRows) seenIds.add(String(product.id));
    products.push(...freshRows);
    const nextUrl = String(response.next_page_url || "");
    if (!nextUrl || freshRows.length === 0) break;
    try {
      const parsedNext = new URL(nextUrl);
      const pageValue = parsedNext.searchParams.get("page");
      if (parsedNext.hostname !== "api.gumroad.com" || parsedNext.pathname !== "/v2/products" || !pageValue) break;
      nextPath = "/products?page=" + encodeURIComponent(pageValue);
    } catch { break; }
  }
  return products.map(product => ({
    id: safe(product.id, 120),
    name: safe(product.name, 180),
    description: safe(product.description, 5000),
    price: Number.isFinite(Number(product.price)) ? Math.max(0, Number(product.price)) : null,
    currency: safe(product.currency, 12).toUpperCase(),
    short_url: /^https:\/\//i.test(String(product.short_url || "")) ? safe(product.short_url, 500) : "",
    published: product.published === true,
    tags: Array.isArray(product.tags) ? product.tags.map(tag => safe(tag, 60)).filter(Boolean).slice(0, 20) : [],
    sales_count: Number.isFinite(Number(product.sales_count)) ? Math.max(0, Number(product.sales_count)) : null,
    sales_usd_cents: Number.isFinite(Number(product.sales_usd_cents)) ? Math.max(0, Number(product.sales_usd_cents)) : null,
    thumbnail_url: /^https:\/\//i.test(String(product.thumbnail_url || "")) ? safe(product.thumbnail_url, 1000) : "",
    file_info_available: Boolean(product.file_info && typeof product.file_info === "object" && Object.keys(product.file_info).length)
  })).filter(product => product.id && product.name);
}

export async function applyGumroadProductMetadata(env, user, productId, updates) {
  const id = safe(productId, 120);
  const name = safe(updates?.name, 100);
  const description = safe(updates?.description, 5000);
  const price = updates?.price === undefined || updates?.price === null ? null : Number(updates.price);
  const summary = updates?.summary === undefined || updates?.summary === null ? "" : safe(updates.summary, 250);
  const tags = Array.isArray(updates?.tags) ? [...new Set(updates.tags.map(tag => safe(tag, 20).toLowerCase()).filter(tag => tag.length >= 2))].slice(0, 10) : null;
  if (!id || !name || description.length < 180 ||
      (price !== null && (!Number.isSafeInteger(price) || price < 1 || price > 100000000)) ||
      (tags !== null && (tags.length < 3 || tags.some(tag => tag.length < 2)))) {
    throw new Error("GUMROAD_PRODUCT_UPDATE_INVALID");
  }
  const identity = await loadGumroadIdentity(env, user.id);
  if (!identity.verified) throw new Error(identity.error || "GUMROAD_IDENTITY_NOT_VERIFIED");
  const products = await getGumroadProductsForUser(env, user);
  if (!products.some(product => product.id === id)) throw new Error("GUMROAD_PRODUCT_NOT_OWNED_BY_ACCOUNT");
  const form = new URLSearchParams({ name, description });
  if (price !== null) form.set("price", String(price));
  if (summary) form.set("custom_summary", summary);
  if (tags !== null) tags.forEach(tag => form.append("tags[]", tag));
  const response = await gumroadApi("/products/" + encodeURIComponent(id), identity.accessToken, "PUT", form);
  const timestamp = new Date().toISOString();
  await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind(user.id, "gumroad_product_listing_optimized", JSON.stringify({
      productId: id, nameUpdated: true, descriptionUpdated: true, summaryUpdated: Boolean(summary), tagsUpdated: tags !== null, priceUpdated: price !== null
    }), timestamp).run();
  const updated = response.product || response;
  return {
    ok: response.success !== false,
    productId: id,
    name: safe(updated.name || name, 100),
    descriptionUpdated: true,
    summaryUpdated: Boolean(summary),
    tagsUpdated: tags !== null,
    price: price !== null ? price : (Number.isFinite(Number(updated.price)) ? Number(updated.price) : null),
    shortUrl: safe(updated.short_url || updated.url || "", 500)
  };
}

async function publishGumroadDraft(request, env, user, draftId) {
  if (request.headers.get("x-publish-confirmed") !== "true") return json({ error: "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED" }, 400);
  const draft = await env.DB.prepare("SELECT * FROM user_gumroad_drafts WHERE id=? AND user_id=?").bind(draftId, user.id).first();
  if (!draft) return json({ error: "GUMROAD_DRAFT_NOT_FOUND" }, 404);
  if (draft.status === "published") return json({ ok: true, alreadyPublished: true, productUrl: draft.external_url });
  const existingPublish = await env.DB.prepare(
    "SELECT status,external_url FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='gumroad'"
  ).bind(user.id, draft.source_job_id).first();
  if (existingPublish?.status === "published") return json({ ok: true, alreadyPublished: true, productUrl: existingPublish.external_url });
  if (existingPublish && ["queued", "uploading"].includes(existingPublish.status)) return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  const identity = await loadGumroadIdentity(env, user.id);
  if (!identity.verified) return json({ error: identity.error || "GUMROAD_IDENTITY_NOT_VERIFIED" }, 409);
  const draftAccount = await env.DB.prepare(
    "SELECT gumroad_account_id FROM user_gumroad_draft_accounts WHERE draft_id=? AND user_id=?"
  ).bind(draftId, user.id).first();
  if (!draftAccount?.gumroad_account_id || draftAccount.gumroad_account_id !== identity.accountId) {
    return json({ error: "GUMROAD_DRAFT_ACCOUNT_MISMATCH" }, 409);
  }
  const token = identity.accessToken;
  const timestamp = new Date().toISOString();
  const publishId = crypto.randomUUID();
  const insertClaim = await env.DB.prepare(
    "INSERT OR IGNORE INTO user_publish_jobs(id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,publish_confirmed_at,external_item_id,external_url,request_metadata_json,created_at,updated_at) " +
    "VALUES(?,?,?,'gumroad','uploading',?,?,?,?,?,?,?,?)"
  ).bind(publishId, user.id, draft.source_job_id, user.id + ':' + draft.source_job_id + ':gumroad',
    draft.created_at, timestamp, draft.external_product_id, draft.external_url,
    JSON.stringify({ productName: draft.product_name, priceMinor: draft.price_minor, currency: draft.currency }), timestamp, timestamp).run();
  // Claim retries from failed/cancelled only with a conditional update. This closes
  // the race where two Publish Now requests both pass the initial status read.
  let claimed = Number(insertClaim?.meta?.changes || 0) > 0;
  if (!claimed) {
    const retryClaim = await env.DB.prepare(
      "UPDATE user_publish_jobs SET status='uploading',error_code=NULL,publish_confirmed_at=?,updated_at=? " +
      "WHERE user_id=? AND source_job_id=? AND platform='gumroad' AND status IN ('failed','cancelled')"
    ).bind(timestamp, timestamp, user.id, draft.source_job_id).run();
    claimed = Number(retryClaim?.meta?.changes || 0) > 0;
  }
  if (!claimed) return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  try {
    const enabled = await gumroadApi("/products/" + encodeURIComponent(draft.external_product_id) + "/enable", token, "PUT", null);
    if (enabled?.success !== true) throw new Error("GUMROAD_ENABLE_NOT_CONFIRMED");
    const finalized = await env.DB.prepare(
      "UPDATE user_publish_jobs SET status='published',external_item_id=?,external_url=?,result_metadata_json=?,completed_at=?,updated_at=? " +
      "WHERE user_id=? AND source_job_id=? AND platform='gumroad' AND status='uploading'"
    ).bind(draft.external_product_id, draft.external_url, JSON.stringify({ success: enabled.success !== false }),
      timestamp, timestamp, user.id, draft.source_job_id).run();
    if (Number(finalized?.meta?.changes || 0) === 0) {
      return json({ error: "GUMROAD_PUBLISH_CLAIM_LOST" }, 409);
    }
    await env.DB.prepare("UPDATE user_gumroad_drafts SET status='published',publish_confirmed_at=?,updated_at=? WHERE id=? AND user_id=?")
      .bind(timestamp, timestamp, draftId, user.id).run();
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, draft.source_job_id, "gumroad_product_published", JSON.stringify({ productId: draft.external_product_id }), timestamp).run();
    return json({ ok: true, productUrl: draft.external_url, status: "published" });
  } catch (error) {
    const code = safe(error?.message || "GUMROAD_PUBLISH_FAILED", 120);
    await env.DB.prepare("UPDATE user_publish_jobs SET status='failed',error_code=?,updated_at=? WHERE user_id=? AND source_job_id=? AND platform='gumroad' AND status='uploading'")
      .bind(code, new Date().toISOString(), user.id, draft.source_job_id).run();
    return json({ error: code }, 502);
  }
}
async function freshYouTubeAccessToken(env, userId) {
  const row = await env.DB.prepare(
    "SELECT access_token_ciphertext,refresh_token_ciphertext,token_expires_at,connection_status FROM user_platform_connections WHERE user_id=? AND platform='youtube'"
  ).bind(userId).first();
  if (!row || row.connection_status !== "active") throw new Error("YOUTUBE_NOT_CONNECTED");
  const expiresAt = Date.parse(row.token_expires_at || "");
  if (row.access_token_ciphertext && Number.isFinite(expiresAt) && expiresAt > Date.now() + 120000) {
    return await decrypt(env, row.access_token_ciphertext);
  }
  if (!row.refresh_token_ciphertext || !env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) {
    await env.DB.prepare("UPDATE user_platform_connections SET connection_status='reauthorization_required',updated_at=? WHERE user_id=? AND platform='youtube'")
      .bind(new Date().toISOString(), userId).run();
    throw new Error("YOUTUBE_REAUTHORIZATION_REQUIRED");
  }
  const refreshToken = await decrypt(env, row.refresh_token_ciphertext);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_OAUTH_CLIENT_ID,
      client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: "refresh_token"
    })
  });
  if (!response.ok) {
    await env.DB.prepare("UPDATE user_platform_connections SET connection_status='reauthorization_required',updated_at=? WHERE user_id=? AND platform='youtube'")
      .bind(new Date().toISOString(), userId).run();
    throw new Error("YOUTUBE_TOKEN_REFRESH_FAILED");
  }
  const token = await response.json();
  if (!token.access_token) throw new Error("YOUTUBE_TOKEN_REFRESH_FAILED");
  const timestamp = new Date().toISOString();
  await env.DB.prepare("UPDATE user_platform_connections SET access_token_ciphertext=?,token_expires_at=?,updated_at=? WHERE user_id=? AND platform='youtube'")
    .bind(await encrypt(env, token.access_token), new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString(), timestamp, userId).run();
  return token.access_token;
}
async function startYouTubeResumableUpload(request, env, user) {
  if (request.headers.get("x-publish-confirmed") !== "true") return json({ error: "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED" }, 400);
  let input;
  try { input = await request.json(); } catch { return json({ error: "INVALID_UPLOAD_METADATA" }, 400); }
  const jobId = safe(input?.sourceJobId, 80);
  const title = safe(input?.title, 100);
  const description = safe(input?.description, 4500);
  const privacy = safe(input?.privacy || "private", 16);
  const totalBytes = Number(input?.sizeBytes);
  let tags = Array.isArray(input?.tags) ? input.tags.map(tag => safe(String(tag || "").replace(/^#/, ""), 100)).filter(Boolean) : [];
  const uniqueTags = [];
  let tagChars = 0;
  for (const tag of [...new Set(tags)]) {
    const cost = tag.length + (uniqueTags.length ? 1 : 0);
    if (uniqueTags.length >= 30 || tagChars + cost > 500) continue;
    uniqueTags.push(tag); tagChars += cost;
  }
  if (!jobId || !title || !description || !["private", "unlisted", "public"].includes(privacy) ||
      !Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > 256 * 1024 * 1024 * 1024) {
    return json({ error: "INVALID_UPLOAD_METADATA" }, 400);
  }
  const job = await env.DB.prepare(
    "SELECT id,title,summary,status,review_decision,reviewed_at,artifact_json FROM user_jobs WHERE id=? AND user_id=?"
  ).bind(jobId, user.id).first();
  if (!job) return json({ error: "JOB_NOT_FOUND" }, 404);
  if (job.status !== "ready_for_review" || job.review_decision !== "approved" || !job.reviewed_at) {
    return json({ error: "CONTENT_APPROVAL_REQUIRED" }, 409);
  }
  const existing = await env.DB.prepare(
    "SELECT id,status,external_item_id,external_url,request_metadata_json,result_metadata_json,error_code FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'"
  ).bind(user.id, jobId).first();
  if (existing?.status === "published") {
    return json({ ok: true, alreadyPublished: true, videoId: existing.external_item_id, videoUrl: existing.external_url });
  }
  if (existing?.status === "uploading") {
    if (String(existing.error_code || "").startsWith("YOUTUBE_COMPLETION_VERIFYING:")) {
      return json({ error: "YOUTUBE_COMPLETION_ALREADY_IN_PROGRESS" }, 409);
    }
    let prior = {};
    try { prior = JSON.parse(existing.result_metadata_json || "{}"); } catch {}
    if (prior.uploadUrlCiphertext) {
      const uploadUrl = await decrypt(env, prior.uploadUrlCiphertext);
      let uploadHost = "";
      try { uploadHost = new URL(uploadUrl).hostname; } catch {}
      const previousRequest = (() => { try { return JSON.parse(existing.request_metadata_json || "{}"); } catch { return {}; } })();
      if (!["youtube.googleapis.com", "www.googleapis.com"].includes(uploadHost) ||
          Number(previousRequest.bytes) !== totalBytes ||
          previousRequest.title !== title ||
          previousRequest.description !== description ||
          previousRequest.privacyStatus !== privacy ||
          JSON.stringify(Array.isArray(previousRequest.tags) ? previousRequest.tags : []) !== JSON.stringify(uniqueTags)) {
        return json({ error: "YOUTUBE_UPLOAD_SESSION_MISMATCH" }, 409);
      }
      return json({
        ok: true, resumed: true, publishId: existing.id, uploadUrl,
        chunkBytes: 8 * 1024 * 1024, totalBytes
      });
    }
    return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  }
  const timestamp = new Date().toISOString();
  const publishId = existing?.id || crypto.randomUUID();
  const metadata = { title, description, ...(uniqueTags.length ? { tags: uniqueTags } : {}), categoryId: "27" };
  const requestMetadata = JSON.stringify({ title, description, tags: uniqueTags, privacyStatus: privacy, contentType: "video/mp4", bytes: totalBytes });
  let claimed = false;
  if (existing) {
    // A resumable session may only be restarted from a terminal state. The
    // conditional update is the atomic claim shared by concurrent Publish Now calls.
    const retryClaim = await env.DB.prepare(
      "UPDATE user_publish_jobs SET status='uploading',error_code=NULL,publish_confirmed_at=?,request_metadata_json=?,updated_at=? " +
      "WHERE id=? AND user_id=? AND platform='youtube' AND status IN ('failed','cancelled')"
    ).bind(timestamp, requestMetadata, timestamp, publishId, user.id).run();
    claimed = Number(retryClaim?.meta?.changes || 0) > 0;
  } else {
    const insertClaim = await env.DB.prepare(
      "INSERT OR IGNORE INTO user_publish_jobs(id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,publish_confirmed_at,request_metadata_json,created_at,updated_at) VALUES(?,?,?,'youtube','uploading',?,?,?,?,?,?)"
    ).bind(publishId, user.id, jobId, user.id + ':' + jobId + ':youtube', job.reviewed_at, timestamp,
      requestMetadata, timestamp, timestamp).run();
    claimed = Number(insertClaim?.meta?.changes || 0) > 0;
  }
  if (!claimed) return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  try {
    const accessToken = await freshYouTubeAccessToken(env, user.id);
    const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        authorization: "Bearer " + accessToken,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": "video/mp4",
        "x-upload-content-length": String(totalBytes)
      },
      body: JSON.stringify({ snippet: metadata, status: { privacyStatus: privacy } })
    });
    const uploadUrl = init.headers.get("location");
    let uploadHost = "";
    try { uploadHost = new URL(uploadUrl || "").hostname; } catch {}
    if (!init.ok || !uploadUrl || !["youtube.googleapis.com", "www.googleapis.com"].includes(uploadHost)) {
      throw new Error("YOUTUBE_UPLOAD_SESSION_FAILED");
    }
    const sessionMetadata = JSON.stringify({
      uploadUrlCiphertext: await encrypt(env, uploadUrl),
      sessionCreatedAt: new Date().toISOString(),
      totalBytes
    });
    const savedSession = await env.DB.prepare(
      "UPDATE user_publish_jobs SET result_metadata_json=?,updated_at=? " +
      "WHERE id=? AND user_id=? AND platform='youtube' AND status='uploading' " +
      "AND (COALESCE(error_code,'') NOT LIKE 'YOUTUBE_COMPLETION_VERIFYING:%')"
    ).bind(sessionMetadata, new Date().toISOString(), publishId, user.id).run();
    if (Number(savedSession?.meta?.changes || 0) === 0) throw new Error("YOUTUBE_UPLOAD_SESSION_SAVE_FAILED");
    return json({ ok: true, publishId, uploadUrl, chunkBytes: 8 * 1024 * 1024, totalBytes });
  } catch (error) {
    const code = safe(error?.message || "YOUTUBE_UPLOAD_SESSION_FAILED", 120);
    await env.DB.prepare("UPDATE user_publish_jobs SET status='failed',error_code=?,updated_at=? WHERE id=? AND user_id=?")
      .bind(code, new Date().toISOString(), publishId, user.id).run();
    return json({ error: code }, 502);
  }
}

async function recoverExpiredYouTubeResumableUpload(request, env, user) {
  if (request.headers.get("x-publish-confirmed") !== "true") return json({ error: "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED" }, 400);
  let input;
  try { input = await request.json(); } catch { return json({ error: "INVALID_UPLOAD_RESULT" }, 400); }
  const publishId = safe(input?.publishId, 80);
  if (!publishId) return json({ error: "INVALID_UPLOAD_RESULT" }, 400);
  const row = await env.DB.prepare(
    "SELECT id,source_job_id,status,request_metadata_json,result_metadata_json,error_code FROM user_publish_jobs WHERE id=? AND user_id=? AND platform='youtube'"
  ).bind(publishId, user.id).first();
  if (!row) return json({ error: "PUBLISH_JOB_NOT_FOUND" }, 404);
  if (row.status !== "uploading") return json({ error: "PUBLISH_JOB_NOT_UPLOADING" }, 409);
  if (String(row.error_code || "").startsWith("YOUTUBE_COMPLETION_VERIFYING:")) {
    return json({ error: "YOUTUBE_COMPLETION_ALREADY_IN_PROGRESS" }, 409);
  }
  let metadata = {}, result = {};
  try { metadata = JSON.parse(row.request_metadata_json || "{}"); result = JSON.parse(row.result_metadata_json || "{}"); } catch {}
  const totalBytes = Number(metadata.bytes);
  if (!result.uploadUrlCiphertext || !Number.isSafeInteger(totalBytes) || totalBytes < 1) {
    return json({ error: "YOUTUBE_UPLOAD_SESSION_INVALID" }, 409);
  }
  let uploadUrl;
  try {
    uploadUrl = await decrypt(env, result.uploadUrlCiphertext);
    const parsed = new URL(uploadUrl);
    if (parsed.protocol !== "https:" || !["youtube.googleapis.com", "www.googleapis.com"].includes(parsed.hostname)) {
      return json({ error: "YOUTUBE_UPLOAD_SESSION_INVALID" }, 409);
    }
  } catch { return json({ error: "YOUTUBE_UPLOAD_SESSION_INVALID" }, 409); }
  let status;
  try {
    const probe = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Range": "bytes */" + totalBytes }
    });
    status = probe.status;
  } catch { return json({ error: "YOUTUBE_UPLOAD_SESSION_CHECK_FAILED" }, 502); }
  if (status !== 404 && status !== 410) {
    if (status === 308) return json({ ok: true, expired: false, resumable: true });
    if (status === 200 || status === 201) return json({ error: "YOUTUBE_UPLOAD_ALREADY_COMPLETED_RETRY_STATUS_CHECK" }, 409);
    return json({ error: "YOUTUBE_UPLOAD_SESSION_CHECK_FAILED", providerStatus: status }, 502);
  }
  const timestamp = new Date().toISOString();
  const expired = await env.DB.prepare(
    "UPDATE user_publish_jobs SET status='failed',error_code='YOUTUBE_UPLOAD_SESSION_EXPIRED',updated_at=? " +
    "WHERE id=? AND user_id=? AND platform='youtube' AND status='uploading' " +
    "AND (COALESCE(error_code,'') NOT LIKE 'YOUTUBE_COMPLETION_VERIFYING:%')"
  ).bind(timestamp, publishId, user.id).run();
  if (Number(expired?.meta?.changes || 0) === 0) return json({ error: "YOUTUBE_UPLOAD_RECOVERY_CLAIM_LOST" }, 409);
  await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
    .bind(user.id, row.source_job_id, "youtube_upload_session_expired", JSON.stringify({ publishId, providerStatus: status }), timestamp).run();
  return json({ ok: true, expired: true, retryAllowed: true });
}

async function completeYouTubeResumableUpload(request, env, user) {
  if (request.headers.get("x-publish-confirmed") !== "true") return json({ error: "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED" }, 400);
  let input;
  try { input = await request.json(); } catch { return json({ error: "INVALID_UPLOAD_RESULT" }, 400); }
  const publishId = safe(input?.publishId, 80);
  const videoId = safe(input?.videoId, 80);
  if (!publishId || !/^[A-Za-z0-9_-]{6,80}$/.test(videoId)) return json({ error: "INVALID_UPLOAD_RESULT" }, 400);
  const publish = await env.DB.prepare(
    "SELECT id,source_job_id,status,request_metadata_json,external_item_id,external_url FROM user_publish_jobs WHERE id=? AND user_id=? AND platform='youtube'"
  ).bind(publishId, user.id).first();
  if (!publish) return json({ error: "PUBLISH_JOB_NOT_FOUND" }, 404);
  if (publish.status === "published") {
    // Idempotent retries must return the server-verified publication, never a
    // caller-supplied video ID that could point to an unrelated video.
    const publishedVideoId = safe(publish.external_item_id, 80);
    if (!publishedVideoId) return json({ error: "PUBLISHED_VIDEO_RECORD_INVALID" }, 409);
    return json({
      ok: true,
      alreadyPublished: true,
      videoId: publishedVideoId,
      videoUrl: publish.external_url || "https://www.youtube.com/watch?v=" + encodeURIComponent(publishedVideoId)
    });
  }
  if (publish.status !== "uploading") return json({ error: "PUBLISH_JOB_NOT_UPLOADING" }, 409);
  // Completion verification is also an external side effect boundary. Claim it
  // atomically so duplicate client retries cannot both verify and write audit rows.
  // A stale claim can be recovered after five minutes if the Worker was interrupted.
  const verificationStartedAt = new Date().toISOString();
  const staleVerificationBefore = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const verificationClaimToken = "YOUTUBE_COMPLETION_VERIFYING:" + crypto.randomUUID();
  const verificationClaim = await env.DB.prepare(
    "UPDATE user_publish_jobs SET error_code=?,updated_at=? " +
    "WHERE id=? AND user_id=? AND platform='youtube' AND status='uploading' " +
    "AND (COALESCE(error_code,'') NOT LIKE 'YOUTUBE_COMPLETION_VERIFYING:%' OR updated_at<?)"
  ).bind(verificationClaimToken, verificationStartedAt, publishId, user.id, staleVerificationBefore).run();
  if (Number(verificationClaim?.meta?.changes || 0) === 0) {
    return json({ error: "YOUTUBE_COMPLETION_ALREADY_IN_PROGRESS" }, 409);
  }
  try {
    const accessToken = await freshYouTubeAccessToken(env, user.id);
    const check = await fetch("https://www.googleapis.com/youtube/v3/videos?part=snippet,status&id=" + encodeURIComponent(videoId), {
      headers: { authorization: "Bearer " + accessToken }
    });
    if (!check.ok) throw new Error("YOUTUBE_UPLOAD_CONFIRMATION_FAILED_" + check.status);
    const payload = await check.json();
    const video = Array.isArray(payload.items) ? payload.items[0] : null;
    if (!video?.id || video.id !== videoId) throw new Error("YOUTUBE_UPLOAD_NOT_FOUND");
    const metadata = JSON.parse(publish.request_metadata_json || "{}");
    if (video.snippet?.title !== metadata.title) throw new Error("YOUTUBE_UPLOAD_METADATA_MISMATCH");
    const privacy = video.status?.privacyStatus || metadata.privacyStatus || "private";
    const videoUrl = "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
    const timestamp = new Date().toISOString();
    const finalized = await env.DB.prepare("UPDATE user_publish_jobs SET status='published',external_item_id=?,external_url=?,result_metadata_json=?,error_code=NULL,completed_at=?,updated_at=? WHERE id=? AND user_id=? AND status='uploading' AND error_code=?")
      .bind(videoId, videoUrl, JSON.stringify({ privacyStatus: privacy }), timestamp, timestamp, publishId, user.id, verificationClaimToken).run();
    if (Number(finalized?.meta?.changes || 0) === 0) {
      return json({ error: "YOUTUBE_COMPLETION_CLAIM_LOST" }, 409);
    }
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, publish.source_job_id, "youtube_video_published", JSON.stringify({ videoId, privacyStatus: privacy }), timestamp).run();
    return json({ ok: true, videoId, videoUrl, privacyStatus: privacy });
  } catch (error) {
    const code = safe(error?.message || "YOUTUBE_UPLOAD_CONFIRMATION_FAILED", 120);
    await env.DB.prepare("UPDATE user_publish_jobs SET error_code=?,updated_at=? WHERE id=? AND user_id=? AND status='uploading' AND error_code=?")
      .bind(code, new Date().toISOString(), publishId, user.id, verificationClaimToken).run();
    return json({ error: code }, 502);
  }
}
async function publishYouTubeVideo(request, env, user) {
  if (request.headers.get("x-publish-confirmed") !== "true") return json({ error: "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED" }, 400);
  const jobId = safe(request.headers.get("x-source-job-id"), 80);
  const decodeHeader = value => {
    try { return decodeURIComponent(String(value || "").replace(/\+/g, " ")); }
    catch { return ""; }
  };
  const title = safe(decodeHeader(request.headers.get("x-video-title")), 100);
  const description = safe(decodeHeader(request.headers.get("x-video-description")), 4500);
  let tags = [];
  try {
    const parsedTags = JSON.parse(decodeHeader(request.headers.get("x-video-tags")));
    if (Array.isArray(parsedTags)) tags = parsedTags.map(tag => safe(String(tag || "").replace(/^#/, ""), 100)).filter(Boolean);
  } catch { /* Tags are optional for older app versions; never block a valid video upload. */ }
  const uniqueTags = [];
  let tagChars = 0;
  for (const tag of [...new Set(tags)]) {
    const cost = tag.length + (uniqueTags.length ? 1 : 0);
    if (uniqueTags.length >= 30 || tagChars + cost > 500) continue;
    uniqueTags.push(tag);
    tagChars += cost;
  }
  const privacy = safe(request.headers.get("x-video-privacy") || "private", 16);
  if (!jobId || !title || !description || !["private", "unlisted", "public"].includes(privacy)) return json({ error: "INVALID_PUBLISH_METADATA" }, 400);
  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("video/mp4")) return json({ error: "MP4_VIDEO_REQUIRED" }, 415);
  const video = await request.arrayBuffer();
  if (!video.byteLength || video.byteLength > 95 * 1024 * 1024) return json({ error: "VIDEO_SIZE_OUT_OF_RANGE" }, 413);
  const job = await env.DB.prepare(
    "SELECT id,title,summary,status,review_decision,reviewed_at,artifact_json FROM user_jobs WHERE id=? AND user_id=?"
  ).bind(jobId, user.id).first();
  if (!job) return json({ error: "JOB_NOT_FOUND" }, 404);
  if (job.status !== "ready_for_review" || job.review_decision !== "approved" || !job.reviewed_at) {
    return json({ error: "CONTENT_APPROVAL_REQUIRED" }, 409);
  }
  const existing = await env.DB.prepare("SELECT id,status,external_item_id,external_url FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")
    .bind(user.id, jobId).first();
  if (existing?.status === "published") return json({ ok: true, alreadyPublished: true, videoId: existing.external_item_id, videoUrl: existing.external_url });
  if (existing && ["queued", "uploading"].includes(existing.status)) return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  const timestamp = new Date().toISOString();
  const publishId = existing?.id || crypto.randomUUID();
  const requestMetadata = JSON.stringify({ title, privacyStatus: privacy, contentType: "video/mp4", bytes: video.byteLength });
  let claimed = false;
  if (existing) {
    const retryClaim = await env.DB.prepare(
      "UPDATE user_publish_jobs SET status='uploading',error_code=NULL,publish_confirmed_at=?,updated_at=? " +
      "WHERE id=? AND user_id=? AND platform='youtube' AND status IN ('failed','cancelled')"
    ).bind(timestamp, timestamp, publishId, user.id).run();
    claimed = Number(retryClaim?.meta?.changes || 0) > 0;
  } else {
    const insertClaim = await env.DB.prepare(
      "INSERT OR IGNORE INTO user_publish_jobs(id,user_id,source_job_id,platform,status,idempotency_key,content_approved_at,publish_confirmed_at,request_metadata_json,created_at,updated_at) VALUES(?,?,?,'youtube','uploading',?,?,?,?,?,?)"
    ).bind(publishId, user.id, jobId, user.id + ':' + jobId + ':youtube', job.reviewed_at, timestamp,
      requestMetadata, timestamp, timestamp).run();
    claimed = Number(insertClaim?.meta?.changes || 0) > 0;
  }
  if (!claimed) return json({ error: "PUBLISH_ALREADY_IN_PROGRESS" }, 409);
  let externalVideoId = null;
  let publicationPersisted = false;
  try {
    const accessToken = await freshYouTubeAccessToken(env, user.id);
    const metadata = {
      snippet: { title, description, ...(uniqueTags.length ? { tags: uniqueTags } : {}), categoryId: "27" },
      status: { privacyStatus: privacy }
    };
    const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
      method: "POST",
      headers: {
        authorization: "Bearer " + accessToken,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": "video/mp4",
        "x-upload-content-length": String(video.byteLength)
      },
      body: JSON.stringify(metadata)
    });
    const uploadUrl = init.headers.get("location");
    let uploadHost = "";
    try { uploadHost = new URL(uploadUrl || "").hostname; } catch {}
    if (!init.ok || !uploadUrl || !["youtube.googleapis.com", "www.googleapis.com"].includes(uploadHost)) throw new Error("YOUTUBE_UPLOAD_SESSION_FAILED");
    const uploaded = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "content-type": "video/mp4", "content-length": String(video.byteLength) },
      body: video
    });
    if (!uploaded.ok) throw new Error("YOUTUBE_MEDIA_UPLOAD_FAILED_" + uploaded.status);
    const result = await uploaded.json();
    const videoId = safe(result.id, 80);
    if (!videoId) throw new Error("YOUTUBE_UPLOAD_RESULT_INVALID");
    externalVideoId = videoId;
    const videoUrl = "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
    const finalized = await env.DB.prepare("UPDATE user_publish_jobs SET status='published',external_item_id=?,external_url=?,result_metadata_json=?,completed_at=?,updated_at=? WHERE id=? AND user_id=? AND platform='youtube' AND status='uploading'")
      .bind(videoId, videoUrl, JSON.stringify({ privacyStatus: privacy }), new Date().toISOString(), new Date().toISOString(), publishId, user.id).run();
    if (Number(finalized?.meta?.changes || 0) === 0) throw new Error("YOUTUBE_PUBLISH_CLAIM_LOST");
    publicationPersisted = true;
    await env.DB.prepare("INSERT INTO user_audit_log(user_id,job_id,event,detail_json,created_at) VALUES(?,?,?,?,?)")
      .bind(user.id, jobId, "youtube_video_published", JSON.stringify({ videoId, privacyStatus: privacy }), new Date().toISOString()).run();
    return json({ ok: true, videoId, videoUrl, privacyStatus: privacy });
  } catch (error) {
    const code = safe(error?.message || "YOUTUBE_PUBLISH_FAILED", 120);
    if (externalVideoId && publicationPersisted) {
      // The video is durably recorded as published. A secondary audit-write failure
      // must never downgrade it to failed and permit a duplicate upload on retry.
      return json({ ok: true, videoId: externalVideoId,
        videoUrl: "https://www.youtube.com/watch?v=" + encodeURIComponent(externalVideoId),
        privacyStatus: privacy, auditWarning: "PUBLISH_AUDIT_PENDING" });
    }
    if (externalVideoId) {
      // YouTube confirmed the upload but persistence did not. Keep the atomic claim
      // in uploading state so a retry cannot create a second copy of the video.
      return json({ error: "YOUTUBE_PUBLISH_RESULT_PERSISTENCE_PENDING", videoId: externalVideoId }, 502);
    }
    await env.DB.prepare("UPDATE user_publish_jobs SET status='failed',error_code=?,updated_at=? WHERE id=? AND user_id=? AND platform='youtube' AND status='uploading'")
      .bind(code, new Date().toISOString(), publishId, user.id).run();
    return json({ error: code }, 502);
  }
}
async function publishingAnalytics(env, user) {
  const rows = await env.DB.prepare(
    "SELECT published.external_item_id AS videoId,published.external_url AS videoUrl,j.title,j.studio,published.completed_at AS publishedAt " +
    "FROM user_publish_jobs published LEFT JOIN user_jobs j ON j.id=published.source_job_id AND j.user_id=published.user_id " +
    "WHERE published.user_id=? AND published.platform='youtube' AND published.status='published' " +
    "AND published.external_item_id IS NOT NULL ORDER BY COALESCE(published.completed_at,published.updated_at) DESC LIMIT 50"
  ).bind(user.id).all();
  const publishedVideos = rows.results || [];
  let youtube = { status: "no_published_videos", metricsScope: "basic_video_statistics_only", retentionMetricsAvailable: false, videos: [] };
  if (publishedVideos.length) {
    try {
      const token = await freshYouTubeAccessToken(env, user.id);
      const videos = [];
      for (let offset = 0; offset < publishedVideos.length; offset += 50) {
        const batch = publishedVideos.slice(offset, offset + 50);
        const url = new URL("https://www.googleapis.com/youtube/v3/videos");
        url.searchParams.set("part", "statistics,snippet,contentDetails");
        url.searchParams.set("id", batch.map(item => item.videoId).join(","));
        const response = await fetch(url, { headers: { authorization: "Bearer " + token } });
        if (!response.ok) throw new Error("YOUTUBE_ANALYTICS_API_" + response.status);
        const payload = await response.json();
        for (const item of payload.items || []) {
          const source = batch.find(row => row.videoId === item.id);
          const stats = item.statistics || {};
          videos.push({
            videoId: item.id,
            title: safe(item.snippet?.title || source?.title || "", 180),
            studio: safe(source?.studio || "", 40),
            videoUrl: source?.videoUrl || "https://www.youtube.com/watch?v=" + encodeURIComponent(item.id),
            publishedAt: source?.publishedAt || item.snippet?.publishedAt || null,
            views: Number.isFinite(Number(stats.viewCount)) ? Number(stats.viewCount) : null,
            likes: Number.isFinite(Number(stats.likeCount)) ? Number(stats.likeCount) : null,
            comments: Number.isFinite(Number(stats.commentCount)) ? Number(stats.commentCount) : null,
            duration: safe(item.contentDetails?.duration || "", 30)
          });
        }
      }
      youtube = {
        status: "available",
        metricsScope: "basic_video_statistics_only",
        retentionMetricsAvailable: false,
        note: "Views, likes and comments are current YouTube Data API snapshots. Audience retention, impressions and click-through rate are not included.",
        videos
      };
    } catch (error) {
      youtube = {
        status: "unavailable",
        metricsScope: "basic_video_statistics_only",
        retentionMetricsAvailable: false,
        error: safe(error?.message || "YOUTUBE_ANALYTICS_UNAVAILABLE", 120),
        videos: []
      };
    }
  }
  let gumroad = { status: "not_connected", metricsScope: "seller_product_sales_totals_only", products: [] };
  try {
    const products = await getGumroadProductsForUser(env, user);
    gumroad = {
      status: "available",
      metricsScope: "seller_product_sales_totals_only",
      note: "Sales count and gross USD totals are current Gumroad product snapshots; customer reviews, traffic and conversion are not inferred.",
      products: products.map(product => ({
        productId: product.id,
        name: product.name,
        url: product.short_url,
        salesCount: product.sales_count,
        salesUsdCents: product.sales_usd_cents
      }))
    };
  } catch (error) {
    const code = safe(error?.message || "GUMROAD_ANALYTICS_UNAVAILABLE", 120);
    gumroad = {
      status: code === "GUMROAD_NOT_CONNECTED" ? "not_connected" : "unavailable",
      metricsScope: "seller_product_sales_totals_only",
      error: code,
      products: []
    };
  }
  return json({ retrievedAt: new Date().toISOString(), youtube, gumroad });
}
async function listConnections(env, user) {
  const rows = await env.DB.prepare(
    "SELECT platform,external_account_id,account_label,token_expires_at,scopes_json,connection_status,metadata_json,updated_at " +
    "FROM user_platform_connections WHERE user_id=? ORDER BY platform"
  ).bind(user.id).all();
  return (rows.results || []).map(row => ({
    platform: row.platform, accountId: row.external_account_id, label: row.account_label,
    expiresAt: row.token_expires_at, scopes: JSON.parse(row.scopes_json || "[]"),
    status: row.connection_status, metadata: JSON.parse(row.metadata_json || "{}"), updatedAt: row.updated_at
  }));
}
async function disconnectPlatform(env, user, platform) {
  const row = await env.DB.prepare("SELECT access_token_ciphertext,refresh_token_ciphertext FROM user_platform_connections WHERE user_id=? AND platform=?")
    .bind(user.id, platform).first();
  if (!row) return json({ ok: true, disconnected: false });
  if (platform === "youtube") {
    try {
      const token = row.refresh_token_ciphertext ? await decrypt(env, row.refresh_token_ciphertext) :
        row.access_token_ciphertext ? await decrypt(env, row.access_token_ciphertext) : "";
      if (token) await fetch("https://oauth2.googleapis.com/revoke?token=" + encodeURIComponent(token), { method: "POST" });
    } catch { /* Local deletion still prevents this account from being used by the agent. */ }
  }
  await env.DB.prepare("DELETE FROM user_platform_connections WHERE user_id=? AND platform=?").bind(user.id, platform).run();
  await env.DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind(user.id, "publishing_account_disconnected", JSON.stringify({ platform }), new Date().toISOString()).run();
  return json({ ok: true, disconnected: true });
}
async function listPublishingHistory(env, user) {
  const rows = await env.DB.prepare(
    "SELECT published.id,published.source_job_id AS sourceJobId,published.platform,published.status,published.error_code AS errorCode," +
    "published.external_item_id AS externalItemId,published.external_url AS externalUrl,published.created_at AS createdAt," +
    "published.updated_at AS updatedAt,published.completed_at AS completedAt,j.title,j.studio " +
    "FROM user_publish_jobs published LEFT JOIN user_jobs j ON j.id=published.source_job_id AND j.user_id=published.user_id " +
    "WHERE published.user_id=? ORDER BY COALESCE(published.completed_at,published.updated_at,published.created_at) DESC LIMIT 100"
  ).bind(user.id).all();
  return json({ history: rows.results || [] });
}
export async function routePublishing(request, env, url, user = null) {
  if (url.pathname === "/v1/publishing/youtube/callback" && request.method === "GET") return callbackYouTube(request, env, url);
  if (url.pathname === "/v1/publishing/gumroad/callback" && request.method === "GET") return callbackGumroad(request, env, url);
  if (!url.pathname.startsWith("/v2/publishing/")) return null;
  if (!user) return json({ error: "UNAUTHORIZED" }, 401);
  if (url.pathname === "/v2/publishing/configuration" && request.method === "GET") {
    const youtubeMissing = ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REDIRECT_URI"].filter(name => !env[name]);
    const gumroadRedirect = env.GUMROAD_OAUTH_REDIRECT_URI || env.GUMROAD_REDIRECT_URI;
    const gumroadMissing = [
      ...["GUMROAD_CLIENT_ID", "GUMROAD_CLIENT_SECRET"].filter(name => !env[name]),
      ...(!gumroadRedirect ? ["GUMROAD_OAUTH_REDIRECT_URI_OR_GUMROAD_REDIRECT_URI"] : [])
    ];
    const encryptionConfigured = Boolean(env.USER_CREDENTIALS_ENCRYPTION_KEY) && (() => {
      try { return unb64(env.USER_CREDENTIALS_ENCRYPTION_KEY).length === 32; } catch { return false; }
    })();
    return json({
      youtubeConfigured: youtubeMissing.length === 0 && encryptionConfigured,
      youtubeMissing, gumroadConfigured: gumroadMissing.length === 0 && encryptionConfigured,
      gumroadMissing, encryptionConfigured
    });
  }
  if (url.pathname === "/v2/publishing/history" && request.method === "GET") return listPublishingHistory(env, user);
  if (url.pathname === "/v2/publishing/analytics" && request.method === "GET") return publishingAnalytics(env, user);
  if (url.pathname === "/v2/publishing/connections" && request.method === "GET") return json({ connections: await listConnections(env, user) });
  if (url.pathname === "/v2/publishing/gumroad/identity" && request.method === "GET") {
    const identity = await loadGumroadIdentity(env, user.id);
    const { accessToken, ...publicIdentity } = identity;
    return json(publicIdentity);
  }
  if (url.pathname === "/v2/publishing/youtube/connect" && request.method === "POST") return startYouTube(request, env, user);
  if (url.pathname === "/v2/publishing/gumroad/connect" && request.method === "POST") return startGumroad(request, env, user);
  if (url.pathname === "/v2/publishing/gumroad/drafts" && request.method === "GET") return listGumroadDrafts(env, user);
  if (url.pathname === "/v2/publishing/gumroad/products" && request.method === "GET") {
    try { return json({ products: await getGumroadProductsForUser(env, user) }); }
    catch (error) { return json({ error: safe(error?.message || "GUMROAD_PRODUCTS_UNAVAILABLE", 120) }, 502); }
  }
  if (url.pathname === "/v2/publishing/gumroad/drafts" && request.method === "POST") return createGumroadDraft(request, env, user);
  const gumroadPublishMatch = url.pathname.match(new RegExp("^/v2/publishing/gumroad/drafts/([A-Za-z0-9-]+)/publish$"));
  if (gumroadPublishMatch && request.method === "POST") return publishGumroadDraft(request, env, user, gumroadPublishMatch[1]);
  if (url.pathname === "/v2/publishing/youtube/upload/start" && request.method === "POST") return startYouTubeResumableUpload(request, env, user);
  if (url.pathname === "/v2/publishing/youtube/upload/recover" && request.method === "POST") return recoverExpiredYouTubeResumableUpload(request, env, user);
  if (url.pathname === "/v2/publishing/youtube/upload/complete" && request.method === "POST") return completeYouTubeResumableUpload(request, env, user);
  if (url.pathname === "/v2/publishing/youtube/publish" && request.method === "POST") return publishYouTubeVideo(request, env, user);
  const match = url.pathname.match(/^\/v2\/publishing\/connections\/(youtube|gumroad|amazon_kdp|google_play_books)$/);
  if (match && request.method === "DELETE") return disconnectPlatform(env, user, match[1]);
  return json({ error: "NOT_FOUND" }, 404);
}
