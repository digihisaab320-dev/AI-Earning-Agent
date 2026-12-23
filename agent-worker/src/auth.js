const encoder = new TextEncoder();
const SESSION_DAYS = 30;
// Cloudflare Workers rejects PBKDF2 iteration counts above 100,000 with NotSupportedError.
// Keep setup, login, and preflight on the same supported workerd limit.
const PBKDF2_ITERATIONS = 100000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}
function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
async function passwordHash(password, salt, onStage) {
  onStage?.("import_key");
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  onStage?.("derive_bits");
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" }, material, 256
  );
  return new Uint8Array(bits);
}

export async function passphraseCryptoSelfTest() {
  const salt = randomBytes(16);
  const result = await passwordHash("MyEarning-AI-PBKDF2-preflight-self-test", salt);
  return result.byteLength === 32;
}
async function credentialsKey(env) {
  if (!env.USER_CREDENTIALS_ENCRYPTION_KEY) throw new Error("CREDENTIAL_ENCRYPTION_NOT_CONFIGURED");
  const raw = fromBase64(env.USER_CREDENTIALS_ENCRYPTION_KEY);
  if (raw.length !== 32) throw new Error("CREDENTIAL_ENCRYPTION_KEY_INVALID");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function encryptSecret(env, plaintext) {
  const key = await credentialsKey(env);
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext));
  return toBase64(iv) + "." + toBase64(new Uint8Array(ciphertext));
}
async function decryptSecret(env, stored) {
  const [ivText, cipherText] = String(stored).split(".");
  if (!ivText || !cipherText) throw new Error("CREDENTIAL_CIPHERTEXT_INVALID");
  const key = await credentialsKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(cipherText));
  return new TextDecoder().decode(plaintext);
}

export async function encryptUserProviderCredential(env, provider, apiKey) {
  if (!["gemini", "openai"].includes(provider)) throw new Error("UNSUPPORTED_PROVIDER");
  if (typeof apiKey !== "string" || apiKey.trim().length < 20 || apiKey.trim().length > 512 || /[\r\n]/.test(apiKey)) {
    throw new Error("INVALID_API_KEY");
  }
  return encryptSecret(env, apiKey.trim());
}

// Load only the authenticated user's provider credential. The plaintext key
// remains server-side and is returned only to the calling Worker function.
export async function loadUserProviderCredential(env, userId) {
  if (!userId) throw new Error("USER_ID_REQUIRED");
  const settings = await env.DB.prepare(
    "SELECT selected_provider,fallback_provider FROM user_agent_settings WHERE user_id=?"
  ).bind(userId).first();
  const primaryProvider = settings?.selected_provider || "gemini";
  const fallbackProvider = settings?.fallback_provider || null;
  const providers = [primaryProvider, fallbackProvider].filter((provider, index, list) => provider && list.indexOf(provider) === index);
  const credentials = [];
  for (const provider of providers) {
    const row = await env.DB.prepare(
      "SELECT provider,encrypted_api_key FROM provider_credentials WHERE user_id=? AND provider=?"
    ).bind(userId, provider).first();
    if (row) credentials.push({ provider: row.provider, apiKey: await decryptSecret(env, row.encrypted_api_key) });
  }
  if (!credentials.length) throw new Error("AI_PROVIDER_NOT_CONFIGURED");
  return { primary: credentials[0], fallback: credentials[1] || null };
}
async function readJson(request) {
  // Content-Length is optional and may be inaccurate; enforce the limit on the
  // actual UTF-8 payload before parsing so oversized bodies cannot bypass it.
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8192) return null;
    const body = JSON.parse(raw);
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch { return null; }
}
function cleanEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 254);
}

async function isRateLimited(env, bucket, limit) {
  const bucketKey = toBase64(await digest(bucket));
  const row = await env.DB.prepare(
    "INSERT INTO auth_rate_limits(bucket_key,window_started_at,attempts) VALUES(?,unixepoch(),1) " +
    "ON CONFLICT(bucket_key) DO UPDATE SET " +
    "attempts=CASE WHEN window_started_at<=unixepoch()-600 THEN 1 ELSE attempts+1 END," +
    "window_started_at=CASE WHEN window_started_at<=unixepoch()-600 THEN unixepoch() ELSE window_started_at END " +
    "RETURNING attempts"
  ).bind(bucketKey).first();
  return Number(row?.attempts || 0) > limit;
}
function requestIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}
async function createSession(env, userId, sessionDays = SESSION_DAYS) {
  const token = toBase64(randomBytes(32)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const tokenHash = toBase64(await digest(token));
  const expiresAt = new Date(Date.now() + sessionDays * 86400000).toISOString();
  await env.DB.prepare("INSERT INTO user_sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)")
    .bind(crypto.randomUUID(), userId, tokenHash, expiresAt, new Date().toISOString()).run();
  return { token, expiresAt };
}
export async function authenticateUser(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_\-]+)$/);
  if (!match) return null;
  const tokenHash = toBase64(await digest(match[1]));
  const row = await env.DB.prepare(
    "SELECT u.id,u.email FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.disabled_at IS NULL"
  ).bind(tokenHash, new Date().toISOString()).first();
  return row || null;
}

// Diagnose a rejected saved session without exposing its token, hash, or account data.
export async function sessionRejectionCode(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]+)$/);
  if (!match) return authorization ? "INVALID_BEARER_FORMAT" : "MISSING_BEARER_TOKEN";
  const tokenHash = toBase64(await digest(match[1]));
  const row = await env.DB.prepare(
    "SELECT s.revoked_at,s.expires_at,u.id AS user_id,u.disabled_at FROM user_sessions s LEFT JOIN users u ON u.id=s.user_id WHERE s.token_hash=? LIMIT 1"
  ).bind(tokenHash).first();
  if (!row) return "SESSION_RECORD_NOT_FOUND";
  if (row.revoked_at) return "SESSION_REVOKED";
  if (!row.user_id || row.disabled_at) return "ACCOUNT_DISABLED_OR_MISSING";
  if (!row.expires_at || row.expires_at <= new Date().toISOString()) return "SESSION_EXPIRED";
  return "SESSION_LOOKUP_INCONSISTENT";
}

function authEmailConfigured(env) {
  return Boolean(env.BREVO_API_KEY && env.AUTH_EMAIL_FROM);
}
function htmlPage(title, message) {
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;max-width:560px;margin:12vh auto;padding:24px;color:#172033"><h1>${title}</h1><p>${message}</p></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
  });
}
async function sendAuthEmail(env, to, subject, html) {
  if (!authEmailConfigured(env)) throw new Error("EMAIL_DELIVERY_NOT_CONFIGURED");
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      sender: { name: env.AUTH_EMAIL_NAME || "MyEarning AI", email: env.AUTH_EMAIL_FROM },
      to: [{ email: to }],
      subject,
      htmlContent: html
    })
  });
  if (!response.ok) throw new Error("EMAIL_DELIVERY_FAILED");
}
async function createEmailAction(env, userId, purpose, email, requestUrl) {
  const token = toBase64(randomBytes(32)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const tokenHash = toBase64(await digest(token));
  const expiresAt = new Date(Date.now() + (purpose === "verify" ? 24 : 1) * 3600000).toISOString();
  await env.DB.prepare("UPDATE email_action_tokens SET used_at=? WHERE user_id=? AND purpose=? AND used_at IS NULL")
    .bind(new Date().toISOString(), userId, purpose).run();
  await env.DB.prepare("INSERT INTO email_action_tokens(id,user_id,purpose,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), userId, purpose, tokenHash, expiresAt, new Date().toISOString()).run();
  const base = (env.AUTH_PUBLIC_URL || new URL(requestUrl).origin).replace(/\/$/, "");
  if (purpose === "verify") {
    const link = base + "/v1/auth/verify?token=" + encodeURIComponent(token);
    await sendAuthEmail(env, email, "Verify your MyEarning AI email", `<p>Verify your email address to activate your MyEarning AI account.</p><p><a href="${link}">Verify email address</a></p><p>This link expires in 24 hours and can be used once.</p>`);
  } else {
    const link = base + "/v1/auth/reset?token=" + encodeURIComponent(token);
    await sendAuthEmail(env, email, "Reset your MyEarning AI password", `<p>A password reset was requested for your MyEarning AI account.</p><p><a href="${link}">Reset password</a></p><p>This link expires in 1 hour and can be used once. If you did not request this, ignore this email.</p>`);
  }
}
async function consumeEmailAction(env, token, purpose) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const tokenHash = toBase64(await digest(token));
  const row = await env.DB.prepare(
    "UPDATE email_action_tokens SET used_at=? WHERE token_hash=? AND purpose=? AND used_at IS NULL AND expires_at>? RETURNING user_id"
  ).bind(new Date().toISOString(), tokenHash, purpose, new Date().toISOString()).first();
  return row?.user_id || null;
}
function trustedAccountEmails(env) {
  const configured = String(env.TRUSTED_ACCOUNT_EMAILS || "").split(/[,;\s]+/)
    .map(value => value.trim().toLowerCase()).filter(Boolean);
  const unique = [...new Set(configured)];
  if (unique.length < 1 || unique.length > 3 || unique.some(email => !EMAIL_RE.test(email))) return null;
  return unique;
}
function passwordIsValid(password) {
  return typeof password === "string" && password.length >= 12 && password.length <= 128;
}

// Log only the route, processing stage, and bounded database/runtime error text.
// Never log request bodies, email addresses, passwords, session tokens, or verification tokens.
function logAuthFailure(route, stage, error) {
  const rawMessage = String(error?.message || "Unknown error");
  // If an exception includes an address, omit its message to avoid logging PII.
  const message = rawMessage.includes("@")
    ? "[redacted]"
    : rawMessage.split("\n").join(" ").split("\r").join(" ").split("\t").join(" ").slice(0, 160);
  console.error("AUTH_ROUTE_FAILURE", JSON.stringify({
    route,
    stage,
    errorName: String(error?.name || "Error").slice(0, 40),
    error: message
  }));
}

async function authRoute(request, env, url) {
  // Email/password authentication is retired; interactive access is passphrase-only.
  const retiredEmailRoutes = new Set([
    "/v1/auth/register", "/v1/auth/login", "/v1/auth/resend-verification",
    "/v1/auth/forgot-password", "/v1/auth/verify", "/v1/auth/reset",
    "/v1/auth/reset-password"
  ]);
  if (retiredEmailRoutes.has(url.pathname)) return reply({ error: "EMAIL_PASSWORD_LOGIN_DISABLED_USE_PASSPHRASE" }, 404);
  // One-time bootstrap: register the user's three already-issued passphrases.
  // The bootstrap token is a Worker Secret, is never embedded in HTML, and is
  // compared in constant time. The endpoint permanently closes after setup.
  if (url.pathname === "/v1/auth/passphrase/preflight" && request.method === "GET") {
    const checks = {
      databaseBound: Boolean(env.DB),
      bootstrapSecretConfigured: String(env.PASSPHRASE_BOOTSTRAP_TOKEN || "").length >= 32,
      d1BatchAvailable: Boolean(env.DB && typeof env.DB.batch === "function"),
      pbkdf2SelfTest: false,
      requiredTablesPresent: false,
      setupNotCompleted: false,
      accountStateSafe: false
    };
    try {
      checks.pbkdf2SelfTest = await passphraseCryptoSelfTest();
    } catch (error) {
      logAuthFailure("passphrase_preflight", "pbkdf2_self_test", error);
    }
    if (!env.DB) return reply({ ready: false, checks, error: "DATABASE_NOT_BOUND" }, 503);
    try {
      const required = ["auth_rate_limits", "user_passphrases", "users", "user_agent_settings"];
      const found = await env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?,?,?)"
      ).bind(...required).all();
      const names = new Set((found.results || []).map(row => row.name));
      checks.requiredTablesPresent = required.every(name => names.has(name));
      if (!checks.requiredTablesPresent) {
        return reply({ ready: false, checks, error: "REQUIRED_DATABASE_TABLE_MISSING" }, 503);
      }
      const setup = await env.DB.prepare("SELECT COUNT(*) AS total FROM user_passphrases").first();
      const users = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();
      const setupCount = Number(setup?.total || 0);
      const userCount = Number(users?.total || 0);
      const activeOwner = userCount === 1
        ? await env.DB.prepare("SELECT id FROM users WHERE disabled_at IS NULL LIMIT 1").first()
        : null;
      checks.setupNotCompleted = setupCount === 0;
      checks.accountStateSafe = userCount === 0 || (userCount === 1 && Boolean(activeOwner?.id));
      const ready = checks.databaseBound && checks.bootstrapSecretConfigured &&
        checks.d1BatchAvailable && checks.pbkdf2SelfTest && checks.requiredTablesPresent &&
        checks.setupNotCompleted && checks.accountStateSafe;
      const error = !checks.pbkdf2SelfTest ? "PBKDF2_RUNTIME_SELF_TEST_FAILED" :
        !checks.bootstrapSecretConfigured ? "BOOTSTRAP_SECRET_NOT_CONFIGURED" :
        !checks.d1BatchAvailable ? "D1_BATCH_UNAVAILABLE" :
        !checks.setupNotCompleted ? "SETUP_ALREADY_COMPLETED" :
        !checks.accountStateSafe ? "ACCOUNT_STATE_REQUIRES_MANUAL_REVIEW" : null;
      return reply({ ready, checks, error });
    } catch (error) {
      logAuthFailure("passphrase_preflight", "inspect_database", error);
      return reply({ ready: false, checks, error: "PREFLIGHT_DATABASE_CHECK_FAILED", stage: "inspect_database" }, 503);
    }
  }
  if (url.pathname === "/v1/auth/passphrase/setup" && request.method === "POST") {
    let stage = "check_bootstrap_secret";
    try {
      const expected = String(env.PASSPHRASE_BOOTSTRAP_TOKEN || "");
      if (expected.length < 32) return reply({ error: "PASSPHRASE_BOOTSTRAP_NOT_CONFIGURED" }, 503);
      stage = "rate_limit";
      if (await isRateLimited(env, "passphrase-setup:" + requestIp(request), 3)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
      stage = "parse_request";
      const body = await readJson(request);
      const supplied = typeof body?.bootstrapToken === "string" ? body.bootstrapToken : "";
      const phrases = body?.passphrases;
      stage = "validate_bootstrap_token";
      if (!constantTimeEqual(encoder.encode(supplied), encoder.encode(expected))) {
        return reply({ error: "INVALID_BOOTSTRAP_TOKEN" }, 401);
      }
      stage = "validate_passphrases";
      if (!Array.isArray(phrases) || phrases.length !== 3 ||
          phrases.some(value => typeof value !== "string" || value.length < 24 || value.length > 128 || /[\r\n]/.test(value))) {
        return reply({ error: "THREE_VALID_PASSPHRASES_REQUIRED" }, 400);
      }
      if (new Set(phrases).size !== 3) return reply({ error: "PASSPHRASES_MUST_BE_UNIQUE" }, 400);
      stage = "check_existing_setup";
      const existingSetup = await env.DB.prepare("SELECT COUNT(*) AS total FROM user_passphrases").first();
      if (Number(existingSetup?.total || 0) > 0) return reply({ error: "PASSPHRASE_SETUP_ALREADY_COMPLETED" }, 409);
      stage = "check_existing_accounts";
      const accountCount = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();
      const totalUsers = Number(accountCount?.total || 0);
      if (totalUsers > 1) return reply({ error: "ACCOUNT_STATE_REQUIRES_MANUAL_REVIEW" }, 409);
      const existingOwner = totalUsers === 1
        ? await env.DB.prepare("SELECT id FROM users WHERE disabled_at IS NULL LIMIT 1").first()
        : null;
      if (totalUsers === 1 && !existingOwner?.id) return reply({ error: "ACCOUNT_STATE_REQUIRES_MANUAL_REVIEW" }, 409);
      const createdAt = new Date().toISOString();
      const statements = [];
      for (let index = 0; index < 3; index++) {
        const userNumber = index + 1;
        stage = "hash_passphrase_" + userNumber + "_prepare";
        const userId = index === 0 && existingOwner?.id ? existingOwner.id : crypto.randomUUID();
        const salt = randomBytes(16);
        const hash = await passwordHash(phrases[index], salt, step => {
          stage = "hash_passphrase_" + userNumber + "_" + step;
        });
        const syntheticEmail = "private-" + userId + "@accounts.myearning.invalid";
        const placeholderSalt = randomBytes(16);
        const placeholderHash = randomBytes(32);
        if (index === 0 && existingOwner?.id) {
          statements.push(env.DB.prepare("UPDATE users SET email=?,password_hash=?,password_salt=? WHERE id=?")
            .bind(syntheticEmail, toBase64(placeholderHash), toBase64(placeholderSalt), userId));
        } else {
          statements.push(env.DB.prepare(
            "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)"
          ).bind(userId, syntheticEmail, toBase64(placeholderHash), toBase64(placeholderSalt), createdAt));
        }
        statements.push(env.DB.prepare(
          "INSERT OR IGNORE INTO user_agent_settings(user_id,automation_paused,emergency_stop,updated_at) VALUES(?,1,0,?)"
        ).bind(userId, createdAt));
        statements.push(env.DB.prepare(
          "INSERT INTO user_passphrases(user_id,passphrase_hash,passphrase_salt,created_at) VALUES(?,?,?,?)"
        ).bind(userId, toBase64(hash), toBase64(salt), createdAt));
      }
      stage = "commit_accounts";
      await env.DB.batch(statements);
      return reply({ ok: true, accountsProvisioned: 3 });
    } catch (error) {
      logAuthFailure("passphrase_setup", stage, error);
      return reply({ error: "PASSPHRASE_SETUP_FAILED", stage, diagnosticCode: String(error?.name || "Error").slice(0, 40) }, 500);
    }
  }
  // Temporary, single-use recovery for the pre-provisioned third private account.
  // Requires a Worker Secret; target is deliberately fixed and cannot be supplied by callers.
  if (url.pathname === "/v1/auth/passphrase/account3-recovery" && request.method === "GET") {
    const page = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<meta name=\"referrer\" content=\"no-referrer\">\n<title>Account 3 passphrase recovery</title>\n<style>\nbody{font:16px system-ui,sans-serif;max-width:520px;margin:7vh auto;padding:22px;color:#172033;background:#f6f7fb}\nmain{background:white;border:1px solid #dce1ea;border-radius:16px;padding:22px}\nh1{font-size:23px}p{line-height:1.5;color:#465166}\nlabel{display:block;font-weight:600;margin:18px 0 7px}\ninput{box-sizing:border-box;width:100%;padding:13px;border:1px solid #aab4c4;border-radius:9px;font:inherit}\nbutton{width:100%;padding:14px;margin-top:20px;border:0;border-radius:9px;background:#1d4ed8;color:white;font:600 16px system-ui}\nbutton:disabled{opacity:.6}\n#status{white-space:pre-wrap;margin-top:16px}\nsmall{color:#596579}\n</style>\n</head>\n<body><main>\n<h1>Account 3 passphrase recovery</h1>\n<p>Use this one-time page only for the third private account. The recovery secret and new passphrase are sent directly to this MyEarning AI Worker.</p>\n<form id=\"recovery\">\n<label for=\"secret\">Temporary recovery secret</label>\n<input id=\"secret\" type=\"password\" autocomplete=\"off\" required>\n<label for=\"phrase\">New passphrase (24–128 characters)</label>\n<input id=\"phrase\" type=\"password\" minlength=\"24\" maxlength=\"128\" autocomplete=\"new-password\" required>\n<label for=\"confirm\">Confirm new passphrase</label>\n<input id=\"confirm\" type=\"password\" minlength=\"24\" maxlength=\"128\" autocomplete=\"new-password\" required>\n<button id=\"submit\" type=\"submit\">Reset Account 3 passphrase once</button>\n</form>\n<p id=\"status\" role=\"status\" aria-live=\"polite\"></p>\n<small>Do not share the recovery secret or passphrase. After a successful reset, remove the temporary Worker Secret in Cloudflare.</small>\n</main>\n<script>\n(function(){\n const form=document.getElementById(\"recovery\");\n const secret=document.getElementById(\"secret\");\n const phrase=document.getElementById(\"phrase\");\n const confirm=document.getElementById(\"confirm\");\n const button=document.getElementById(\"submit\");\n const status=document.getElementById(\"status\");\n form.addEventListener(\"submit\",async function(event){\n  event.preventDefault();\n  if(phrase.value.length<24||phrase.value.length>128||phrase.value.trim()!==phrase.value){\n   status.textContent=\"Passphrase must be 24–128 characters with no line breaks or outer spaces.\";return;\n  }\n  if(phrase.value!==confirm.value){status.textContent=\"Passphrases do not match.\";return;}\n  button.disabled=true;status.textContent=\"Sending secure recovery request…\";\n  try{\n   const response=await fetch(\"/v1/auth/passphrase/account3-recovery\",{\n    method:\"POST\",credentials:\"same-origin\",cache:\"no-store\",\n    headers:{\"content-type\":\"application/json\",\"x-account3-recovery-token\":secret.value},\n    body:JSON.stringify({passphrase:phrase.value})\n   });\n   const result=await response.json().catch(()=>({}));\n   if(response.ok&&result.ok===true){\n    form.reset();\n    status.textContent=\"Account 3 passphrase reset completed. Now remove ACCOUNT3_PASSPHRASE_RECOVERY_TOKEN from Worker Secrets in Cloudflare. Then sign in to the app using the new passphrase.\";\n   }else if(result.error===\"RECOVERY_ALREADY_USED\"){\n    status.textContent=\"This one-time recovery has already been used. No further reset is possible through this page.\";\n   }else{\n    status.textContent=\"Recovery was not completed (\"+(result.error||\"REQUEST_FAILED\")+\"). Check the secret and try only if this was not a successful reset.\";\n   }\n  }catch(e){status.textContent=\"Network error. Do not assume the reset completed; check status before retrying.\";}\n  finally{button.disabled=false;}\n });\n})();\n</script>\n</body></html>";
    return new Response(page, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store, max-age=0",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
      }
    });
  }
  if (url.pathname === "/v1/auth/passphrase/account3-recovery" && request.method === "POST") {
    const targetUserId = "2f61cd05-83d2-49a2-9657-d7ef1909e400";
    const recoveryKey = "account3_passphrase_recovery_20261221";
    const expected = String(env.ACCOUNT3_PASSPHRASE_RECOVERY_TOKEN || "");
    const supplied = request.headers.get("x-account3-recovery-token") || "";
    if (expected.length < 32 || !constantTimeEqual(encoder.encode(supplied), encoder.encode(expected))) {
      return reply({ error: "UNAUTHORIZED" }, 401);
    }
    if (!env.DB || typeof env.DB.batch !== "function") {
      return reply({ error: "RECOVERY_DATABASE_UNAVAILABLE" }, 503);
    }
    if (await isRateLimited(env, "account3-passphrase-recovery:" + requestIp(request), 3)) {
      return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    }
    const body = await readJson(request);
    const phrase = typeof body?.passphrase === "string" ? body.passphrase : "";
    if (phrase.length < 24 || phrase.length > 128 || /[\r\n]/.test(phrase) || phrase.trim() !== phrase) {
      return reply({ error: "INVALID_PASSPHRASE_FORMAT" }, 400);
    }
    const existing = await env.DB.prepare(
      "SELECT u.id FROM users u JOIN user_passphrases p ON p.user_id=u.id WHERE u.id=? AND u.disabled_at IS NULL"
    ).bind(targetUserId).first();
    if (!existing) return reply({ error: "ACCOUNT3_NOT_FOUND_OR_DISABLED" }, 404);
    const consumed = await env.DB.prepare(
      "SELECT 1 AS used FROM user_migration_state WHERE user_id=? AND migration_key=?"
    ).bind(targetUserId, recoveryKey).first();
    if (consumed) return reply({ error: "RECOVERY_ALREADY_USED" }, 409);
    const salt = randomBytes(16);
    const hash = await passwordHash(phrase, salt);
    const timestamp = new Date().toISOString();
    try {
      // D1 batch is transactional. The unique marker makes concurrent/replayed
      // requests fail closed; the passphrase update is committed only with it.
      await env.DB.batch([
        env.DB.prepare("INSERT INTO user_migration_state(user_id,migration_key,migrated_at) VALUES(?,?,?)")
          .bind(targetUserId, recoveryKey, timestamp),
        env.DB.prepare("UPDATE user_passphrases SET passphrase_hash=?,passphrase_salt=? WHERE user_id=?")
          .bind(toBase64(hash), toBase64(salt), targetUserId)
      ]);
    } catch (error) {
      logAuthFailure("account3_passphrase_recovery", "commit_single_use_reset", error);
      return reply({ error: "RECOVERY_NOT_COMPLETED" }, 409);
    }
    return reply({ ok: true, account: 3, message: "Passphrase reset completed. Remove the recovery Worker Secret now." });
  }
  if (url.pathname === "/v1/auth/passphrase/login" && request.method === "POST") {
    const body = await readJson(request);
    const phrase = typeof body?.passphrase === "string" ? body.passphrase : "";
    // Preserve exact matching first, then allow harmless leading/trailing clipboard whitespace.
    // Never lowercase or otherwise alter the passphrase; existing stored hashes remain valid.
    const trimmedPhrase = phrase.trim();
    if (phrase.length < 24 || phrase.length > 128 || trimmedPhrase.length < 24) return reply({ error: "INVALID_PASSPHRASE" }, 401);
    if (await isRateLimited(env, "passphrase-login:" + requestIp(request), 8)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const accounts = await env.DB.prepare(
      "SELECT u.id,u.email,u.disabled_at,p.passphrase_hash,p.passphrase_salt FROM user_passphrases p JOIN users u ON u.id=p.user_id ORDER BY p.created_at LIMIT 3"
    ).all();
    if (!(accounts.results || []).length) return reply({ error: "PASSPHRASE_SETUP_NOT_COMPLETED" }, 409);
    let matched = null;
    for (const account of accounts.results || []) {
      const salt = fromBase64(account.passphrase_salt);
      const expectedHash = fromBase64(account.passphrase_hash);
      const exactCandidate = await passwordHash(phrase, salt);
      const exactMatch = constantTimeEqual(exactCandidate, expectedHash);
      const trimmedCandidate = exactMatch || trimmedPhrase === phrase
        ? null
        : await passwordHash(trimmedPhrase, salt);
      if (!account.disabled_at && (exactMatch || (trimmedCandidate && constantTimeEqual(trimmedCandidate, expectedHash)))) {
        matched = account;
      }
    }
    if (!matched) return reply({ error: "INVALID_PASSPHRASE" }, 401);
    // Long-lived, revocable device session: the Android app keeps it encrypted in Android Keystore.
    const session = await createSession(env, matched.id, 3650);
    const provider = await env.DB.prepare(
      "SELECT 1 AS configured FROM provider_credentials WHERE user_id=? AND provider='gemini'"
    ).bind(matched.id).first();
    return reply({ user: { id: matched.id }, session, providerConfigured: Boolean(provider) });
  }
  if (url.pathname === "/v1/auth/register" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    if (await isRateLimited(env, "register:" + requestIp(request), 5)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const email = cleanEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (!EMAIL_RE.test(email)) return reply({ error: "INVALID_EMAIL" }, 400);
    if (!passwordIsValid(password)) return reply({ error: "PASSWORD_MUST_BE_12_TO_128_CHARACTERS" }, 400);
    if (!authEmailConfigured(env)) return reply({ error: "EMAIL_DELIVERY_NOT_CONFIGURED" }, 503);
    const trustedEmails = trustedAccountEmails(env);
    if (!trustedEmails) return reply({ error: "PRIVATE_ACCOUNT_ALLOWLIST_NOT_CONFIGURED" }, 503);
    if (!trustedEmails.includes(email)) return reply({ error: "INVITE_ONLY_ACCOUNT" }, 403);
    const accountCount = await env.DB.prepare("SELECT COUNT(*) AS total FROM users").first();
    if (Number(accountCount?.total || 0) >= 3) return reply({ error: "TRUSTED_ACCOUNT_LIMIT_REACHED" }, 403);
    const exists = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
    if (exists) return reply({ error: "ACCOUNT_UNAVAILABLE" }, 409);
    const userId = crypto.randomUUID();
    const salt = randomBytes(16);
    const hash = await passwordHash(password, salt);
    // D1 batch is transactional: the user and their default settings are
    // committed together, so a settings insert failure cannot leave a partial account.
    try {
      const createdAt = new Date().toISOString();
      const userInsert = env.DB.prepare(
        "INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)"
      ).bind(userId, email, toBase64(hash), toBase64(salt), createdAt);
      const settingsInsert = env.DB.prepare(
        "INSERT INTO user_agent_settings(user_id,automation_paused,emergency_stop,updated_at) VALUES(?,1,0,?)"
      ).bind(userId, createdAt);
      if (typeof env.DB.batch === "function") {
        await env.DB.batch([userInsert, settingsInsert]);
      } else {
        // Compatibility for lightweight unit-test adapters; production D1 supports batch().
        await userInsert.run();
        await settingsInsert.run();
      }
    } catch (error) {
      logAuthFailure("register", "create_account_transaction", error);
      const message = String(error?.message || "");
      if (/UNIQUE constraint failed: users\\.email/i.test(message)) {
        return reply({ error: "ACCOUNT_UNAVAILABLE" }, 409);
      }
      return reply({ error: "ACCOUNT_CREATE_FAILED" }, 500);
    }
    try {
      await createEmailAction(env, userId, "verify", email, request.url);
    } catch (error) {
      logAuthFailure("register", "send_verification_email", error);
      try {
        await env.DB.prepare("DELETE FROM users WHERE id=?").bind(userId).run();
      } catch (cleanupError) {
        logAuthFailure("register", "rollback_unverified_account", cleanupError);
      }
      return reply({ error: "EMAIL_DELIVERY_FAILED" }, 503);
    }
    return reply({ user: { id: userId, email }, verificationRequired: true });
  }
  if (url.pathname === "/v1/auth/login" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const email = cleanEmail(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    if (await isRateLimited(env, "login:" + requestIp(request) + ":" + email, 10)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const trustedEmails = trustedAccountEmails(env);
    if (!trustedEmails) return reply({ error: "PRIVATE_ACCOUNT_ALLOWLIST_NOT_CONFIGURED" }, 503);
    if (!trustedEmails.includes(email)) return reply({ error: "INVITE_ONLY_ACCOUNT" }, 403);
    const user = await env.DB.prepare("SELECT id,email,password_hash,password_salt,EXISTS(SELECT 1 FROM verified_emails v WHERE v.user_id=users.id) AS email_verified FROM users WHERE email=?")
      .bind(email).first();
    if (password.length > 128) return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401);
    let candidate, expectedHash;
    try {
      const salt = user ? fromBase64(user.password_salt) : new Uint8Array(16);
      expectedHash = user ? fromBase64(user.password_hash) : new Uint8Array(32);
      candidate = await passwordHash(password, salt);
    } catch { return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401); }
    if (!user || !constantTimeEqual(candidate, expectedHash)) return reply({ error: "INVALID_EMAIL_OR_PASSWORD" }, 401);
    if (!user.email_verified) return reply({ error: "EMAIL_NOT_VERIFIED" }, 403);
    const session = await createSession(env, user.id);
    return reply({ user: { id: user.id, email: user.email }, session });
  }
  if (url.pathname === "/v1/auth/resend-verification" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    if (await isRateLimited(env, "resend-verification:" + requestIp(request), 5)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    if (!authEmailConfigured(env)) return reply({ error: "EMAIL_DELIVERY_NOT_CONFIGURED" }, 503);
    const email = cleanEmail(body.email);
    const user = await env.DB.prepare("SELECT id,email,EXISTS(SELECT 1 FROM verified_emails v WHERE v.user_id=users.id) AS email_verified FROM users WHERE email=?").bind(email).first();
    if (user && !user.email_verified) {
      try { await createEmailAction(env, user.id, "verify", user.email, request.url); }
      catch { /* Keep responses indistinguishable for known and unknown addresses. */ }
    }
    return reply({ ok: true, message: "If the account needs verification, an email has been sent." });
  }
  if (url.pathname === "/v1/auth/forgot-password" && request.method === "POST") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    if (await isRateLimited(env, "forgot-password:" + requestIp(request), 5)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    if (!authEmailConfigured(env)) return reply({ error: "EMAIL_DELIVERY_NOT_CONFIGURED" }, 503);
    const email = cleanEmail(body.email);
    const user = await env.DB.prepare("SELECT id,email,EXISTS(SELECT 1 FROM verified_emails v WHERE v.user_id=users.id) AS email_verified FROM users WHERE email=?").bind(email).first();
    if (user && user.email_verified) {
      try { await createEmailAction(env, user.id, "reset", user.email, request.url); }
      catch { /* Keep responses indistinguishable for known and unknown addresses. */ }
    }
    return reply({ ok: true, message: "If a verified account exists, a password reset email has been sent." });
  }
  if (url.pathname === "/v1/auth/verify" && request.method === "GET") {
    const token = url.searchParams.get("token") || "";
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return htmlPage("Invalid verification link", "Request a new verification email in the app.");
    const safeToken = token.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verify email</title><body style="font:16px system-ui;max-width:560px;margin:8vh auto;padding:24px;color:#172033"><h1>Verify MyEarning AI email</h1><p>Confirm that you own this email address.</p><form method="post" action="/v1/auth/verify"><input type="hidden" name="token" value="${safeToken}"><button style="padding:12px 20px">Verify email address</button></form></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/v1/auth/verify" && request.method === "POST") {
    let form;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 4096) return htmlPage("Invalid request", "Request a new verification email.");
      form = new URLSearchParams(raw);
    } catch { return htmlPage("Invalid request", "Request a new verification email."); }
    const userId = await consumeEmailAction(env, String(form.get("token") || ""), "verify");
    if (!userId) return htmlPage("Verification link expired", "This link is invalid, expired or already used. Request a new verification email in the app.");
    await env.DB.prepare("INSERT OR IGNORE INTO verified_emails(user_id,verified_at) VALUES(?,?)").bind(userId, new Date().toISOString()).run();
    return htmlPage("Email verified", "Your MyEarning AI email is verified. Return to the app and sign in.");
  }
  if (url.pathname === "/v1/auth/reset" && request.method === "GET") {
    const token = url.searchParams.get("token") || "";
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return htmlPage("Invalid reset link", "Request a new password reset email in the app.");
    const safeToken = token.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reset password</title><body style="font:16px system-ui;max-width:560px;margin:8vh auto;padding:24px;color:#172033"><h1>Reset MyEarning AI password</h1><form method="post" action="/v1/auth/reset-password"><input type="hidden" name="token" value="${safeToken}"><label>New password (12–128 characters)<br><input name="password" type="password" minlength="12" maxlength="128" required autocomplete="new-password" style="padding:12px;width:100%;margin:12px 0"></label><button style="padding:12px 20px">Save new password</button></form></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
  if (url.pathname === "/v1/auth/reset-password" && request.method === "POST") {
    let form;
    try {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > 4096) return htmlPage("Invalid request", "Please request a new password reset email.");
      form = new URLSearchParams(raw);
    } catch { return htmlPage("Invalid request", "Please request a new password reset email."); }
    const token = String(form.get("token") || "");
    const password = String(form.get("password") || "");
    if (!passwordIsValid(password)) return htmlPage("Password not accepted", "Use a password between 12 and 128 characters, then request a new reset link if needed.");
    const tokenHash = toBase64(await digest(token));
    const candidate = await env.DB.prepare("SELECT user_id FROM email_action_tokens WHERE token_hash=? AND purpose='reset' AND used_at IS NULL AND expires_at>?")
      .bind(tokenHash, new Date().toISOString()).first();
    if (!candidate) return htmlPage("Reset link expired", "This link is invalid, expired or already used. Request a new password reset email in the app.");
    const salt = randomBytes(16);
    const hash = await passwordHash(password, salt);
    const consumed = await consumeEmailAction(env, token, "reset");
    if (!consumed || consumed !== candidate.user_id) return htmlPage("Reset link expired", "This link is invalid, expired or already used. Request a new password reset email in the app.");
    const timestamp = new Date().toISOString();
    await env.DB.prepare("UPDATE users SET password_hash=?,password_salt=? WHERE id=?")
      .bind(toBase64(hash), toBase64(salt), consumed).run();
    await env.DB.prepare("UPDATE user_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL")
      .bind(timestamp, consumed).run();
    return htmlPage("Password updated", "Your password has been changed. All existing sessions have been signed out. Return to the app and sign in with your new password.");
  }
  if (url.pathname === "/v1/auth/logout" && request.method === "POST") {
    const user = await authenticateUser(request, env);
    if (!user) return reply({ error: "UNAUTHORIZED" }, 401);
    const token = (request.headers.get("authorization") || "").slice(7);
    await env.DB.prepare("UPDATE user_sessions SET revoked_at=? WHERE token_hash=? AND user_id=?")
      .bind(new Date().toISOString(), toBase64(await digest(token)), user.id).run();
    return reply({ ok: true });
  }
  if (url.pathname === "/v1/auth/me" && request.method === "GET") {
    const user = await authenticateUser(request, env);
    return user ? reply({ user }) : reply({ error: "UNAUTHORIZED" }, 401);
  }
  return null;
}
async function providerRoute(request, env, url, user) {
  if (url.pathname === "/v1/providers" && request.method === "GET") {
    const settings = await env.DB.prepare("SELECT selected_provider,fallback_provider,updated_at FROM user_agent_settings WHERE user_id=?")
      .bind(user.id).first();
    const rows = await env.DB.prepare("SELECT provider,updated_at FROM provider_credentials WHERE user_id=?")
      .bind(user.id).all();
    const availableProviders = (rows.results || []).map(row => row.provider).filter(provider => provider === "gemini");
    const selected = settings?.selected_provider || "gemini";
    return reply({
      provider: selected,
      fallbackProvider: settings?.fallback_provider === "gemini" ? "gemini" : null,
      configured: selected === "gemini" && availableProviders.includes("gemini"),
      availableProviders,
      updatedAt: settings?.updated_at || null
    });
  }
  if (url.pathname === "/v1/providers" && request.method === "PUT") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const provider = String(body.provider || "").toLowerCase();
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (provider === "openai") return reply({ error: "PAID_PROVIDER_DISABLED_ZERO_COST" }, 403);
    if (provider !== "gemini") return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (apiKey.length < 20 || apiKey.length > 512 || /[\r\n]/.test(apiKey)) return reply({ error: "INVALID_API_KEY" }, 400);
    let encrypted;
    try { encrypted = await encryptSecret(env, apiKey); }
    catch (error) { return reply({ error: error.message || "CREDENTIAL_ENCRYPTION_FAILED" }, 503); }
    const updatedAt = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES(?,?,?,?) " +
      "ON CONFLICT(user_id,provider) DO UPDATE SET encrypted_api_key=excluded.encrypted_api_key,updated_at=excluded.updated_at"
    ).bind(user.id, provider, encrypted, updatedAt).run();
    await env.DB.prepare("UPDATE user_agent_settings SET selected_provider=?,fallback_provider=CASE WHEN fallback_provider=? THEN NULL ELSE fallback_provider END,updated_at=? WHERE user_id=?")
      .bind(provider, provider, updatedAt, user.id).run();
    return reply({ ok: true, provider, configured: true });
  }
  if (url.pathname === "/v1/providers/selection" && request.method === "PUT") {
    const body = await readJson(request);
    if (!body) return reply({ error: "INVALID_JSON" }, 400);
    const provider = String(body.provider || "").toLowerCase();
    const fallbackProvider = body.fallbackProvider == null || body.fallbackProvider === ""
      ? null : String(body.fallbackProvider).toLowerCase();
    if (provider === "openai" || fallbackProvider === "openai") return reply({ error: "PAID_PROVIDER_DISABLED_ZERO_COST" }, 403);
    if (provider !== "gemini") return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (fallbackProvider && (fallbackProvider !== "gemini" || fallbackProvider === provider)) {
      return reply({ error: "INVALID_FALLBACK_PROVIDER" }, 400);
    }
    const primaryKey = await env.DB.prepare("SELECT 1 AS configured FROM provider_credentials WHERE user_id=? AND provider=?")
      .bind(user.id, provider).first();
    if (!primaryKey) return reply({ error: "SELECTED_PROVIDER_KEY_NOT_CONFIGURED" }, 409);
    if (fallbackProvider) {
      const fallbackKey = await env.DB.prepare("SELECT 1 AS configured FROM provider_credentials WHERE user_id=? AND provider=?")
        .bind(user.id, fallbackProvider).first();
      if (!fallbackKey) return reply({ error: "FALLBACK_PROVIDER_KEY_NOT_CONFIGURED" }, 409);
    }
    await env.DB.prepare("UPDATE user_agent_settings SET selected_provider=?,fallback_provider=?,updated_at=? WHERE user_id=?")
      .bind(provider, fallbackProvider, new Date().toISOString(), user.id).run();
    return reply({ ok: true, provider, fallbackProvider });
  }
  if (url.pathname === "/v1/providers" && request.method === "DELETE") {
    const provider = url.searchParams.get("provider");
    if (provider && !["gemini", "openai"].includes(provider)) return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (provider) {
      await env.DB.prepare("DELETE FROM provider_credentials WHERE user_id=? AND provider=?").bind(user.id, provider).run();
      const other = provider === "gemini" ? "openai" : "gemini";
      await env.DB.prepare("UPDATE user_agent_settings SET " +
        "selected_provider=CASE WHEN selected_provider=? AND EXISTS(SELECT 1 FROM provider_credentials WHERE user_id=? AND provider=?) THEN ? ELSE selected_provider END," +
        "fallback_provider=CASE WHEN fallback_provider=? THEN NULL ELSE fallback_provider END,updated_at=? WHERE user_id=?")
        .bind(provider, user.id, other, other, provider, new Date().toISOString(), user.id).run();
    } else {
      await env.DB.prepare("DELETE FROM provider_credentials WHERE user_id=?").bind(user.id).run();
      await env.DB.prepare("UPDATE user_agent_settings SET fallback_provider=NULL,updated_at=? WHERE user_id=?")
        .bind(new Date().toISOString(), user.id).run();
    }
    return reply({ ok: true, configured: false });
  }
  if (url.pathname === "/v1/providers/test" && request.method === "POST") {
    if (await isRateLimited(env, "provider-test:" + user.id, 8)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
    const body = await readJson(request);
    if (request.headers.get("content-length") && Number(request.headers.get("content-length")) > 8192) return reply({ error: "INVALID_JSON" }, 400);
    const settings = await env.DB.prepare("SELECT selected_provider FROM user_agent_settings WHERE user_id=?").bind(user.id).first();
    const provider = String(body?.provider || settings?.selected_provider || "gemini").toLowerCase();
    if (provider === "openai") return reply({ error: "PAID_PROVIDER_DISABLED_ZERO_COST" }, 403);
    if (provider !== "gemini") return reply({ error: "UNSUPPORTED_PROVIDER" }, 400);
    if (env.GEMINI_FREE_TIER_ONLY !== "true") return reply({ error: "FREE_TIER_NOT_CONFIRMED_ZERO_COST" }, 409);
    const row = await env.DB.prepare("SELECT provider,encrypted_api_key FROM provider_credentials WHERE user_id=? AND provider=?")
      .bind(user.id, provider).first();
    if (!row) return reply({ error: "PROVIDER_NOT_CONFIGURED" }, 409);
    let key;
    try { key = await decryptSecret(env, row.encrypted_api_key); }
    catch { return reply({ error: "CREDENTIAL_DECRYPTION_FAILED" }, 503); }
    // Pin provider tests to the free-tier-listed model; ignore arbitrary Worker overrides.
    const model = "gemini-3.5-flash-lite";
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(model)) return reply({ ok: false, error: "GEMINI_MODEL_INVALID" }, 503);
    let response;
    try {
      response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK only." }] }], generationConfig: { maxOutputTokens: 8 } })
      });
    } catch {
      return reply({ ok: false, error: "PROVIDER_NETWORK_ERROR", provider: row.provider, model }, 502);
    }
    if (!response.ok) return reply({
      ok: false,
      error: response.status === 401 || response.status === 403 ? "PROVIDER_AUTH_FAILED" : response.status === 429 ? "PROVIDER_QUOTA_EXCEEDED" : "PROVIDER_REQUEST_FAILED",
      provider: row.provider, model, upstreamStatus: response.status
    }, 502);
    return reply({ ok: true, provider: row.provider, model, message: "Provider connection verified." });
  }
  return null;
}

function base64UrlEncode(value) {
  const bytes = typeof value === "string" ? encoder.encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function issueTradingIdentityToken(user, env) {
  const secret = String(env.TRADING_IDENTITY_HMAC_SECRET || "");
  if (secret.length < 32) return reply({ error: "TRADING_IDENTITY_NOT_CONFIGURED" }, 503);
  const issuedAt = Math.floor(Date.now() / 1000);
  const claims = {
    iss: env.TRADING_TOKEN_ISSUER || "myearning-ai",
    aud: env.TRADING_TOKEN_AUDIENCE || "xau-trading-staging",
    sub: user.id,
    jti: crypto.randomUUID(),
    iat: issuedAt,
    exp: issuedAt + 120
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const message = header + "." + payload;
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return reply({ token: message + "." + base64UrlEncode(new Uint8Array(signature)), tokenType: "Bearer", expiresIn: 120 });
}

export async function routeUserAuth(request, env, url) {
  try {
    const auth = await authRoute(request, env, url);
    if (auth) return auth;
    if (url.pathname === "/v2/trading/identity-token") {
      if (request.method !== "POST") return reply({ error: "METHOD_NOT_ALLOWED" }, 405);
      const user = await authenticateUser(request, env);
      if (!user) return reply({ error: "UNAUTHORIZED" }, 401);
      if (await isRateLimited(env, "trading-identity:" + user.id, 10)) return reply({ error: "RATE_LIMITED_TRY_LATER" }, 429);
      return await issueTradingIdentityToken(user, env);
    }
    if (url.pathname.startsWith("/v1/providers")) {
      const user = await authenticateUser(request, env);
      if (!user) return reply({ error: "UNAUTHORIZED", diagnostic: await sessionRejectionCode(request, env) }, 401);
      const provider = await providerRoute(request, env, url, user);
      if (provider) return provider;
    }
    return null;
  } catch (error) {
    const route = url.pathname.startsWith("/v1/providers") ? "provider" :
      url.pathname.startsWith("/v1/auth/") ? "auth" : "unknown";
    logAuthFailure(route, "unhandled_route_exception", error);
    return reply({ error: "AUTH_TEMPORARILY_UNAVAILABLE" }, 503);
  }
}

export { trustedAccountEmails };