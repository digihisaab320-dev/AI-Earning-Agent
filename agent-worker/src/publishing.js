const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.upload";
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
  return String(value || "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").trim().slice(0, max);
}
function escapeHtml(value) { return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
function page(title, message, ok = false) {
  title = escapeHtml(title);
  message = escapeHtml(message);
  const color = ok ? "#137333" : "#b3261e";
  const deepLink = ok ? '<p><a href="myearningai://oauth/success?platform=youtube">Return to MyEarning AI</a></p>' : "";
  return new Response(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;color:#172033"><h2 style="color:${color}">${title}</h2><p>${message}</p>${deepLink}</body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }
  });
}
async function startYouTube(request, env, user) {
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_REDIRECT_URI) return json({ error: "YOUTUBE_OAUTH_NOT_CONFIGURED" }, 503);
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
  auth.searchParams.set("scope", YOUTUBE_SCOPE + " https://www.googleapis.com/auth/userinfo.profile");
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
    const channelResponse = await fetch("https://youtube.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { authorization: "Bearer " + token.access_token }
    });
    if (!channelResponse.ok) return page("Channel lookup failed", "Google authorized the account, but YouTube did not return a channel. Check that a channel exists and retry.");
    const grantedScopes = String(token.scope || "").split(" ").filter(Boolean);
    if (!grantedScopes.includes(YOUTUBE_SCOPE)) return page("Permission not granted", "MyEarning AI needs YouTube upload permission. Please reconnect and approve the requested scope.");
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
export async function routePublishing(request, env, url, user = null) {
  if (url.pathname === "/v1/publishing/youtube/callback" && request.method === "GET") return callbackYouTube(request, env, url);
  if (!url.pathname.startsWith("/v2/publishing/")) return null;
  if (!user) return json({ error: "UNAUTHORIZED" }, 401);
  if (url.pathname === "/v2/publishing/connections" && request.method === "GET") return json({ connections: await listConnections(env, user) });
  if (url.pathname === "/v2/publishing/youtube/connect" && request.method === "POST") return startYouTube(request, env, user);
  if (url.pathname === "/v2/publishing/gumroad/connect" && request.method === "POST") {
    return json({ connected: false, mode: "manual", reason: "GUMROAD_PUBLIC_PRODUCT_FILE_UPLOAD_API_NOT_AVAILABLE", message: "Gumroad's documented API currently does not provide a supported product file upload flow for this app. Connect and publish through Gumroad manually; do not share your password or access token." }, 409);
  }
  const match = url.pathname.match(/^\/v2\/publishing\/connections\/(youtube|gumroad|amazon_kdp|google_play_books)$/);
  if (match && request.method === "DELETE") return disconnectPlatform(env, user, match[1]);
  return json({ error: "NOT_FOUND" }, 404);
}
