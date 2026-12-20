import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { routePublishing } from "../src/publishing.js";

test("YouTube OAuth start binds one-time state to the signed-in user and requests upload plus channel-read scopes", async () => {
  let inserted = null;
  const env = {
    GOOGLE_OAUTH_CLIENT_ID: "test-client.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "test-client-secret",
    GOOGLE_OAUTH_REDIRECT_URI: "https://agent.example/v1/publishing/youtube/callback",
    USER_CREDENTIALS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))),
    DB: { prepare(sql) {
      assert.match(sql, /INSERT INTO user_oauth_states/);
      return { bind(...values) { return { run: async () => { inserted = values; return { meta: { changes: 1 } }; } }; } };
    } }
  };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/youtube/connect", { method: "POST" }),
    env, new URL("https://agent.example/v2/publishing/youtube/connect"),
    { id: "user-A", email: "a@example.com" }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  const auth = new URL(body.authorizationUrl);
  assert.equal(auth.origin, "https://accounts.google.com");
  assert.equal(auth.searchParams.get("client_id"), env.GOOGLE_OAUTH_CLIENT_ID);
  assert.equal(auth.searchParams.get("redirect_uri"), env.GOOGLE_OAUTH_REDIRECT_URI);
  assert.equal(auth.searchParams.get("access_type"), "offline");
  assert.match(auth.searchParams.get("scope"), /youtube\.upload/);
  assert.match(auth.searchParams.get("scope"), /youtube\.readonly/);
  assert.equal(inserted[1], "user-A");
  assert.equal(inserted[2], "youtube");
  assert.notEqual(inserted[3], auth.searchParams.get("state"));
  assert.equal(inserted[4], env.GOOGLE_OAUTH_REDIRECT_URI);
  assert.ok(body.expiresAt);
});

test("YouTube OAuth start reports only missing Worker configuration names", async () => {
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/youtube/connect", { method: "POST" }),
    { USER_CREDENTIALS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))) },
    new URL("https://agent.example/v2/publishing/youtube/connect"), { id: "user-A" }
  );
  assert.equal(response.status, 503);
  assert.deepEqual((await response.json()).missingConfiguration, ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_REDIRECT_URI"]);
});

test("publishing configuration diagnostics expose missing names but never credential values", async () => {
  const env = {
    GOOGLE_OAUTH_CLIENT_ID: "google-secret-client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "google-secret-client-secret",
    GUMROAD_CLIENT_ID: "gumroad-secret-client-id",
    GUMROAD_CLIENT_SECRET: "gumroad-secret-client-secret",
    USER_CREDENTIALS_ENCRYPTION_KEY: btoa("01234567890123456789012345678901")
  };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/configuration"),
    env, new URL("https://agent.example/v2/publishing/configuration"), { id: "user-A" }
  );
  const body = await response.json();
  assert.equal(body.youtubeConfigured, false);
  assert.equal(body.gumroadConfigured, false);
  assert.deepEqual(body.youtubeMissing, ["GOOGLE_OAUTH_REDIRECT_URI"]);
  assert.deepEqual(body.gumroadMissing, ["GUMROAD_OAUTH_REDIRECT_URI_OR_GUMROAD_REDIRECT_URI"]);
  assert.equal(JSON.stringify(body).includes("secret-client"), false);
  assert.equal(JSON.stringify(body).includes("0123456789"), false);
});

test("publishing connection listing is strictly scoped to the authenticated user", async () => {
  let boundUser = null;
  const env = { DB: { prepare(sql) {
    assert.match(sql, /FROM user_platform_connections WHERE user_id=\?/);
    return { bind(userId) { boundUser = userId; return { all: async () => ({ results: [
      { platform: "youtube", external_account_id: "channel-A", account_label: "Channel A", token_expires_at: null,
        scopes_json: '["https://www.googleapis.com/auth/youtube.upload"]', connection_status: "active",
        metadata_json: '{"channelTitle":"Channel A"}', updated_at: "2026-12-10T00:00:00Z" }
    ] }) }; } };
  } } };
  const response = await routePublishing(new Request("https://agent.example/v2/publishing/connections"), env,
    new URL("https://agent.example/v2/publishing/connections"), { id: "user-A" });
  assert.equal(response.status, 200);
  assert.equal(boundUser, "user-A");
  const body = await response.json();
  assert.equal(body.connections.length, 1);
  assert.equal(body.connections[0].label, "Channel A");
  assert.equal("accessToken" in body.connections[0], false);
});

test("publishing routes reject unauthenticated connection management", async () => {
  const response = await routePublishing(new Request("https://agent.example/v2/publishing/connections"), {},
    new URL("https://agent.example/v2/publishing/connections"), null);
  assert.equal(response.status, 401);
});

test("YouTube upload requires a separate explicit publish confirmation", async () => {
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/youtube/publish", {
      method: "POST", headers: { "content-type": "video/mp4", "x-source-job-id": "job-1" }, body: new Uint8Array([1,2,3])
    }),
    {}, new URL("https://agent.example/v2/publishing/youtube/publish"), { id: "user-A" }
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED");
});

test("YouTube upload rejects content that has not been approved by its owner", async () => {
  const env = { DB: { prepare(sql) {
    assert.match(sql, /FROM user_jobs WHERE id=\? AND user_id=\?/);
    return { bind(...args) {
      assert.deepEqual(args, ["job-1", "user-A"]);
      return { first: async () => ({ id: "job-1", title: "Draft", summary: "Summary", status: "ready_for_review", review_decision: "pending", reviewed_at: null }) };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/youtube/publish", {
      method: "POST",
      headers: { "content-type": "video/mp4", "x-source-job-id": "job-1", "x-publish-confirmed": "true",
        "x-video-title": "Draft", "x-video-description": "Summary", "x-video-privacy": "private" },
      body: new Uint8Array([1,2,3])
    }),
    env, new URL("https://agent.example/v2/publishing/youtube/publish"), { id: "user-A" }
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "CONTENT_APPROVAL_REQUIRED");
});

test("Gumroad identity endpoint returns the live seller identity without exposing OAuth tokens", async () => {
  const keyBytes = new Uint8Array(32).fill(7);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("private-gumroad-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind() { return { first: async () => {
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          return { external_account_id: "seller-live-1", account_label: "Seller label", connection_status: "active", metadata_json: "{}" };
        }
        if (sql.includes("SELECT access_token_ciphertext")) {
          return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
        }
        return null;
      } }; } }; }
    }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    assert.match(String(url), /^https:\/\/api\.gumroad\.com\/v2\/user\?access_token=/);
    return new Response(JSON.stringify({ success: true, user: {
      user_id: "seller-live-1", name: "Actual Seller", email: "actual@example.com",
      url: "https://gumroad.com/@actualseller", currency: "USD"
    } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/identity"),
      env, new URL("https://agent.example/v2/publishing/gumroad/identity"), { id: "owner-A" }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.verified, true);
    assert.equal(body.name, "Actual Seller");
    assert.equal(body.email, "actual@example.com");
    assert.equal(body.profileUrl, "https://gumroad.com/@actualseller");
    assert.equal(body.currency, "USD");
    assert.equal("accessToken" in body, false);
    assert.equal(JSON.stringify(body).includes("private-gumroad-token"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gumroad identity endpoint flags a live seller that differs from the saved connection", async () => {
  const keyBytes = new Uint8Array(32).fill(8);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("mismatched-gumroad-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind() { return { first: async () => {
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          return { external_account_id: "seller-original", account_label: "Previously connected seller", connection_status: "active", metadata_json: "{}" };
        }
        if (sql.includes("SELECT access_token_ciphertext")) {
          return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
        }
        return null;
      } }; } }; }
    }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: true, user: { user_id: "seller-different", name: "Different Seller", email: "other@example.com" }
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/identity"),
      env, new URL("https://agent.example/v2/publishing/gumroad/identity"), { id: "owner-A" }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.connected, true);
    assert.equal(body.verified, false);
    assert.equal(body.error, "GUMROAD_IDENTITY_MISMATCH");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gumroad Publish Now blocks a draft created under a different seller account", async () => {
  const keyBytes = new Uint8Array(32).fill(6);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("current-gumroad-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind() { return {
        first: async () => {
          if (sql.includes("SELECT * FROM user_gumroad_drafts")) return {
            id: "draft-old", source_job_id: "job-old", external_product_id: "product-old",
            external_url: "https://gumroad.com/l/old", product_name: "Old product",
            price_minor: 999, currency: "USD", status: "draft", created_at: "2026-12-10T00:00:00Z"
          };
          if (sql.includes("SELECT status,external_url FROM user_publish_jobs")) return null;
          if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
            return { external_account_id: "seller-current", account_label: "Current seller", connection_status: "active", metadata_json: "{}" };
          }
          if (sql.includes("SELECT access_token_ciphertext")) {
            return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
          }
          if (sql.includes("SELECT gumroad_account_id FROM user_gumroad_draft_accounts")) {
            return { gumroad_account_id: "seller-previous" };
          }
          return null;
        },
        run: async () => ({ meta: { changes: 1 } })
      }; } }; }
    }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    return new Response(JSON.stringify({ success: true, user: {
      user_id: "seller-current", name: "Current seller", email: "current@example.com"
    } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts/draft-old/publish", {
        method: "POST", headers: { "x-publish-confirmed": "true" }
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-old/publish"), { id: "owner-A" }
    );
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.error, "GUMROAD_DRAFT_ACCOUNT_MISMATCH");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].includes("/v2/user?access_token="), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gumroad OAuth start binds each seller authorization to the signed-in MyEarning account", async () => {
  let inserted = null;
  const env = {
    GUMROAD_CLIENT_ID: "gumroad-client",
    GUMROAD_CLIENT_SECRET: "gumroad-client-secret",
    GUMROAD_OAUTH_REDIRECT_URI: "https://agent.example/v1/publishing/gumroad/callback",
    USER_CREDENTIALS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))),
    DB: { prepare(sql) {
      assert.match(sql, /INSERT INTO user_oauth_states/);
      return { bind(...values) { return { run: async () => { inserted = values; return { meta: { changes: 1 } }; } }; } };
    } }
  };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/connect", { method: "POST" }),
    env, new URL("https://agent.example/v2/publishing/gumroad/connect"), { id: "friend-B" }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  const auth = new URL(body.authorizationUrl);
  assert.equal(auth.origin, "https://gumroad.com");
  assert.equal(auth.pathname, "/oauth/authorize");
  assert.equal(auth.searchParams.get("client_id"), env.GUMROAD_CLIENT_ID);
  assert.equal(auth.searchParams.get("redirect_uri"), env.GUMROAD_OAUTH_REDIRECT_URI);
  assert.equal(auth.searchParams.get("scope"), "edit_products");
  assert.equal(auth.searchParams.get("response_type"), "code");
  assert.equal(inserted[1], "friend-B");
  assert.equal(inserted[2], "gumroad");
  assert.notEqual(inserted[3], auth.searchParams.get("state"));
});

test("Gumroad OAuth start accepts the existing GUMROAD_REDIRECT_URI setting", async () => {
  let inserted = null;
  const env = {
    GUMROAD_CLIENT_ID: "gumroad-client",
    GUMROAD_CLIENT_SECRET: "gumroad-client-secret",
    GUMROAD_REDIRECT_URI: "https://agent.example/v1/publishing/gumroad/callback",
    USER_CREDENTIALS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))),
    DB: { prepare(sql) {
      assert.match(sql, /INSERT INTO user_oauth_states/);
      return { bind(...values) { return { run: async () => { inserted = values; return { meta: { changes: 1 } }; } }; } };
    } }
  };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/connect", { method: "POST" }),
    env, new URL("https://agent.example/v2/publishing/gumroad/connect"), { id: "owner-A" }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  const auth = new URL(body.authorizationUrl);
  assert.equal(auth.searchParams.get("redirect_uri"), env.GUMROAD_REDIRECT_URI);
  assert.equal(inserted[4], env.GUMROAD_REDIRECT_URI);
});

test("Gumroad OAuth start reports only missing Worker configuration names", async () => {
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/connect", { method: "POST" }),
    { USER_CREDENTIALS_ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32))) },
    new URL("https://agent.example/v2/publishing/gumroad/connect"), { id: "friend-B" }
  );
  assert.equal(response.status, 503);
  assert.deepEqual((await response.json()).missingConfiguration, ["GUMROAD_CLIENT_ID", "GUMROAD_CLIENT_SECRET", "GUMROAD_REDIRECT_URI"]);
});

test("Gumroad draft creation requires the owner's content approval", async () => {
  const env = { DB: { prepare(sql) {
    assert.match(sql, /FROM user_jobs WHERE id=\? AND user_id=\?/);
    return { bind(...args) {
      assert.deepEqual(args, ["job-product", "friend-B"]);
      return { first: async () => ({ id: "job-product", status: "ready_for_review", review_decision: "pending", reviewed_at: null }) };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts", {
      method: "POST", headers: { "content-type": "application/zip", "x-source-job-id": "job-product",
        "x-product-name": "Useful kit", "x-product-description": "A complete kit", "x-product-price-minor": "999" },
      body: new Uint8Array([80,75,3,4])
    }),
    env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "friend-B" }
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "CONTENT_APPROVAL_REQUIRED");
});

test("Gumroad draft cannot be made public without a separate Publish Now confirmation", async () => {
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts/draft-123/publish", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }),
    {}, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-123/publish"), { id: "friend-B" }
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "EXPLICIT_PUBLISH_CONFIRMATION_REQUIRED");
});


test("Gumroad draft upload rejects an unverified product package", async () => {
  const env = { DB: { prepare(sql) {
    assert.match(sql, /artifact_json/);
    return { bind(...args) {
      assert.deepEqual(args, ["job-product", "owner-A"]);
      return { first: async () => ({
        id: "job-product", title: "Approved kit", status: "ready_for_review",
        review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
        artifact_json: JSON.stringify({ studio: "product", output: { listingDescription: "approved listing" } })
      }) };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts", {
      method: "POST", headers: { "content-type": "application/zip", "x-source-job-id": "job-product",
        "x-product-name": "Approved%20kit", "x-product-description": "approved%20listing", "x-product-price-minor": "999" },
      body: new Uint8Array([80, 75, 3, 4])
    }),
    env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" }
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "VERIFIED_PRODUCT_EXPORT_REQUIRED");
});

test("Gumroad draft upload rejects bytes that differ from the verified Android export", async () => {
  const env = { DB: { prepare(sql) {
    assert.match(sql, /artifact_json/);
    return { bind() {
      return { first: async () => ({
        id: "job-product", title: "Approved kit", status: "ready_for_review",
        review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
        artifact_json: JSON.stringify({ studio: "product", output: { listingDescription: "approved listing" },
          exportVerification: { sha256: "0".repeat(64), bytes: 4, entries: ["README.md", "product/cover.jpg", "product/a.csv", "product/b.csv"] } })
      }) };
    } }; 
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts", {
      method: "POST", headers: { "content-type": "application/zip", "x-source-job-id": "job-product",
        "x-product-name": "Approved%20kit", "x-product-description": "approved%20listing", "x-product-price-minor": "999" },
      body: new Uint8Array([80, 75, 3, 4])
    }),
    env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" }
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "PRODUCT_EXPORT_DIGEST_MISMATCH");
});


test("Gumroad approved product flow creates an unpublished draft from the verified ZIP", async () => {
  const keyBytes = new Uint8Array(32).fill(9);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-test-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const zip = Buffer.from("approved-and-verified-product-zip");
  const digest = createHash("sha256").update(zip).digest("hex");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: {
      batch: async statements => Promise.all(statements.map(statement => statement.run())),
      prepare(sql) {
      return {
        bind(...values) {
          return {
            first: async () => {
              if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) {
                assert.deepEqual(values, ["job-product", "owner-A"]);
                return {
                  id: "job-product", title: "Approved kit", status: "ready_for_review",
                  review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
                  artifact_json: JSON.stringify({
                    studio: "product", output: { listingDescription: "An approved useful kit" },
                    exportVerification: { sha256: digest, bytes: zip.length,
                      entries: ["README.md", "product/cover.jpg", "product/guide.md", "product/tracker.csv"] }
                  })
                };
              }
              if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
                return { external_account_id: "seller-A", account_label: "Seller A", connection_status: "active", metadata_json: JSON.stringify({ currency: "USD" }) };
              }
              if (sql.includes("SELECT access_token_ciphertext")) {
                return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
              }
              if (sql.includes("SELECT metadata_json FROM user_platform_connections")) {
                return { metadata_json: JSON.stringify({ currency: "USD" }) };
              }
              if (sql.includes("FROM user_gumroad_drafts WHERE user_id=? AND source_job_id=?")) return null;
              return null;
            },
            run: async () => ({ meta: { changes: 1 } })
          };
        }
      };
    } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    requests.push({ url: target, method: init.method || "GET", body: init.body });
    if (target.includes("/v2/user?access_token=")) {
      return new Response(JSON.stringify({ success: true, user: {
        user_id: "seller-A", name: "Seller A", email: "seller@example.com",
        url: "https://gumroad.com/@seller"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.includes("/files/presign")) {
      return new Response(JSON.stringify({
        upload_id: "upload-1", key: "product-zip",
        parts: [{ part_number: 1, presigned_url: "https://s3.amazonaws.com/test-bucket/product.zip" }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (target.startsWith("https://s3.amazonaws.com/")) {
      return new Response("", { status: 200, headers: { etag: '"test-etag"' } });
    }
    if (target.includes("/files/complete")) {
      return new Response(JSON.stringify({ file_url: "https://files.gumroad.com/product.zip" }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (target.includes("/products?")) {
      return new Response(JSON.stringify({ success: true, product: {
        id: "gumroad-product-1", short_url: "https://gumroad.com/l/approved-kit"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected network request in Gumroad test: " + target);
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts", {
        method: "POST",
        headers: {
          "content-type": "application/zip", "x-source-job-id": "job-product",
          "x-product-name": "Approved+kit",
          "x-product-description": "An+approved+useful+kit",
          "x-product-price-minor": "999"
        },
        body: zip
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" }
    );
    const body = await response.clone().json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.status, "draft");
    assert.equal(body.productId, "gumroad-product-1");
    assert.equal(body.currency, "USD");
    const createProduct = requests.find(item => new URL(item.url).pathname.endsWith("/products"));
    assert.ok(createProduct);
    assert.equal(new URLSearchParams(createProduct.body).get("published"), "false");
    assert.equal(requests.some(item => item.url.includes("/enable")), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gumroad existing draft is idempotent and scoped to the authenticated account", async () => {
  const zip = Buffer.from("verified-package");
  const digest = createHash("sha256").update(zip).digest("hex");
  const queries = [];
  const env = {
    DB: { prepare(sql) {
      queries.push(sql);
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) {
              assert.deepEqual(values, ["job-product", "friend-B"]);
              return {
                id: "job-product", title: "Approved kit", status: "ready_for_review",
                review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
                artifact_json: JSON.stringify({
                  studio: "product", output: { listingDescription: "An approved useful kit" },
                  exportVerification: { sha256: digest, bytes: zip.length,
                    entries: ["README.md", "product/cover.jpg", "product/guide.md", "product/tracker.csv"] }
                })
              };
            }
            if (sql.includes("FROM user_gumroad_drafts WHERE user_id=? AND source_job_id=?")) {
              assert.deepEqual(values, ["friend-B", "job-product"]);
              return {
                id: "existing-draft", external_product_id: "gumroad-existing",
                external_url: "https://gumroad.com/l/existing", status: "draft",
                product_name: "Approved kit", price_minor: 999
              };
            }
            throw new Error("Unexpected database read: " + sql);
          }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls++; throw new Error("Existing draft must not trigger Gumroad network calls"); };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts", {
        method: "POST",
        headers: {
          "content-type": "application/zip", "x-source-job-id": "job-product",
          "x-product-name": encodeURIComponent("Approved kit"),
          "x-product-description": encodeURIComponent("An approved useful kit"),
          "x-product-price-minor": "999"
        },
        body: zip
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "friend-B" }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.alreadyCreated, true);
    assert.equal(body.draftId, "existing-draft");
    assert.equal(body.productId, "gumroad-existing");
    assert.equal(body.status, "draft");
    assert.equal(networkCalls, 0);
    assert.equal(queries.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gumroad publish cannot access a draft owned by another account", async () => {
  let bound = null;
  let networkCalls = 0;
  const env = {
    DB: { prepare(sql) {
      assert.match(sql, /FROM user_gumroad_drafts WHERE id=\? AND user_id=\?/);
      return { bind(...values) {
        bound = values;
        return { first: async () => null };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { networkCalls++; throw new Error("No Gumroad call is allowed for another account's draft"); };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts/draft-owned-by-A/publish", {
        method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" }, body: "{}"
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-owned-by-A/publish"), { id: "friend-B" }
    );
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, "GUMROAD_DRAFT_NOT_FOUND");
    assert.deepEqual(bound, ["draft-owned-by-A", "friend-B"]);
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("YouTube Publish Now refuses upload when the atomic claim is not acquired", async () => {
  const writes = [];
  let externalFetchCount = 0;
  const env = { DB: { prepare(sql) {
    return { bind(...values) {
      if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) {
        assert.deepEqual(values, ["job-approved", "user-A"]);
        return { first: async () => ({ id: "job-approved", title: "Approved video", summary: "Summary",
          status: "ready_for_review", review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z" }) };
      }
      if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) {
        assert.deepEqual(values, ["user-A", "job-approved"]);
        return { first: async () => null };
      }
      if (sql.includes("INSERT OR IGNORE INTO user_publish_jobs")) {
        return { run: async () => { writes.push({ sql, values }); return { meta: { changes: 0 } }; } };
      }
      throw new Error("Unexpected SQL in YouTube atomic-claim test: " + sql);
    } };
  } } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { externalFetchCount++; throw new Error("YouTube must not be called"); };
  try {
    const request = new Request("https://agent.example/v2/publishing/youtube/publish", {
      method: "POST",
      headers: { "content-type": "video/mp4", "x-source-job-id": "job-approved", "x-publish-confirmed": "true",
        "x-video-title": "Approved video", "x-video-description": "Summary", "x-video-privacy": "private" },
      body: new Uint8Array([1, 2, 3])
    });
    const response = await routePublishing(request, env, new URL(request.url), { id: "user-A" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "PUBLISH_ALREADY_IN_PROGRESS" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].sql.includes("INSERT OR IGNORE"), true);
    assert.equal(externalFetchCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("publishing history returns only the authenticated account's records", async () => {
  let owner = null;
  const env = { DB: { prepare(sql) {
    assert.match(sql, /FROM user_publish_jobs published/);
    assert.match(sql, /WHERE published.user_id=\?/);
    return { bind(userId) {
      owner = userId;
      return { all: async () => ({ results: [
        { id: "pub-A", sourceJobId: "job-A", platform: "youtube", status: "published", externalUrl: "https://youtube.com/watch?v=abc" }
      ] }) };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/history"),
    env, new URL("https://agent.example/v2/publishing/history"), { id: "user-A" }
  );
  assert.equal(response.status, 200);
  assert.equal(owner, "user-A");
  const body = await response.json();
  assert.equal(body.history.length, 1);
  assert.equal(body.history[0].id, "pub-A");
});

test("publishing history rejects unauthenticated access", async () => {
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/history"),
    {}, new URL("https://agent.example/v2/publishing/history"), null
  );
  assert.equal(response.status, 401);
});

test("Gumroad publish refuses a concurrent attempt for the same account and source job", async () => {
  const env = { DB: { prepare(sql) {
    return { bind() {
      return { first: async () => {
        if (sql.includes("FROM user_gumroad_drafts")) return {
          id: "draft-A", source_job_id: "job-A", status: "draft", external_product_id: "product-A",
          external_url: "https://gumroad.com/l/product-A", created_at: "2026-12-15T00:00:00Z"
        };
        if (sql.includes("FROM user_publish_jobs")) return { status: "uploading", external_url: null };
        throw new Error("Unexpected SQL: " + sql);
      } };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts/draft-A/publish", {
      method: "POST", headers: { "x-publish-confirmed": "true" }
    }),
    env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-A/publish"), { id: "user-A" }
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "PUBLISH_ALREADY_IN_PROGRESS");
});




test("Gumroad Publish Now does not mark draft or audit when finalization claim is lost", async () => {
  const keyBytes = new Uint8Array(32).fill(14);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-finalize-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const writes = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) { return { bind(...values) { return {
      first: async () => {
        if (sql.includes("SELECT * FROM user_gumroad_drafts")) return {
          id: "draft-finalize", source_job_id: "job-finalize", status: "draft",
          external_product_id: "product-finalize", external_url: "https://gumroad.com/l/finalize",
          product_name: "Finalize test", price_minor: 499, currency: "USD", created_at: "2026-12-20T00:00:00Z"
        };
        if (sql.includes("SELECT status,external_url FROM user_publish_jobs")) return null;
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          return { external_account_id: "seller-finalize", account_label: "Seller", connection_status: "active", metadata_json: "{}" };
        }
        if (sql.includes("SELECT access_token_ciphertext")) return {
          access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active"
        };
        if (sql.includes("SELECT gumroad_account_id FROM user_gumroad_draft_accounts")) {
          return { gumroad_account_id: "seller-finalize" };
        }
        throw new Error("Unexpected SQL: " + sql);
      },
      run: async () => {
        writes.push({ sql, values });
        return { meta: { changes: sql.includes("INSERT OR IGNORE") ? 1 : 0 } };
      }
    }; } }; } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    if (String(url).includes("/v2/user?access_token=")) return new Response(JSON.stringify({
      success: true, user: { user_id: "seller-finalize", name: "Seller" }
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (String(url).includes("/products/product-finalize/enable")) return new Response(JSON.stringify({ success: true }), {
      status: 200, headers: { "content-type": "application/json" }
    });
    throw new Error("Unexpected Gumroad request: " + url);
  };
  try {
    const response = await routePublishing(new Request(
      "https://agent.example/v2/publishing/gumroad/drafts/draft-finalize/publish",
      { method: "POST", headers: { "x-publish-confirmed": "true" } }
    ), env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-finalize/publish"), { id: "user-finalize" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "GUMROAD_PUBLISH_CLAIM_LOST" });
    assert.equal(requests.length, 2);
    assert.equal(writes.length, 2);
    assert.match(writes[1].sql, /status='uploading'/);
    assert.equal(writes.some(x => x.sql.includes("UPDATE user_gumroad_drafts SET status='published'")), false);
    assert.equal(writes.some(x => x.sql.includes("INSERT INTO user_audit_log")), false);
  } finally { globalThis.fetch = originalFetch; }
});


test("Gumroad Publish Now refuses to mark published when Gumroad does not confirm enable", async () => {
  const keyBytes = new Uint8Array(32).fill(14);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-finalize-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const writes = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) { return { bind(...values) { return {
      first: async () => {
        if (sql.includes("SELECT * FROM user_gumroad_drafts")) return {
          id: "draft-finalize", source_job_id: "job-finalize", status: "draft",
          external_product_id: "product-finalize", external_url: "https://gumroad.com/l/finalize",
          product_name: "Finalize test", price_minor: 499, currency: "USD", created_at: "2026-12-20T00:00:00Z"
        };
        if (sql.includes("SELECT status,external_url FROM user_publish_jobs")) return null;
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          return { external_account_id: "seller-finalize", account_label: "Seller", connection_status: "active", metadata_json: "{}" };
        }
        if (sql.includes("SELECT access_token_ciphertext")) return {
          access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active"
        };
        if (sql.includes("SELECT gumroad_account_id FROM user_gumroad_draft_accounts")) {
          return { gumroad_account_id: "seller-finalize" };
        }
        throw new Error("Unexpected SQL: " + sql);
      },
      run: async () => {
        writes.push({ sql, values });
        return { meta: { changes: sql.includes("INSERT OR IGNORE") ? 1 : 0 } };
      }
    }; } }; } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    if (String(url).includes("/v2/user?access_token=")) return new Response(JSON.stringify({
      success: true, user: { user_id: "seller-finalize", name: "Seller" }
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (String(url).includes("/products/product-finalize/enable")) return new Response(JSON.stringify({ success: false }), {
      status: 200, headers: { "content-type": "application/json" }
    });
    throw new Error("Unexpected Gumroad request: " + url);
  };
  try {
    const response = await routePublishing(new Request(
      "https://agent.example/v2/publishing/gumroad/drafts/draft-finalize/publish",
      { method: "POST", headers: { "x-publish-confirmed": "true" } }
    ), env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-finalize/publish"), { id: "user-finalize" });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "GUMROAD_API_200" });
    assert.equal(requests.length, 2);
    assert.equal(writes.some(x => x.sql.includes("SET status='published'")), false);
    assert.equal(writes.some(x => x.sql.includes("UPDATE user_gumroad_drafts SET status='published'")), false);
    assert.equal(writes.some(x => x.sql.includes("INSERT INTO user_audit_log")), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("Gumroad Publish Now refuses external publish when neither atomic claim succeeds", async () => {
  const keyBytes = new Uint8Array(32).fill(5);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-claim-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const writes = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_gumroad_drafts")) return {
              id: "draft-claim", source_job_id: "job-claim", status: "draft",
              external_product_id: "product-claim", external_url: "https://gumroad.com/l/claim",
              product_name: "Claim test", price_minor: 999, currency: "USD",
              created_at: "2026-12-15T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs")) return { status: "failed", external_url: null };
            if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
              return { external_account_id: "seller-claim", account_label: "Seller", connection_status: "active", metadata_json: "{}" };
            }
            if (sql.includes("SELECT access_token_ciphertext")) {
              return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
            }
            if (sql.includes("SELECT gumroad_account_id FROM user_gumroad_draft_accounts")) {
              return { gumroad_account_id: "seller-claim" };
            }
            throw new Error("Unexpected SQL: " + sql);
          },
          run: async () => {
            writes.push({ sql, values });
            return { meta: { changes: 0 } };
          }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    return new Response(JSON.stringify({ success: true, user: { user_id: "seller-claim", name: "Seller" } }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts/draft-claim/publish", {
        method: "POST", headers: { "x-publish-confirmed": "true" }
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts/draft-claim/publish"), { id: "user-claim" }
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "PUBLISH_ALREADY_IN_PROGRESS");
    assert.equal(writes.length, 2);
    assert.match(writes[0].sql, /INSERT OR IGNORE INTO user_publish_jobs/);
    assert.equal(writes[1].sql.includes("status IN ('failed','cancelled')"), true);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].includes("/v2/user?access_token="), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Gumroad draft listing reflects published publish-history state for the owning account", async () => {
  let owner = null;
  const env = { DB: { prepare(sql) {
    assert.match(sql, /CASE WHEN draft\.status='published' OR EXISTS/);
    assert.match(sql, /user_publish_jobs published/);
    assert.match(sql, /published\.status='published'/);
    return { bind(userId) {
      owner = userId;
      return { all: async () => ({ results: [{
        id: "draft-A", source_job_id: "job-A", external_product_id: "product-A",
        external_url: "https://gumroad.com/l/product-A", product_name: "Useful kit",
        price_minor: 499, currency: "USD", status: "published"
      }] }) };
    } };
  } } };
  const response = await routePublishing(
    new Request("https://agent.example/v2/publishing/gumroad/drafts"),
    env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "user-A" }
  );
  assert.equal(response.status, 200);
  assert.equal(owner, "user-A");
  const body = await response.json();
  assert.equal(body.drafts.length, 1);
  assert.equal(body.drafts[0].status, "published");
});



test("YouTube resumable upload start refuses when its atomic retry claim is not acquired", async () => {
  const writes = [];
  const env = {
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-long", title: "Approved long video", summary: "Summary", status: "ready_for_review",
              review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) {
              return { id: "publish-A", status: "failed" };
            }
            return null;
          },
          run: async () => { writes.push({ sql, values }); return { meta: { changes: 0 } }; }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => { externalCalls++; return new Response(null, { status: 200 }); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/start", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ sourceJobId: "job-long", title: "Approved long video", description: "Approved description",
        privacy: "private", sizeBytes: 267600000 })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/start"), { id: "user-A" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "PUBLISH_ALREADY_IN_PROGRESS" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].sql.includes("status IN ('failed','cancelled')"), true);
    assert.equal(externalCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("YouTube resumable upload start creates an approved per-user session without proxying video bytes", async () => {
  const keyBytes = new Uint8Array(32).fill(7);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode("youtube-access-token")));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const statements = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-long", title: "Approved long video", summary: "Summary", status: "ready_for_review",
              review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) return null;
            if (sql.includes("SELECT access_token_ciphertext,refresh_token_ciphertext")) return {
              access_token_ciphertext: tokenCiphertext, token_expires_at: new Date(Date.now() + 3600000).toISOString(), connection_status: "active"
            };
            return null;
          },
          run: async () => { statements.push({ sql, values }); return { meta: { changes: 1 } }; }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    return new Response(null, { status: 200, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-1" } });
  };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/start", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ sourceJobId: "job-long", title: "Approved long video", description: "Approved description",
        privacy: "private", sizeBytes: 267600000, tags: ["education"] })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/start"), { id: "user-A" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.chunkBytes, 8 * 1024 * 1024);
    assert.equal(body.totalBytes, 267600000);
    assert.ok(body.publishId);
    assert.match(body.uploadUrl, /^https:\/\/www\.googleapis\.com\//);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.headers["x-upload-content-length"], "267600000");
    assert.equal(statements.some(x => x.sql.includes("INSERT OR IGNORE INTO user_publish_jobs")), true);
    const savedSession = statements.find(x => x.sql.includes("UPDATE user_publish_jobs SET result_metadata_json"));
    assert.ok(savedSession);
    const savedMetadata = JSON.parse(savedSession.values[0]);
    assert.ok(savedMetadata.uploadUrlCiphertext);
    assert.equal(savedMetadata.uploadUrlCiphertext.includes("session-1"), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("YouTube resumable upload completion verifies the uploaded video with the owner's OAuth token", async () => {
  const keyBytes = new Uint8Array(32).fill(8);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode("youtube-access-token")));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const statements = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("SELECT id,source_job_id,status,request_metadata_json,external_item_id,external_url FROM user_publish_jobs")) {
              assert.deepEqual(values, ["publish-A", "user-A"]);
              return { id: "publish-A", source_job_id: "job-long", status: "uploading",
                request_metadata_json: JSON.stringify({ title: "Approved long video", privacyStatus: "private" }) };
            }
            if (sql.includes("SELECT access_token_ciphertext,refresh_token_ciphertext")) return {
              access_token_ciphertext: tokenCiphertext, token_expires_at: new Date(Date.now() + 3600000).toISOString(), connection_status: "active"
            };
            return null;
          },
          run: async () => { statements.push({ sql, values }); return { meta: { changes: 1 } }; }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let verifiedUrl = "";
  globalThis.fetch = async (url, init = {}) => {
    verifiedUrl = String(url);
    assert.equal(init.headers.authorization, "Bearer youtube-access-token");
    return new Response(JSON.stringify({ items: [{ id: "video-123456", snippet: { title: "Approved long video" },
      status: { privacyStatus: "private" } }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/complete", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ publishId: "publish-A", videoId: "video-123456" })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/complete"), { id: "user-A" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.videoId, "video-123456");
    assert.equal(body.privacyStatus, "private");
    assert.match(verifiedUrl, /www\.googleapis\.com\/youtube\/v3\/videos/);
    assert.equal(statements.some(x => x.sql.includes("SET status='published'")), true);
    assert.equal(statements.some(x => x.values.includes("youtube_video_published")), true);
  } finally { globalThis.fetch = originalFetch; }
});


test("YouTube resumable completion retry returns the server-verified published video ID", async () => {
  let fetchCount = 0;
  const env = {
    DB: { prepare(sql) {
      return { bind(...values) {
        return { first: async () => {
          if (sql.includes("SELECT id,source_job_id,status,request_metadata_json,external_item_id,external_url FROM user_publish_jobs")) {
            assert.deepEqual(values, ["publish-A", "user-A"]);
            return {
              id: "publish-A", source_job_id: "job-long", status: "published",
              external_item_id: "video-server-verified",
              external_url: "https://www.youtube.com/watch?v=video-server-verified"
            };
          }
          return null;
        } };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCount++; throw new Error("unexpected external request"); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/complete", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ publishId: "publish-A", videoId: "caller-supplied-other-video" })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/complete"), { id: "user-A" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.alreadyPublished, true);
    assert.equal(body.videoId, "video-server-verified");
    assert.equal(body.videoUrl, "https://www.youtube.com/watch?v=video-server-verified");
    assert.equal(fetchCount, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("publishing analytics returns per-account basic YouTube stats and clearly excludes retention metrics", async () => {
  const keyBytes = new Uint8Array(32).fill(9);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("youtube-private-access-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const requestedUsers = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...args) {
        if (sql.includes("FROM user_publish_jobs published")) {
          requestedUsers.push(args[0]);
          return { all: async () => ({ results: [
            { videoId: "video-123456", videoUrl: "https://www.youtube.com/watch?v=video-123456", title: "Useful short", studio: "shorts", publishedAt: "2026-12-19T00:00:00Z" }
          ] }) };
        }
        if (sql.includes("SELECT access_token_ciphertext,refresh_token_ciphertext,token_expires_at,connection_status")) {
          requestedUsers.push(args[0]);
          return { first: async () => ({ access_token_ciphertext: tokenCiphertext, refresh_token_ciphertext: null,
            token_expires_at: new Date(Date.now() + 3600000).toISOString(), connection_status: "active" }) };
        }
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          requestedUsers.push(args[0]);
          return { first: async () => null };
        }
        throw new Error("Unexpected SQL in analytics test: " + sql);
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.match(String(url), /^https:\/\/www\.googleapis\.com\/youtube\/v3\/videos\?/);
    assert.equal(init.headers.authorization, "Bearer youtube-private-access-token");
    return new Response(JSON.stringify({ items: [{
      id: "video-123456",
      snippet: { title: "Useful short", publishedAt: "2026-12-19T00:00:00Z" },
      statistics: { viewCount: "1200", likeCount: "44", commentCount: "7" },
      contentDetails: { duration: "PT31S" }
    }] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/analytics"),
      env, new URL("https://agent.example/v2/publishing/analytics"), { id: "user-B" }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.youtube.status, "available");
    assert.equal(body.youtube.videos[0].views, 1200);
    assert.equal(body.youtube.videos[0].likes, 44);
    assert.equal(body.youtube.videos[0].comments, 7);
    assert.equal(body.youtube.retentionMetricsAvailable, false);
    assert.match(body.youtube.note, /Audience retention/);
    assert.equal(body.gumroad.status, "not_connected");
    assert.ok(requestedUsers.every(id => id === "user-B"));
    assert.equal(JSON.stringify(body).includes("youtube-private-access-token"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("publishing analytics reports no videos without querying YouTube", async () => {
  let videoQueryCount = 0;
  const env = { DB: { prepare(sql) {
    return { bind() { 
      if (sql.includes("FROM user_publish_jobs published")) return { all: async () => ({ results: [] }) };
      if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) return { first: async () => null };
      throw new Error("Unexpected SQL in empty analytics test");
    } };
  } } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { videoQueryCount++; throw new Error("Should not call YouTube"); };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/analytics"),
      env, new URL("https://agent.example/v2/publishing/analytics"), { id: "user-A" }
    );
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.youtube.status, "no_published_videos");
    assert.equal(videoQueryCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("publishing analytics reads Gumroad sales only from the requesting account", async () => {
  const keyBytes = new Uint8Array(32).fill(13);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-private-token-B")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const requestedUsers = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...args) {
        if (sql.includes("FROM user_publish_jobs published")) {
          requestedUsers.push(args[0]);
          return { all: async () => ({ results: [] }) };
        }
        if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
          requestedUsers.push(args[0]);
          return { first: async () => ({
            external_account_id: "seller-B", account_label: "Seller B",
            connection_status: "active", metadata_json: "{}"
          }) };
        }
        if (sql.includes("SELECT access_token_ciphertext,token_expires_at,connection_status")) {
          requestedUsers.push(args[0]);
          return { first: async () => ({
            access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active"
          }) };
        }
        throw new Error("Unexpected SQL in Gumroad analytics isolation test: " + sql);
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  const requestedPaths = [];
  globalThis.fetch = async url => {
    const parsed = new URL(String(url));
    requestedPaths.push(parsed.pathname);
    assert.equal(parsed.searchParams.get("access_token"), "gumroad-private-token-B");
    if (parsed.pathname === "/v2/user") {
      return new Response(JSON.stringify({ success: true, user: { user_id: "seller-B", name: "Seller B" } }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }
    if (parsed.pathname === "/v2/products") {
      return new Response(JSON.stringify({ success: true, products: [{
        id: "product-B", name: "Seller B Planner", short_url: "https://gumroad.com/l/seller-b",
        sales_count: 12, sales_usd_cents: 45600
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Gumroad API path: " + parsed.pathname);
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/analytics"),
      env, new URL("https://agent.example/v2/publishing/analytics"), { id: "user-B" }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.gumroad.status, "available");
    assert.equal(body.gumroad.products[0].productId, "product-B");
    assert.equal(body.gumroad.products[0].salesCount, 12);
    assert.equal(body.gumroad.products[0].salesUsdCents, 45600);
    assert.deepEqual(requestedPaths, ["/v2/user", "/v2/products"]);
    assert.ok(requestedUsers.length >= 3 && requestedUsers.every(id => id === "user-B"));
    assert.equal(JSON.stringify(body).includes("gumroad-private-token-B"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gumroad draft rejects a product ZIP that differs from the verified export", async () => {
  const productZip = Buffer.from("a different locally supplied package");
  const requestedSql = [];
  let externalFetchCount = 0;
  const env = { DB: { prepare(sql) {
    requestedSql.push(sql);
    return { bind(...values) {
      assert.deepEqual(values, ["job-product-B", "user-B"]);
      return { first: async () => ({
        id: "job-product-B",
        title: "Approved Toolkit",
        status: "ready_for_review",
        review_decision: "approved",
        reviewed_at: "2026-12-20T00:00:00.000Z",
        artifact_json: JSON.stringify({
          output: { listingDescription: "A practical customer-ready toolkit." },
          exportVerification: {
            sha256: "a".repeat(64),
            bytes: productZip.length,
            entries: ["README.md", "product/cover.jpg", "product/guide.md", "product/tracker.csv"]
          }
        })
      }) };
    } };
  } } };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { externalFetchCount++; throw new Error("Gumroad must not be called"); };
  try {
    const request = new Request("https://agent.example/v2/publishing/gumroad/drafts", {
      method: "POST",
      headers: {
        "content-type": "application/zip",
        "x-source-job-id": "job-product-B",
        "x-product-name": "Approved Toolkit",
        "x-product-description": "A practical customer-ready toolkit.",
        "x-product-price-minor": "999"
      },
      body: productZip
    });
    const response = await routePublishing(request, env, new URL(request.url), { id: "user-B" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "PRODUCT_EXPORT_DIGEST_MISMATCH" });
    assert.equal(externalFetchCount, 0);
    assert.equal(requestedSql.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("YouTube resumable completion refuses duplicate verification when the atomic claim is held", async () => {
  const writes = [];
  const env = {
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("SELECT id,source_job_id,status,request_metadata_json,external_item_id,external_url FROM user_publish_jobs")) {
              assert.deepEqual(values, ["publish-A", "user-A"]);
              return {
                id: "publish-A", source_job_id: "job-long", status: "uploading",
                request_metadata_json: JSON.stringify({ title: "Approved long video", privacyStatus: "private" })
              };
            }
            return null;
          },
          run: async () => { writes.push({ sql, values }); return { meta: { changes: 0 } }; }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => { externalCalls++; throw new Error("verification must not start"); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/complete", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ publishId: "publish-A", videoId: "video-123456" })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/complete"), { id: "user-A" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "YOUTUBE_COMPLETION_ALREADY_IN_PROGRESS" });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].sql.includes("YOUTUBE_COMPLETION_VERIFYING:%"), true);
    assert.equal(writes[0].sql.includes("updated_at<?"), true);
    assert.equal(externalCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("YouTube resumable upload start returns the encrypted server session for the same approved account after restart", async () => {
  const keyBytes = new Uint8Array(32).fill(9);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const uploadUrl = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=private-session";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(uploadUrl)));
  const encryptedUrl = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const lookups = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            lookups.push({ sql, values });
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-long", title: "Approved long video", summary: "Summary", status: "ready_for_review",
              review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) return {
              id: "publish-A", status: "uploading",
              request_metadata_json: JSON.stringify({ title: "Approved long video", description: "Approved description", tags: [], privacyStatus: "private", bytes: 267600000 }),
              result_metadata_json: JSON.stringify({ uploadUrlCiphertext: encryptedUrl, totalBytes: 267600000 })
            };
            return null;
          },
          run: async () => ({ meta: { changes: 0 } })
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => { externalCalls++; throw new Error("must reuse the existing resumable session"); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/start", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ sourceJobId: "job-long", title: "Approved long video", description: "Approved description",
        privacy: "private", sizeBytes: 267600000 })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/start"), { id: "user-A" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.resumed, true);
    assert.equal(body.publishId, "publish-A");
    assert.equal(body.uploadUrl, uploadUrl);
    assert.equal(lookups.every(x => x.values.includes("user-A")), true);
    assert.equal(externalCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});




test("YouTube expired resumable session is server-verified before account-scoped retry is allowed", async () => {
  const keyBytes = new Uint8Array(32).fill(12);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const uploadUrl = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=expired-session";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(uploadUrl)));
  const encryptedUrl = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const writes = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) { return { bind(...args) { return {
      first: async () => sql.includes("FROM user_publish_jobs WHERE id=? AND user_id=?") ? {
        id: "publish-A", source_job_id: "job-long", status: "uploading",
        request_metadata_json: JSON.stringify({ bytes: 1024 }),
        result_metadata_json: JSON.stringify({ uploadUrlCiphertext: encryptedUrl })
      } : null,
      run: async () => { writes.push({ sql, args }); return { meta: { changes: 1 } }; }
    }; } }; } }
  };
  const originalFetch = globalThis.fetch;
  let probes = 0;
  globalThis.fetch = async (url, options) => {
    probes++;
    assert.equal(url, uploadUrl);
    assert.equal(options.headers["Content-Range"], "bytes */1024");
    return new Response(null, { status: 410 });
  };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/recover", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ publishId: "publish-A" })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/recover"), { id: "user-A" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, expired: true, retryAllowed: true });
    assert.equal(probes, 1);
    assert.match(writes[0].sql, /WHERE id=\? AND user_id=\? AND platform='youtube'/);
    assert.equal(writes[0].args[1], "publish-A");
    assert.equal(writes[0].args[2], "user-A");
  } finally { globalThis.fetch = originalFetch; }
});

test("YouTube resumable recovery does not reset an active session", async () => {
  const keyBytes = new Uint8Array(32).fill(13);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const uploadUrl = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=still-active";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(uploadUrl)));
  const encryptedUrl = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  let writes = 0;
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) { return { bind() { return {
      first: async () => ({ id: "publish-A", status: "uploading", request_metadata_json: JSON.stringify({ bytes: 2048 }),
        result_metadata_json: JSON.stringify({ uploadUrlCiphertext: encryptedUrl }) }),
      run: async () => { writes++; return { meta: { changes: 1 } }; }
    }; } }; } }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 308 });
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/recover", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ publishId: "publish-A" })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/recover"), { id: "user-A" });
    assert.deepEqual(await response.json(), { ok: true, expired: false, resumable: true });
    assert.equal(writes, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("YouTube resumable upload rejects changed approved metadata when reusing an existing session", async () => {
  const keyBytes = new Uint8Array(32).fill(11);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const uploadUrl = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=metadata-bound";
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(uploadUrl)));
  const encryptedUrl = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) { return { bind() { return { first: async () => {
      if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
        id: "job-long", title: "Approved long video", summary: "Summary", status: "ready_for_review",
        review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
      };
      if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) return {
        id: "publish-A", status: "uploading",
        request_metadata_json: JSON.stringify({ title: "Approved long video", description: "Approved description",
          tags: [], privacyStatus: "private", bytes: 267600000 }),
        result_metadata_json: JSON.stringify({ uploadUrlCiphertext: encryptedUrl })
      };
      return null;
    } }; } }; } }
  };
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => { externalCalls++; throw new Error("must not create another upload session"); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/start", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ sourceJobId: "job-long", title: "Changed title", description: "Approved description",
        privacy: "private", sizeBytes: 267600000 })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/start"), { id: "user-A" });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "YOUTUBE_UPLOAD_SESSION_MISMATCH" });
    assert.equal(externalCalls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("YouTube resumable upload start records a controlled failure when OAuth is unavailable", async () => {
  const writes = [];
  const env = {
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-long", title: "Approved long video", summary: "Summary", status: "ready_for_review",
              review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) return null;
            return null;
          },
          run: async () => { writes.push({ sql, values }); return { meta: { changes: 1 } }; }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("OAuth should not be called without a connection"); };
  try {
    const response = await routePublishing(new Request("https://agent.example/v2/publishing/youtube/upload/start", {
      method: "POST", headers: { "content-type": "application/json", "x-publish-confirmed": "true" },
      body: JSON.stringify({ sourceJobId: "job-long", title: "Approved long video", description: "Approved description",
        privacy: "private", sizeBytes: 267600000 })
    }), env, new URL("https://agent.example/v2/publishing/youtube/upload/start"), { id: "user-A" });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: "YOUTUBE_NOT_CONNECTED" });
    const failedUpdate = writes.find(x => x.sql.includes("SET status='failed',error_code=?"));
    assert.ok(failedUpdate);
    assert.equal(failedUpdate.values.length, 4);
    const insertClaim = writes.find(x => x.sql.includes("INSERT OR IGNORE INTO user_publish_jobs"));
    assert.ok(insertClaim);
    assert.equal(failedUpdate.values[2], insertClaim.values[0]);
    assert.equal(failedUpdate.values[3], "user-A");
  } finally { globalThis.fetch = originalFetch; }
});


test("YouTube Publish Now never downgrades a durably published video when audit logging fails", async () => {
  const keyBytes = new Uint8Array(32).fill(23);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("youtube-access-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const writes = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-approved", title: "Approved video", summary: "Summary",
              status: "ready_for_review", review_decision: "approved", reviewed_at: "2026-12-20T00:00:00Z"
            };
            if (sql.includes("FROM user_publish_jobs WHERE user_id=? AND source_job_id=? AND platform='youtube'")) return null;
            if (sql.includes("SELECT access_token_ciphertext,refresh_token_ciphertext,token_expires_at,connection_status")) {
              return { access_token_ciphertext: tokenCiphertext, refresh_token_ciphertext: null,
                token_expires_at: new Date(Date.now() + 3600000).toISOString(), connection_status: "active" };
            }
            return null;
          },
          run: async () => {
            writes.push({ sql, values });
            if (sql.includes("SET status='published'")) return { meta: { changes: 1 } };
            if (sql.includes("INSERT INTO user_audit_log")) throw new Error("AUDIT_STORAGE_TEMPORARILY_UNAVAILABLE");
            return { meta: { changes: 1 } };
          }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async url => {
    calls++;
    if (calls === 1) return new Response(null, { status: 200, headers: {
      location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=session-1"
    } });
    if (calls === 2) return new Response(JSON.stringify({ id: "video-confirmed-123" }), {
      status: 200, headers: { "content-type": "application/json" }
    });
    throw new Error("Unexpected additional YouTube request");
  };
  try {
    const request = new Request("https://agent.example/v2/publishing/youtube/publish", {
      method: "POST",
      headers: { "content-type": "video/mp4", "x-source-job-id": "job-approved", "x-publish-confirmed": "true",
        "x-video-title": "Approved video", "x-video-description": "Summary", "x-video-privacy": "private" },
      body: new Uint8Array([1, 2, 3])
    });
    const response = await routePublishing(request, env, new URL(request.url), { id: "user-A" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.videoId, "video-confirmed-123");
    assert.equal(body.auditWarning, "PUBLISH_AUDIT_PENDING");
    assert.equal(writes.some(item => item.sql.includes("SET status='failed'")), false);
    assert.equal(writes.some(item => item.sql.includes("SET status='published'") && item.sql.includes("status='uploading'")), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gumroad draft creation blocks retries while a prior external product result needs reconciliation", async () => {
  const keyBytes = new Uint8Array(32).fill(19);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-reconcile-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const zip = Buffer.from("approved-and-verified-product-zip");
  const digest = createHash("sha256").update(zip).digest("hex");
  const statements = [];
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: { prepare(sql) {
      return { bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
              id: "job-product", title: "Approved kit", status: "ready_for_review",
              review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
              artifact_json: JSON.stringify({
                output: { listingDescription: "An approved useful kit" },
                exportVerification: { sha256: digest, bytes: zip.length, entries: ["README.md"] }
              })
            };
            if (sql.includes("FROM user_gumroad_drafts WHERE user_id=? AND source_job_id=?")) return null;
            if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
              return { external_account_id: "seller-A", account_label: "Seller A", connection_status: "active", metadata_json: "{}" };
            }
            if (sql.includes("SELECT access_token_ciphertext")) {
              return { access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active" };
            }
            throw new Error("Unexpected database read: " + sql);
          },
          run: async () => {
            statements.push({ sql, values });
            return { meta: { changes: 0 } };
          }
        };
      } };
    } }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async url => {
    requests.push(String(url));
    if (String(url).includes("/v2/user?access_token=")) return new Response(JSON.stringify({
      success: true, user: { user_id: "seller-A", name: "Seller A" }
    }), { status: 200, headers: { "content-type": "application/json" } });
    throw new Error("No upload or product creation is allowed while reconciliation is pending");
  };
  try {
    const response = await routePublishing(
      new Request("https://agent.example/v2/publishing/gumroad/drafts", {
        method: "POST", headers: {
          "content-type": "application/zip", "x-source-job-id": "job-product",
          "x-product-name": "Approved+kit", "x-product-description": "An+approved+useful+kit",
          "x-product-price-minor": "999"
        }, body: zip
      }),
      env, new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" }
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "GUMROAD_DRAFT_CREATION_REQUIRES_RECONCILIATION" });
    assert.equal(statements.length, 2);
    assert.match(statements[0].sql, /INSERT OR IGNORE INTO user_gumroad_draft_creation_claims/);
    assert.match(statements[1].sql, /status='failed'/);
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Gumroad draft creation does not create a second product when D1 persistence fails after remote creation", async () => {
  const keyBytes = new Uint8Array(32).fill(20);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode("gumroad-ambiguous-create-token")
  ));
  const tokenCiphertext = Buffer.from(iv).toString("base64") + "." + Buffer.from(cipher).toString("base64");
  const zip = Buffer.from("approved-and-verified-product-zip");
  const digest = createHash("sha256").update(zip).digest("hex");
  let claimInsertCount = 0;
  let productCreateCount = 0;
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.from(keyBytes).toString("base64"),
    DB: {
      batch: async () => { throw new Error("D1_WRITE_TEMPORARILY_UNAVAILABLE"); },
      prepare(sql) {
        return { bind(...values) {
          return {
            first: async () => {
              if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
                id: "job-product", title: "Approved kit", status: "ready_for_review",
                review_decision: "approved", reviewed_at: "2026-12-14T00:00:00Z",
                artifact_json: JSON.stringify({
                  output: { listingDescription: "An approved useful kit" },
                  exportVerification: { sha256: digest, bytes: zip.length, entries: ["README.md"] }
                })
              };
              if (sql.includes("FROM user_gumroad_drafts WHERE user_id=? AND source_job_id=?")) return null;
              if (sql.includes("SELECT external_account_id,account_label,connection_status,metadata_json")) {
                return { external_account_id: "seller-A", account_label: "Seller A", connection_status: "active", metadata_json: "{}" };
              }
              if (sql.includes("SELECT access_token_ciphertext")) return {
                access_token_ciphertext: tokenCiphertext, token_expires_at: null, connection_status: "active"
              };
              throw new Error("Unexpected database read: " + sql);
            },
            run: async () => {
              if (sql.includes("INSERT OR IGNORE INTO user_gumroad_draft_creation_claims")) {
                claimInsertCount++;
                return { meta: { changes: claimInsertCount === 1 ? 1 : 0 } };
              }
              if (sql.includes("UPDATE user_gumroad_draft_creation_claims SET status='creating'")) {
                return { meta: { changes: 0 } };
              }
              return { meta: { changes: 1 } };
            }
          };
        } };
      }
    }
  };
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    const parsed = new URL(target);
    requests.push({ url: target, method: init.method || "GET" });
    if (parsed.pathname === "/v2/user") return new Response(JSON.stringify({
      success: true, user: { user_id: "seller-A", name: "Seller A" }
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (parsed.pathname === "/v2/files/presign") return new Response(JSON.stringify({
      upload_id: "upload-1", key: "product-zip",
      parts: [{ part_number: 1, presigned_url: "https://s3.amazonaws.com/test-bucket/product.zip" }]
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (parsed.hostname === "s3.amazonaws.com") return new Response("", { status: 200, headers: { etag: '"test-etag"' } });
    if (parsed.pathname === "/v2/files/complete") return new Response(JSON.stringify({
      file_url: "https://files.gumroad.com/product.zip"
    }), { status: 200, headers: { "content-type": "application/json" } });
    if (parsed.pathname === "/v2/products" && init.method === "POST") {
      productCreateCount++;
      return new Response(JSON.stringify({ success: true, product: {
        id: "gumroad-product-created-once", short_url: "https://gumroad.com/l/created-once"
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected network request: " + target);
  };
  const makeRequest = () => new Request("https://agent.example/v2/publishing/gumroad/drafts", {
    method: "POST", headers: {
      "content-type": "application/zip", "x-source-job-id": "job-product",
      "x-product-name": "Approved+kit", "x-product-description": "An+approved+useful+kit",
      "x-product-price-minor": "999"
    }, body: zip
  });
  try {
    const first = await routePublishing(makeRequest(), env,
      new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" });
    assert.equal(first.status, 502);
    assert.deepEqual(await first.json(), { error: "D1_WRITE_TEMPORARILY_UNAVAILABLE" });
    const second = await routePublishing(makeRequest(), env,
      new URL("https://agent.example/v2/publishing/gumroad/drafts"), { id: "owner-A" });
    assert.equal(second.status, 409);
    assert.deepEqual(await second.json(), { error: "GUMROAD_DRAFT_CREATION_REQUIRES_RECONCILIATION" });
    assert.equal(productCreateCount, 1);
    assert.equal(claimInsertCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
