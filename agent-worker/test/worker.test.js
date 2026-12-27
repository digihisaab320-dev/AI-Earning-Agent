import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import worker, { validateOutput, mergeBookCatalogEvidence, localClock, scheduledTaskResult, buildDailyReport, isBookPublishingDay, maxDemandCandidates, processNextUserScheduledTask, remainingUserDailySlots, nextStudioInSequence, nextAvailableStudio, runSharedSequence, nextSharedDailyStudio, nextSharedDailySequencePosition, sequenceStudioAt, nextAccountBatchState, SEQUENCE_STEPS, shouldWaitForQuotaReset, isTransientProviderError, nextGeminiDailyReset, sequencePositionForTask, isSequenceLongVideoTask, rejectionReplacementBlockReason } from "../src/index.js";
import { reserveUniqueContent } from "../src/duplicateGuard.js";
import { trustedAccountEmails } from "../src/auth.js";

const photoBrief = (index) => {
  const subjects = [
    "a scientist examining a glass beaker inside a research laboratory",
    "solar panels across a dry desert plain at sunrise",
    "a technician assembling a microchip at an electronics workbench",
    "a coastal city skyline beside reflective water at blue hour",
    "a farmer testing soil beside young crops in a field",
    "a human hand holding a weathered map beside a compass",
    "a doctor reviewing a medical scan in a modern clinic",
    "an astronomer operating a telescope beneath a clear night sky",
    "commuters crossing a busy train station platform",
    "a worker sorting glass bottles on a recycling conveyor",
    "a student building a small robot in a classroom",
    "a mountain river flowing beside a hydroelectric dam"
  ];
  return "Documentary photograph of " + subjects[index % subjects.length] +
    " with soft directional lighting, medium camera framing, and detailed real-world background visible.";
};



test("Gemini daily reset estimate uses Pacific local midnight and handles DST transitions", () => {
  assert.equal(nextGeminiDailyReset(new Date("2026-12-15T12:00:00Z")), "2026-12-16T08:00:00.000Z");
  assert.equal(nextGeminiDailyReset(new Date("2026-03-07T20:00:00Z")), "2026-03-08T08:00:00.000Z");
  assert.equal(nextGeminiDailyReset(new Date("2026-03-08T09:30:00Z")), "2026-03-09T07:00:00.000Z");
  assert.equal(nextGeminiDailyReset(new Date("2026-10-31T19:00:00Z")), "2026-11-01T07:00:00.000Z");
  assert.equal(nextGeminiDailyReset(new Date("2026-11-01T09:30:00Z")), "2026-11-02T08:00:00.000Z");
});

test("ebook catalog evidence merges Google Books and Open Library without duplicate titles", () => {
  const merged = mergeBookCatalogEvidence([
    { query: "budgeting", results: [
      { title: "The Practical Budget", catalogSource: "Google Books", url: "https://books.example/1" },
      { title: "Money Basics", catalogSource: "Google Books", url: "https://books.example/2" }
    ] },
    { query: "personal finance", results: [
      { title: "The Practical Budget", catalogSource: "Open Library", url: "https://openlibrary.org/works/1" },
      { title: "Saving Made Simple", catalogSource: "Open Library", url: "https://openlibrary.org/works/2" }
    ] }
  ]);
  assert.equal(merged.length, 3);
  assert.deepEqual(merged.map(item => item.catalogSource), ["Google Books", "Google Books", "Open Library"]);
  assert.equal(merged[2].query, "personal finance");
});

test("rejection replacement respects emergency stop, paused automation, and Gemini configuration", () => {
  assert.equal(rejectionReplacementBlockReason({ emergency_stop: 1, automation_paused: 0 }, { provider: "gemini" }), "EMERGENCY_STOP_ACTIVE");
  assert.equal(rejectionReplacementBlockReason({ emergency_stop: 0, automation_paused: 1 }, { provider: "gemini" }), "AUTOMATION_PAUSED");
  assert.equal(rejectionReplacementBlockReason({ emergency_stop: 0, automation_paused: 0 }, null), "GEMINI_CREDENTIAL_MISSING");
  assert.equal(rejectionReplacementBlockReason({ emergency_stop: 0, automation_paused: 0 }, { provider: "gemini" }), null);
});

test("shared daily studio caps count approvals on the Saudi-local review date, not generated or rejected drafts", async () => {
  const calls = [];
  const env = { DB: { prepare(sql) { return { bind(...args) { this.args = args; return this; }, async all() {
    calls.push({ sql, args: this.args });
    if (sql.includes("review_decision='approved'")) return { results: [
      { studio: "product", total: 1 }, { studio: "shorts", total: 1 }
    ] };
    return { results: [{ studio: "shorts" }] };
  } }; } } };
  assert.equal(await nextSharedDailyStudio(env, "account-A", "2026-12-15", "product"), "product");
  assert.ok(calls[0].sql.includes("date(reviewed_at,'+3 hours')=?"));
  assert.deepEqual(calls[0].args, ["account-A", "2026-12-15"]);
  assert.ok(calls[1].sql.includes("status='ready_for_review'"));
  assert.deepEqual(calls[1].args, ["account-A"]);
});

test("shared daily studio sequence pauses when all remaining studios hit approved caps or have pending drafts", async () => {
  const env = { DB: { prepare(sql) { return { bind() { return this; }, async all() {
    if (sql.includes("review_decision='approved'")) return { results: [
      { studio: "product", total: 2 }, { studio: "shorts", total: 1 }
    ] };
    return { results: [{ studio: "book" }] };
  } }; } } };
  assert.equal(await nextSharedDailyStudio(env, "account-A", "2026-12-15", "product"), null);
});

test("health endpoint exposes status but no secret material", async () => {
  const response = await worker.fetch(new Request("https://agent.example/health"), {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
  assert.equal("apiKey" in body, false);
  assert.equal("token" in body, false);
});

test("health marks account backend ready only with a valid 32-byte encryption key", async () => {
  const invalid = await worker.fetch(new Request("https://agent.example/health"), {
    DB: {}, USER_CREDENTIALS_ENCRYPTION_KEY: "not-a-valid-key"
  });
  assert.equal((await invalid.json()).configured, false);
  const valid = await worker.fetch(new Request("https://agent.example/health"), {
    DB: {}, USER_CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString("base64")
  });
  const body = await valid.json();
  assert.equal(body.configured, true);
  assert.equal(body.legacyConfigured, false);
});

test("authenticated readiness endpoint reports per-account setup without exposing credentials", async () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const env = {
    USER_CREDENTIALS_ENCRYPTION_KEY: key,
    GEMINI_FREE_TIER_ONLY: "true",
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          first: async () => {
            if (sql.includes("FROM user_sessions")) return { id: "user-1", email: "owner@example.com" };
            if (sql.includes("FROM user_agent_settings")) return {
              automation_paused: 1, emergency_stop: 0, selected_provider: "gemini",
              fallback_provider: null, updated_at: "2026-12-08T00:00:00.000Z"
            };
            if (sql.includes("FROM user_migration_state")) return { migrated_at: "2026-12-08T00:00:00.000Z" };
            if (sql.includes("FROM agent_settings")) return { automation_paused: 1, emergency_stop: 0 };
            return null;
          },
          all: async () => ({ results: [{ provider: "gemini" }] })
        };
      }
    }
  };
  const response = await worker.fetch(new Request("https://agent.example/v2/readiness", {
    headers: { authorization: "Bearer test-session-token" }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.account.emailVerified, true);
  assert.equal(body.backend.encryptionKeyValid, true);
  assert.equal(body.provider.configured, true);
  assert.deepEqual(body.aiCostPolicy, { mode: "free_only", openaiApiEnabled: false, geminiFreeTierOnlyFlagSet: true, googleCloudBillingStatus: "not_verifiable_by_worker" });
  assert.equal(body.automation.paused, true);
  assert.equal(body.ownerMigration.completed, true);
  assert.equal(body.readyForGeneration, false);
  assert.equal("apiKey" in body, false);
  assert.equal("token" in body, false);
});

test("dashboard metrics are aggregated only for the authenticated account", async () => {
  const token = "dashboard-session-token";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const env = { DB: { prepare(sql) {
    return { bind(value) { assert.equal(value, sql.includes("FROM user_sessions") ? tokenHash : "dashboard-user"); return this; },
      first: async () => {
        if (sql.includes("FROM user_sessions")) return { id: "dashboard-user", email: "dash@example.com" };
        if (sql.includes("FROM user_sales_entries")) return { total: 7 };
        if (sql.includes("FROM user_jobs")) { assert.ok(sql.includes("COALESCE(review_decision,'' )") || sql.includes("COALESCE(review_decision,'')=''")); assert.ok(sql.includes("studio IN ('product','shorts','book')")); return { total: 2 }; }
        throw new Error("Unexpected first query: " + sql);
      },
      all: async () => ({ results: [{ studio: "book", total: 3 }, { studio: "product", total: 4 }, { studio: "shorts", total: 1 }] }) };
  } } };
  const response = await worker.fetch(new Request("https://agent.example/v2/dashboard", {
    headers: { authorization: "Bearer " + token }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.accountScoped, true);
  assert.equal(body.publishedBooks, 3);
  assert.equal(body.publishedProducts, 4);
  assert.equal(body.publishedVideos, 1);
  assert.equal(body.recordedSales, 7);
  assert.equal(body.awaitingReview, 2);
});

test("Research endpoint returns fresh account-session public trend signals without using Gemini", async () => {
  const originalFetch = globalThis.fetch;
  const token = "research-session-token";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  let feedCalls = 0;
  globalThis.fetch = async () => {
    feedCalls += 1;
    return new Response("<rss><channel><title>Daily Search Trends</title><item><title>Useful new topic</title></item></channel></rss>", {
      status: 200, headers: { "content-type": "application/rss+xml" }
    });
  };
  try {
    const env = { DB: { prepare(sql) {
      return { bind(value) { assert.equal(value, tokenHash); return this; },
        first: async () => sql.includes("FROM user_sessions") ? { id: "research-user", email: "research@example.com" } : null };
    } } };
    const response = await worker.fetch(new Request("https://agent.example/v2/research", {
      headers: { authorization: "Bearer " + token }
    }), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "live_signals");
    assert.equal(body.sourceCount, 5);
    assert.equal(body.ideas.length, 1);
    assert.equal(body.ideas[0].title, "Useful new topic");
    assert.match(body.ideas[0].signal, /not proof of buyer intent/);
    assert.equal(feedCalls, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("R2 scene assets are served only to the authenticated owning account", async () => {
  const token = "r2-owner-session";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const objectKey = "r2-user/" + "a".repeat(64) + ".jpg";
  let gets = 0;
  const env = {
    DB: { prepare(sql) {
      return { bind(value) { assert.equal(value, tokenHash); return this; },
        first: async () => sql.includes("FROM user_sessions") ? { id: "r2-user", email: "r2@example.com" } : null };
    } },
    SCENE_VISUALS_BUCKET: {
      async get(key) {
        gets++;
        assert.equal(key, objectKey);
        return {
          customMetadata: { ownerUserId: "r2-user" },
          writeHttpMetadata(headers) { headers.set("Content-Type", "image/jpeg"); },
          body: new Uint8Array([1, 2, 3])
        };
      }
    }
  };
  const path = "/v2/scene-visuals/assets/" + encodeURIComponent(objectKey);
  const response = await worker.fetch(new Request("https://agent.example" + path, {
    headers: { authorization: "Bearer " + token }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [1, 2, 3]);
  assert.equal(gets, 1);

  const crossAccount = await worker.fetch(new Request("https://agent.example" + path, {
    headers: { authorization: "Bearer " + token }
  }), {
    ...env,
    DB: { prepare(sql) {
      return { bind(value) { assert.equal(value, tokenHash); return this; },
        first: async () => sql.includes("FROM user_sessions") ? { id: "another-user", email: "other@example.com" } : null };
    } }
  });
  assert.equal(crossAccount.status, 404);
  assert.equal(gets, 1, "cross-account requests must be rejected before R2 access");
});

test("private jobs endpoint rejects requests without bearer token", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v1/jobs"), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
});

test("job creation endpoint rejects unauthenticated writes", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v1/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ studio: "shorts" })
  }), {});
  assert.equal(response.status, 401);
});

test("unknown routes fail closed", async () => {
  const response = await worker.fetch(new Request("https://agent.example/private"), {});
  assert.equal(response.status, 401);
});

// Regression coverage for the stricter deliverable contract used by the three active studios.
test("Short validator requires five scenes and a duration under 40 seconds", () => {
  const valid = {
    title: "A short fact", summary: "A short summary", hook: "An intriguing opening hook", description: "A short description", hashtags: ["#science", "#facts", "#shorts"],
    script: Array(85).fill("word").join(" "),
    scenes: Array.from({ length: 5 }, (_, i) => ({ seconds: 6, visualBrief: photoBrief(i), caption: "Caption " + i,
      voiceover: Array(17).fill("word").join(" ") }))
  };
  assert.equal(validateOutput("shorts", valid).title, "A short fact");
  assert.throws(() => validateOutput("shorts", { ...valid, scenes: valid.scenes.map((s, i) => ({ ...s, seconds: i === 4 ? 16 : 6 })) }), /SHORTS_OUTPUT_INCOMPLETE/);
});

test("Book validator rejects incomplete chapter bodies", () => {
  const body = Array(700).fill("original").join(" ");
  const valid = { title: "A practical guide", summary: "A guide summary", subtitle: "A practical subtitle", audience: "Adult learners", positioning: "A practical beginner-friendly guide.", description: "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.", keywords: ["learning", "practical guide", "skills"], sourceNotes: ["Verify all references"], chapters: Array.from({ length: 4 }, (_, i) => ({ title: "Chapter " + i, body: body + " section" + i })) };
  assert.equal(validateOutput("book", valid).chapters.length, 4);
  assert.throws(() => validateOutput("book", { ...valid, chapters: valid.chapters.map((chapter, i) => i === 0 ? { ...chapter, body: "Too short" } : chapter) }), /BOOK_OUTPUT_INCOMPLETE/);
});

test("Digital product validator requires two usable files in distinct formats", () => {
  const markdown = "# Shop Guide\n\n## Daily Workflow\n\nUse this guide to plan shop tasks, assign priorities, and record a clear next action for every important activity. Review the list each morning and update completed work before adding new tasks.\n\n## Weekly Review\n\nAt the end of the week, check unfinished work, identify blockers, and move only relevant tasks into the next planning period.\n";
  const csv = "date,task,priority,status,notes\n2026-01-01,Review stock,high,open,Check quantities and note items that need replenishment before the next order.\n2026-01-02,Update prices,medium,open,Compare current costs and record the reason for each price adjustment.\n2026-01-03,Plan display,low,open,Prepare a simple display checklist and assign one person to verify it.\n";
  const valid = {
    title: "Shop Toolkit", summary: "A practical shop toolkit.",
    customerProblem: "Small shop owners need a simple system to plan routine work and track important tasks.",
    audience: "Small independent shop owners",
    productPositioning: "A quick-start daily and weekly operating system for independent shop owners.",
    differentiation: "Combines a concise action workflow with a structured tracker so owners can move from planning to follow-through without complex software.",
    marketResearchSummary: "Public search suggestions were used to identify related shop workflow phrases. Search suggestions do not establish search volume or buyer intent, and competitor sales are not verified.",
    searchIntentKeywords: ["shop workflow template", "small shop task tracker", "daily shop checklist", "weekly shop planning"],
    instructions: "Open guide.md to plan daily and weekly tasks. Add each action to tracker.csv, assign a priority and date, then update its status. Review unfinished work at the end of each week.",
    listingDescription: "A practical shop toolkit for small independent shop owners. Includes a structured Markdown workflow guide and a CSV task tracker with date, task, priority, status and notes fields. Edit the files in any text editor or spreadsheet application.",
    keywords: ["shop", "tasks", "workflow"],
    qaChecklist: ["Check task dates", "Review priority labels", "Update task status", "Open the tracker in a spreadsheet"],
    files: [
      { name: "guide.md", mime: "text/markdown", content: markdown },
      { name: "tracker.csv", mime: "text/csv", content: csv }
    ]
  };
  assert.equal(validateOutput("product", valid).files.length, 2);
  assert.throws(() => validateOutput("product", { ...valid, files: valid.files.slice(0, 1) }), /PRODUCT_REQUIRES_TWO_DISTINCT_FORMATS/);
});

test("server control reports emergency stop state", async () => {
  const env = {
    APP_ACCESS_TOKEN: "unit-test-access-token",
    DB: { prepare() { return { first: async () => ({ automation_paused: 1, emergency_stop: 1, updated_at: "2026-12-07T00:00:00Z" }) }; } }
  };
  const response = await worker.fetch(new Request("https://agent.example/v1/control", {
    headers: { authorization: "Bearer unit-test-access-token" }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.automationPaused, true);
  assert.equal(body.emergencyStop, true);
});

test("manual generation is disabled in favor of the autonomous queue", async () => {
  const env = {
    APP_ACCESS_TOKEN: "unit-test-access-token",
    DB: { prepare() { return { first: async () => ({ emergency_stop: 1 }) }; } }
  };
  const response = await worker.fetch(new Request("https://agent.example/v1/jobs", {
    method: "POST",
    headers: { authorization: "Bearer unit-test-access-token", "content-type": "application/json" },
    body: JSON.stringify({ studio: "shorts" })
  }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "MANUAL_GENERATION_DISABLED_AUTONOMOUS_QUEUE_ONLY");
});

test("scheduler uses Saudi Arabia local time, not UTC", () => {
  assert.deepEqual(localClock(new Date("2026-12-07T03:00:00.000Z")), { date: "2026-12-07", hour: 6, minute: 0 });
  assert.deepEqual(localClock(new Date("2026-12-06T21:00:00.000Z")), { date: "2026-12-07", hour: 0, minute: 0 });
});


test("scheduled task is completed only when its generated job is ready for review", () => {
  assert.deepEqual(scheduledTaskResult({ status: "ready_for_review" }), { status: "completed", errorCode: null });
  assert.deepEqual(scheduledTaskResult({ status: "failed", errorCode: "PROVIDER_QUOTA_EXCEEDED" }), { status: "failed", errorCode: "PROVIDER_QUOTA_EXCEEDED" });
  assert.deepEqual(scheduledTaskResult(null), { status: "failed", errorCode: "GENERATION_DID_NOT_COMPLETE" });
});

test("midnight report remains pending when queued or running tasks remain", () => {
  const report = buildDailyReport("2026-12-07", [
    { status: "completed", total: 2 },
    { status: "running", total: 1 },
    { status: "queued", total: 3 },
    { status: "failed", total: 1 }
  ], "2026-12-08T00:00:00.000Z");
  assert.equal(report.status, "pending");
  assert.equal(report.pendingTaskCount, 4);
  assert.equal(report.completedAt, null);
});

test("midnight report completes only after all tasks are terminal", () => {
  const report = buildDailyReport("2026-12-07", [
    { status: "completed", total: 2 },
    { status: "failed", total: 1 }
  ], "2026-12-08T00:00:00.000Z");
  assert.equal(report.status, "completed");
  assert.equal(report.pendingTaskCount, 0);
  assert.equal(report.completedAt, "2026-12-08T00:00:00.000Z");
});


test("new account endpoints fail closed without a valid session", async () => {
  const me = await worker.fetch(new Request("https://agent.example/v1/auth/me"), {});
  assert.equal(me.status, 401);
  assert.deepEqual(await me.json(), { error: "UNAUTHORIZED" });

  const providers = await worker.fetch(new Request("https://agent.example/v1/providers"), {});
  assert.equal(providers.status, 401);
  assert.deepEqual(await providers.json(), { error: "UNAUTHORIZED", diagnostic: "MISSING_BEARER_TOKEN" });
});

test("legacy email registration validation is disabled", async () => {
  let touched = false;
  const response = await worker.fetch(new Request("https://agent.example/v1/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email", password: "short" })
  }), { DB: { prepare() { touched = true; throw new Error("DB should not be queried"); } } });
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "EMAIL_PASSWORD_LOGIN_DISABLED_USE_PASSPHRASE");
  assert.equal(touched, false);
});

test("provider key routes do not accept unauthenticated writes", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v1/providers", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "gemini", apiKey: "a-long-placeholder-api-key-value" })
  }), {});
  assert.equal(response.status, 401);
});


test("v2 job listing is scoped to the authenticated user", async () => {
  const calls = [];
  const env = { DB: {
    prepare(sql) {
      calls.push(sql);
      return {
        bind(...values) {
          if (sql.includes("FROM user_sessions")) {
            assert.equal(values.length, 2);
            return { first: async () => ({ id: "user-A", email: "a@example.com" }) };
          }
          if (sql.includes("FROM user_jobs")) {
            assert.match(sql, /WHERE user_id=\?/);
            assert.deepEqual(values, ["user-A"]);
            return { all: async () => ({ results: [{ id: "job-A", studio: "product", status: "ready_for_review", title: "Approved product", summary: "A summary", reviewDecision: "approved", errorCode: null, createdAt: "now", updatedAt: "now" }] }) };
          }
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs?summary=1", {
    headers: { authorization: "Bearer session-token-A" }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.jobs.length, 1);
  assert.equal(body.jobs[0].id, "job-A");
  assert.equal(body.jobs[0].reviewDecision, "approved");
  assert.ok(calls.some(sql => sql.includes("published.status")));
  assert.ok(calls.some(sql => sql.includes("review_decision AS reviewDecision")));
  assert.ok(calls.some(sql => sql.includes("user_sessions")));
});

test("v2 job detail cannot read another user's job", async () => {
  const env = { DB: {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "user-B", email: "b@example.com" }) };
          if (sql.includes("FROM user_jobs")) {
            assert.match(sql, /WHERE id=\? AND user_id=\?/);
            assert.deepEqual(values, ["job-owned-by-A", "user-B"]);
            return { first: async () => null };
          }
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs/job-owned-by-A", {
    headers: { authorization: "Bearer session-token-B" }
  }), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
});

test("v2 single-draft deletion is account-scoped and protects publishing-linked jobs", async () => {
  const token = "session-token-delete-A";
  const calls = [];
  const env = { DB: {
    prepare(sql) {
      return {
        bind(...values) {
          calls.push({ sql, values });
          if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "user-A", email: "a@example.com" }) };
          if (sql.includes("SELECT id,studio,status,review_decision FROM user_jobs")) {
            assert.deepEqual(values, ["a1b2c3d4-e5f6-7890-abcd-ef1234567890", "user-A"]);
            return { first: async () => ({ id: values[0], studio: "product", status: "ready_for_review", review_decision: null }) };
          }
          if (sql.startsWith("DELETE FROM user_jobs")) {
            assert.match(sql, /user_id=\?/);
            assert.match(sql, /NOT EXISTS \(SELECT 1 FROM user_publish_jobs/);
            assert.match(sql, /NOT EXISTS \(SELECT 1 FROM user_gumroad_drafts/);
            assert.deepEqual(values, ["a1b2c3d4-e5f6-7890-abcd-ef1234567890", "user-A"]);
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          if (sql.includes("INSERT INTO user_audit_log")) return { run: async () => ({ meta: { changes: 1 } }) };
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs/a1b2c3d4-e5f6-7890-abcd-ef1234567890", {
    method: "DELETE", headers: { authorization: "Bearer " + token }
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, deleted: true, jobId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890", publishingAuthorized: false
  });
  assert.equal(calls.filter(call => call.sql.startsWith("DELETE FROM user_jobs")).length, 1);
});

test("v2 single-draft deletion refuses records linked to publishing", async () => {
  const env = { DB: {
    prepare(sql) {
      return {
        bind() {
          if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "user-A", email: "a@example.com" }) };
          if (sql.includes("SELECT id,studio,status,review_decision FROM user_jobs")) {
            return { first: async () => ({ id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890", studio: "product", status: "ready_for_review", review_decision: "approved" }) };
          }
          if (sql.startsWith("DELETE FROM user_jobs")) return { run: async () => ({ meta: { changes: 0 } }) };
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs/a1b2c3d4-e5f6-7890-abcd-ef1234567890", {
    method: "DELETE", headers: { authorization: "Bearer session-token-delete-A" }
  }), env);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "JOB_PROTECTED_OR_ALREADY_CHANGED" });
});

test("v2 APIs reject requests without an account session", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v2/control"), {});
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "UNAUTHORIZED", diagnostic: "MISSING_BEARER_TOKEN" });
});


test("book opportunities are scheduled on a three-day cadence", () => {
  assert.equal(isBookPublishingDay("2026-12-09"), true);
  assert.equal(isBookPublishingDay("2026-12-10"), false);
  assert.equal(isBookPublishingDay("2026-12-12"), true);
});

test("remaining daily capacity counts only tasks created for the current local day", async () => {
  const sqlStatements = [];
  const env = { DB: {
    prepare(sql) {
      sqlStatements.push(sql);
      return {
        bind() {
          return {
            run: async () => ({ meta: { changes: 0 } }),
            first: async () => sql.includes("jobs_created") ? ({ jobs_created: 2 }) : ({ total: 3 })
          };
        }
      };
    }
  } };
  const slots = await remainingUserDailySlots(env, "user-1");
  assert.equal(slots, Math.max(0, 20 - 2 - 3));
  const pending = sqlStatements.find(sql => sql.includes("COUNT(*) AS total"));
  assert.ok(pending.includes("local_date=?"));
});

test("user scheduler uses one global queue and rotates by least recently started account", async () => {
  const sqlStatements = [];
  const env = { DB: {
    prepare(sql) {
      sqlStatements.push(sql);
      const statement = {
        bind() { return statement; },
        first: async () => null,
        run: async () => ({ meta: { changes: 0 } }),
        all: async () => ({ results: [] })
      };
      return statement;
    }
  } };
  const result = await processNextUserScheduledTask(env);
  assert.deepEqual(result, { status: "idle" });
  const claim = sqlStatements.find(sql => sql.includes("RETURNING id,user_id,studio,topic"));
  assert.ok(claim.includes("MAX(previous.started_at)"));
  assert.ok(claim.includes("CASE WHEN task.local_date=? AND task.studio='shorts' THEN 0 ELSE 1 END"));
  assert.ok(claim.includes("CASE task.studio WHEN 'product' THEN 1 WHEN 'shorts' THEN 2 WHEN 'book' THEN 3"));
  assert.ok(claim.includes("json_extract(paused.plan_json,'$.quotaPaused')=1"));
  assert.ok(claim.includes("task.local_date=? AND json_extract(paused.plan_json,'$.quotaPaused')=1"));
  assert.ok(claim.includes("task.local_date<=?"));
  assert.ok(claim.includes("task.studio WHEN 'product' THEN 1 WHEN 'shorts' THEN 2 WHEN 'book' THEN 3"));
  assert.ok(claim.includes("limits.jobs_created"));
  assert.ok(claim.includes("NOT EXISTS(SELECT 1 FROM scheduled_tasks WHERE status='running')"));
});


test("owner migration requires its private token and copies legacy data additively", async () => {
  const batched = [];
  const env = {
    OWNER_MIGRATION_TOKEN: "owner-migration-test-token-with-32-plus-chars",
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "owner-1", email: "owner@example.com" }) };
            if (sql.includes("FROM provider_credentials")) return { first: async () => ({ user_id: "owner-1" }) };
            return { sql, values };
          }
        };
      },
      async batch(statements) {
        batched.push(...statements);
        return statements.map(() => ({ meta: { changes: 1 } }));
      }
    }
  };
  const denied = await worker.fetch(new Request("https://agent.example/v2/owner-migration", {
    method: "POST",
    headers: { authorization: "Bearer owner-session", "x-owner-migration-token": "wrong-token" }
  }), env);
  assert.equal(denied.status, 403);

  const response = await worker.fetch(new Request("https://agent.example/v2/owner-migration", {
    method: "POST",
    headers: { authorization: "Bearer owner-session", "x-owner-migration-token": env.OWNER_MIGRATION_TOKEN }
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.legacyDataPreserved, true);
  assert.equal(batched.length, 8);
  assert.ok(batched.some(statement => statement.sql.includes("legacy_id")));
});


test("passphrase login and provider tests are rate limited", async () => {
  const rateLimitDb = { prepare(sql) {
    if (sql.includes("FROM user_sessions")) return { bind() {
      return { first: async () => ({ id: "user-1", email: "internal@accounts.myearning.invalid" }) };
    } };
    assert.ok(sql.includes("auth_rate_limits"));
    return { bind() { return { first: async () => ({ attempts: 99 }) }; } };
  } };
  const login = await worker.fetch(new Request("https://agent.example/v1/auth/passphrase/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ passphrase: "p".repeat(32) })
  }), { DB: rateLimitDb });
  assert.equal(login.status, 429);

  const providerTest = await worker.fetch(new Request("https://agent.example/v1/providers/test", {
    method: "POST",
    headers: { authorization: "Bearer session-token", "content-type": "application/json" },
    body: "{}"
  }), { DB: rateLimitDb });
  assert.equal(providerTest.status, 429);
});


test("owner migration preserves an existing OpenAI key but does not report zero-cost generation as configured", async () => {
  const env = {
    OWNER_MIGRATION_TOKEN: "owner-migration-test-token-with-32-plus-chars",
    DB: {
      prepare(sql) {
        return { bind() {
          if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "owner-2", email: "owner2@example.com" }) };
          if (sql.includes("provider='gemini'")) return { first: async () => null };
          if (sql.includes("FROM provider_credentials")) return { first: async () => ({ provider: "openai" }) };
          return {};
        } };
      },
      async batch(statements) { return statements.map(() => ({ meta: { changes: 1 } })); }
    }
  };
  const response = await worker.fetch(new Request("https://agent.example/v2/owner-migration", {
    method: "POST",
    headers: { authorization: "Bearer owner-session", "x-owner-migration-token": env.OWNER_MIGRATION_TOKEN }
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).providerConfigured, false);
});


test("book planner selects at most one book while product count follows remaining demand slots", () => {
  assert.equal(maxDemandCandidates("book", 20), 1);
  assert.equal(maxDemandCandidates("book", 0), 0);
  assert.equal(maxDemandCandidates("product", 20), 2);
  assert.equal(maxDemandCandidates("product", 3), 2);
});


test("sales ledger records actual entries with per-account isolation and duplicate import protection", async () => {
  const inserted = [];
  const audit = [];
  const env = { DB: {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "sales-user-A", email: "a@example.com" }) };
          if (sql.includes("INSERT OR IGNORE INTO user_sales_entries")) return { run: async () => { inserted.push({ sql, values }); return { meta: { changes: 1 } }; } };
          if (sql.includes("INSERT INTO user_audit_log")) return { run: async () => { audit.push(values); return { meta: { changes: 1 } }; } };
          if (sql.includes("FROM user_sales_entries")) {
            assert.match(sql, /WHERE user_id=\?/);
            assert.deepEqual(values, ["sales-user-A"]);
            return { all: async () => ({ results: [
              { id: "s1", entryType: "sale", amountMinor: 12500, currency: "USD", channel: "marketplace", source: "imported" },
              { id: "r1", entryType: "refund", amountMinor: 2500, currency: "USD", channel: "marketplace", source: "imported" }
            ] }) };
          }
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/sales", {
    method: "POST",
    headers: { authorization: "Bearer session-A", "content-type": "application/json" },
    body: JSON.stringify({ entryType: "sale", amountMinor: 12500, currency: "USD", channel: "marketplace", source: "imported", externalRef: "order-123", occurredAt: "2026-12-09T00:00:00Z" })
  }), env);
  assert.equal(response.status, 201);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].values[1], "sales-user-A");
  assert.equal(audit.length, 1);

  const summary = await worker.fetch(new Request("https://agent.example/v2/sales", {
    headers: { authorization: "Bearer session-A" }
  }), env);
  const body = await summary.json();
  assert.equal(summary.status, 200);
  assert.deepEqual(body.totals, [{ currency: "USD", salesMinor: 12500, refundsMinor: 2500, feesMinor: 0, expensesMinor: 0, netMinor: 10000 }]);
  assert.equal(body.actualOnly, true);
});

test("sales ledger rejects malformed amounts, currencies and imported entries without external references", async () => {
  const env = { DB: { prepare(sql) { return { bind() {
    if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "sales-user-A", email: "a@example.com" }) };
    throw new Error("Invalid entry must not write to DB: " + sql);
  } }; } } };
  for (const entry of [
    { entryType: "sale", amountMinor: -1, currency: "USD", channel: "store", occurredAt: "2026-12-09" },
    { entryType: "sale", amountMinor: 100, currency: "US", channel: "store", occurredAt: "2026-12-09" },
    { entryType: "sale", amountMinor: 100, currency: "USD", channel: "store", source: "imported", occurredAt: "2026-12-09" }
  ]) {
    const response = await worker.fetch(new Request("https://agent.example/v2/sales", {
      method: "POST", headers: { authorization: "Bearer session-A", "content-type": "application/json" }, body: JSON.stringify(entry)
    }), env);
    assert.equal(response.status, 400);
  }
});


test("shared content registry blocks exact duplicates across separate accounts", async () => {
  const stored = [];
  const env = { DB: { prepare(sql) {
    return { first: async () => sql.includes("global_content_registry_state") ? ({ value: "done" }) : null, bind(...values) {
      if (sql.includes("global_content_registry_state")) return { first: async () => ({ value: "done" }) };
      if (sql.includes("SELECT fingerprint,title_signature")) return { all: async () => ({ results: stored }) };
      if (sql.includes("INSERT OR IGNORE INTO global_content_fingerprints")) return { run: async () => {
        if (stored.some(row => row.fingerprint === values[0])) return { meta: { changes: 0 } };
        stored.push({ fingerprint: values[0], studio: values[1], user_id: values[2],
          title_signature: values[3], topic_hash: values[4], content_signature: values[5] });
        return { meta: { changes: 1 } };
      } };
      throw new Error("Unexpected duplicate registry SQL: " + sql);
    } };
  } } };
  const draft = { title: "Why the Moon Looks Larger Near the Horizon", summary: "An original science explanation",
    topic: "Moon horizon illusion", hook: "A surprising visual effect",
    script: Array.from({length: 90}, (_, i) => "science explanation visual perception horizon observation detail " + i).join(" "),
    scenes: Array.from({length: 5}, (_, i) => ({ caption: "Scene " + i, voiceover: "Narration " + i, visualBrief: photoBrief(i) })) };
  const first = await reserveUniqueContent(env, "shorts", draft, "friend-A");
  const second = await reserveUniqueContent(env, "shorts", draft, "friend-B");
  assert.equal(first.unique, true);
  assert.equal(second.unique, false);
  assert.equal(second.reason, "exact_match");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].user_id, "friend-A");
  assert.equal("script" in stored[0], false);
});

test("shared content registry rejects substantially similar scripts even with a different title", async () => {
  const stored = [];
  const env = { DB: { prepare(sql) {
    return { first: async () => sql.includes("global_content_registry_state") ? ({ value: "done" }) : null, bind(...values) {
      if (sql.includes("global_content_registry_state")) return { first: async () => ({ value: "done" }) };
      if (sql.includes("SELECT fingerprint,title_signature")) return { all: async () => ({ results: stored }) };
      if (sql.includes("INSERT OR IGNORE INTO global_content_fingerprints")) return { run: async () => {
        stored.push({ fingerprint: values[0], studio: values[1], user_id: values[2],
          title_signature: values[3], topic_hash: values[4], content_signature: values[5] });
        return { meta: { changes: 1 } };
      } };
      throw new Error("Unexpected duplicate registry SQL: " + sql);
    } };
  } } };
  const script = Array.from({length: 100}, (_, i) => "distinctive educational narrative explains a fascinating scientific principle through a clear practical example number " + i).join(" ");
  const first = { title: "A Different Science Story", summary: "A short explanation", topic: "Topic Alpha", script,
    scenes: Array.from({length: 5}, (_, i) => ({caption:"Caption "+i,voiceover:"Voice "+i,visualBrief: photoBrief(i)})) };
  const second = { ...first, title: "A Completely New Headline", topic: "Topic Beta" };
  assert.equal((await reserveUniqueContent(env, "shorts", first, "friend-A")).unique, true);
  const duplicate = await reserveUniqueContent(env, "shorts", second, "friend-C");
  assert.equal(duplicate.unique, false);
  assert.equal(duplicate.reason, "similar_content");
});


test("shared content registry allows a genuinely new draft on an already-used topic", async () => {
  const stored = [];
  const env = { DB: { prepare(sql) {
    return { first: async () => sql.includes("global_content_registry_state") ? ({ value: "done" }) : null, bind(...values) {
      if (sql.includes("global_content_registry_state")) return { first: async () => ({ value: "done" }) };
      if (sql.includes("SELECT fingerprint,title_signature")) return { all: async () => ({ results: stored }) };
      if (sql.includes("INSERT OR IGNORE INTO global_content_fingerprints")) return { run: async () => {
        stored.push({ fingerprint: values[0], studio: values[1], user_id: values[2],
          title_signature: values[3], topic_hash: values[4], content_signature: values[5] });
        return { meta: { changes: 1 } };
      } };
      throw new Error("Unexpected duplicate registry SQL: " + sql);
    } };
  } } };
  const first = {
    title: "A Practical Guide to Solar Energy at Home",
    summary: "An original guide to household solar planning.",
    topic: "solar energy",
    script: Array.from({length: 90}, (_, i) => "panel installation roof orientation battery sizing household electricity savings example " + i).join(" "),
    scenes: Array.from({length: 5}, (_, i) => ({ caption: "Solar scene " + i, voiceover: "Solar narration " + i, visualBrief: photoBrief(i) }))
  };
  const second = {
    title: "How Solar Farms Store Energy for the Grid",
    summary: "A separate explanation of grid-scale storage.",
    topic: "solar energy",
    script: Array.from({length: 90}, (_, i) => "utility scale grid balancing pumped hydro thermal storage transmission renewable electricity system " + i).join(" "),
    scenes: Array.from({length: 5}, (_, i) => ({ caption: "Grid scene " + i, voiceover: "Grid narration " + i, visualBrief: photoBrief(i) }))
  };
  assert.equal((await reserveUniqueContent(env, "shorts", first, "friend-A")).unique, true);
  const secondResult = await reserveUniqueContent(env, "shorts", second, "friend-B");
  assert.equal(secondResult.unique, true);
  assert.equal(stored.length, 2);
});

test("legacy email registration and login routes are retired in favor of passphrases", async () => {
  for (const [path, body] of [
    ["/v1/auth/register", { email: "friend@example.com", password: "a-very-long-test-password" }],
    ["/v1/auth/login", { email: "owner@example.com", password: "a-very-long-test-password" }]
  ]) {
    const response = await worker.fetch(new Request("https://agent.example" + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    }), { DB: {} });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, "EMAIL_PASSWORD_LOGIN_DISABLED_USE_PASSPHRASE");
  }
});

test("historical drafts are backfilled with content shingles before new generation", async () => {
  const stored = [];
  const historicalOutput = {
    title: "An Older Science Short", summary: "Science explanation", topic: "Older topic",
    script: Array.from({length: 100}, (_, i) => "recognizable educational narration explains the same natural science concept with detailed practical examples " + i).join(" "),
    scenes: Array.from({length: 5}, (_, i) => ({caption:"Old caption "+i,voiceover:"Old narration "+i,visualBrief: photoBrief(i)}))
  };
  let seeded = false;
  const env = { DB: { prepare(sql) {
    return { first: async () => sql.includes("global_content_registry_state") && seeded ? ({ value: "done" }) : null,
      all: async () => {
        if (sql.includes("SELECT studio,user_id,artifact_json")) return { results: [{
          studio: "shorts", user_id: "owner-id",
          artifact_json: JSON.stringify({ generatedAt: "2026-12-08T00:00:00Z", output: historicalOutput })
        }] };
        if (sql.includes("SELECT fingerprint,title_signature")) return { results: stored };
        throw new Error("Unexpected historical backfill query: " + sql);
      },
      bind(...values) {
        if (sql.includes("SELECT fingerprint,title_signature")) return { all: async () => ({ results: stored }) };
        if (sql.includes("INSERT OR IGNORE INTO global_content_fingerprints")) return { run: async () => {
          stored.push({ fingerprint: values[0], studio: values[1], user_id: values[2],
            title_signature: values[3], topic_hash: values[4], content_signature: values[5] });
          return { meta: { changes: 1 } };
        } };
        if (sql.includes("global_content_registry_state")) return { run: async () => { seeded = true; return { meta: { changes: 1 } }; } };
        throw new Error("Unexpected historical backfill write: " + sql);
      }
    };
  } } };
  const candidate = { ...historicalOutput, title: "A New Headline", topic: "A new angle" };
  const result = await reserveUniqueContent(env, "shorts", candidate, "owner-id");
  assert.equal(stored.length, 1);
  assert.ok(JSON.parse(stored[0].content_signature).length > 0);
  assert.equal(result.unique, false);
  assert.equal(result.reason, "similar_content");
});


test("legacy queued sequence tasks normalize by content type and current tasks retain their new positions", () => {
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_STEP:0" }), 0);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_STEP:1" }), 0);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_STEP:2" }), 1);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_STEP:3:LONG_VIDEO" }), 2);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_V2_STEP:0" }), 0);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_V2_STEP:1" }), 1);
  assert.equal(sequencePositionForTask({ reason: "SEQUENCE_V2_STEP:2:LONG_VIDEO" }), 2);
  assert.equal(sequencePositionForTask({ reason: "Shared continuous sequence" }), null);
  assert.equal(isSequenceLongVideoTask({ reason: "SEQUENCE_STEP:3:LONG_VIDEO" }), true);
  assert.equal(isSequenceLongVideoTask({ reason: "SEQUENCE_V2_STEP:2:LONG_VIDEO" }), true);
});
test("transient provider 5xx errors retry without being treated as free-quota exhaustion", () => {
  assert.equal(isTransientProviderError("PROVIDER_REQUEST_FAILED_503"), true);
  assert.equal(isTransientProviderError("PROVIDER_REQUEST_FAILED_500"), true);
  assert.equal(isTransientProviderError("PROVIDER_REQUEST_FAILED_599"), true);
  assert.equal(isTransientProviderError("PROVIDER_REQUEST_FAILED_429"), false);
  assert.equal(isTransientProviderError("PROVIDER_AUTH_FAILED"), false);
  assert.equal(shouldWaitForQuotaReset({ error_code: "PROVIDER_REQUEST_FAILED_503", local_date: "2026-12-15" }, "2026-12-15"), false);
});
test("quota-paused sequence task waits until the next Saudi local date before retry", () => {
  const task = { error_code: "WAITING_FOR_FREE_QUOTA", local_date: "2026-12-15" };
  assert.equal(shouldWaitForQuotaReset(task, "2026-12-15"), true);
  assert.equal(shouldWaitForQuotaReset(task, "2026-12-16"), false);
  assert.equal(shouldWaitForQuotaReset({ ...task, error_code: "OTHER_ERROR" }, "2026-12-15"), false);
});
test("account batch keeps one user for three successful main-sequence tasks", () => {
  let state = { batchUserId: null, completedCount: 0 };
  for (let count = 1; count <= 2; count++) {
    state = nextAccountBatchState(state.batchUserId, state.completedCount, "account-A");
    assert.deepEqual(state, { batchUserId: "account-A", completedCount: count });
  }
  state = nextAccountBatchState(state.batchUserId, state.completedCount, "account-A");
  assert.deepEqual(state, { batchUserId: null, completedCount: 0 });
});

test("replacement account starts a fresh three-success batch instead of inheriting another account's count", () => {
  assert.deepEqual(nextAccountBatchState("account-A", 2, "account-B"), {
    batchUserId: "account-B", completedCount: 1
  });
  assert.deepEqual(nextAccountBatchState(null, 0, "account-B"), {
    batchUserId: "account-B", completedCount: 1
  });
});

test("monthly eBook tasks do not consume or reset the main account batch", () => {
  assert.deepEqual(nextAccountBatchState("account-B", 2, "account-A", true), {
    batchUserId: "account-B", completedCount: 2
  });
});

test("main automation sequence is one Product, one Short, then one long video", () => {
  assert.deepEqual(SEQUENCE_STEPS, ["product", "shorts", "long"]);
  assert.deepEqual([0, 1, 2].map(sequenceStudioAt), ["product", "shorts", "shorts"]);
  assert.equal(sequenceStudioAt(3), "product");
});
test("continuous shared sequence cycles product, shorts, and book without quota caps", async () => {
  assert.deepEqual(
    [nextStudioInSequence("product"), nextStudioInSequence("shorts"), nextStudioInSequence("book")],
    ["shorts", "book", "product"]
  );
  assert.equal(nextAvailableStudio("product"), "product");
  assert.equal(nextAvailableStudio("shorts"), "shorts");
  assert.equal(nextAvailableStudio("book"), "book");
  assert.equal(nextAvailableStudio("unknown"), "product");
});

test("per-account 24-hour generation caps distinguish Shorts from long videos", async () => {
  const calls = [];
  const env = { DB: { prepare(sql) { return { bind(...args) { this.args = args; return this; }, async all() {
    calls.push({ sql, args: this.args });
    return { results: [{ category: "product", total: 1 }, { category: "shorts", total: 1 }, { category: "long", total: 1 }] };
  } }; } } };
  assert.equal(await nextSharedDailySequencePosition(env, "account-A", 0), null);
  assert.equal(calls[0].args[0], "account-A");
  assert.ok(calls[0].sql.includes("'-24 hours'"));
  assert.ok(calls[0].sql.includes("job.created_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-24 hours')"));
  assert.ok(!calls[0].sql.includes("job.status='ready_for_review'"));
  assert.ok(calls[0].sql.includes("task.reason LIKE '%LONG_VIDEO%'"));
});

test("per-account sequence allows only one Product, one Short, and one long video per rolling 24 hours", async () => {
  const cases = [
    [{}, 0, 0],
    [{ product: 1 }, 0, 1],
    [{ product: 1, shorts: 1 }, 0, 2],
    [{ product: 1, shorts: 1, long: 1 }, 0, null],
    [{ product: 1 }, 1, 1],
    [{ product: 1, shorts: 1 }, 2, 2]
  ];
  for (const [counts, start, expected] of cases) {
    const env = { DB: { prepare() { return { bind() { return this; }, async all() {
      return { results: Object.entries(counts).map(([category, total]) => ({ category, total })) };
    } }; } } };
    assert.equal(await nextSharedDailySequencePosition(env, "account-A", start), expected);
  }
});


function makeVerifiedProductZip(entries) {
  const crc32 = data => {
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const local = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const filename = Buffer.from(name), crc = crc32(data), header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(filename.length, 28);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, filename);
    offset += header.length + filename.length + data.length;
  }
  const directoryBytes = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directoryBytes, end]);
}

const verifiedCover = () => { const bytes = Buffer.alloc(1200, 7); bytes[0] = 0xff; bytes[1] = 0xd8; bytes[1198] = 0xff; bytes[1199] = 0xd9; return bytes; };

test("authenticated product export verification binds the uploaded ZIP to the owner's artifact manifest", async () => {
  const token = "product-export-test-session";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const jobId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const artifact = {
    studio: "product",
    output: { files: [{ name: "guide.md" }, { name: "tracker.csv" }] },
    qualityChecks: [{ check: "final_deliverable_export", passed: false }]
  };
  const zip = makeVerifiedProductZip([
    ["product/cover.jpg", verifiedCover()],
    ["product/guide.md", Buffer.from("# Guide\n\n".padEnd(180, "g"))],
    ["product/tracker.csv", Buffer.from("date,value\n".padEnd(180, "t"))],
    ["README.md", Buffer.from("# Toolkit\n\nCustomer instructions and listing information.\n".padEnd(100, "r"))]
  ]);
  let savedArtifact = null, savedQa = null, auditWritten = false;
  const env = { DB: { prepare(sql) {
    return {
      bind(...values) {
        return {
          first: async () => {
            if (sql.includes("FROM user_sessions s JOIN users u")) {
              assert.equal(values[0], tokenHash);
              return { id: "owner-user", email: "owner@example.com" };
            }
            if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) {
              assert.deepEqual(values, [jobId, "owner-user"]);
              return { id: jobId, studio: "product", status: "ready_for_review",
                artifact_json: JSON.stringify(artifact), qa_json: "[]" };
            }
            return null;
          },
          run: async () => {
            if (sql.startsWith("UPDATE user_jobs SET artifact_json")) {
              savedArtifact = JSON.parse(values[0]);
              savedQa = JSON.parse(values[1]);
            } else if (sql.includes("INSERT INTO user_audit_log")) {
              auditWritten = true;
            }
            return { meta: { changes: 1 } };
          }
        };
      }
    };
  } } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs/" + jobId + "/export-verification", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/zip" },
    body: zip
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.verified, true);
  assert.equal(body.exportVerification.sha256, createHash("sha256").update(zip).digest("hex"));
  assert.equal(body.exportVerification.bytes, zip.length);
  assert.deepEqual(body.exportVerification.entries, ["README.md", "product/cover.jpg", "product/guide.md", "product/tracker.csv"]);
  assert.equal(savedArtifact.exportVerification.sha256, body.exportVerification.sha256);
  assert.equal(savedQa[0].passed, true);
  assert.equal(auditWritten, true);
});


test("product export manifest includes the Android-generated budget workbook", async () => {
  const token = "budget-product-export-test-session";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const jobId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
  const artifact = {
    studio: "product",
    output: {
      title: "Monthly Budget Planner",
      customerProblem: "A clear budget system for monthly spending.",
      listingDescription: "A practical budgeting toolkit.",
      files: [{ name: "guide.md" }, { name: "tracker.csv" }]
    },
    qualityChecks: [{ check: "final_deliverable_export", passed: false }]
  };
  const zip = makeVerifiedProductZip([
    ["product/cover.jpg", verifiedCover()],
    ["product/guide.md", Buffer.from("# Guide\\n\\n".padEnd(180, "g"))],
    ["product/tracker.csv", Buffer.from("date,value\\n".padEnd(180, "t"))],
    ["product/Zero-Friction-Budget-Workbook.xlsx", Buffer.from("PK".padEnd(6000, "x"))],
    ["README.md", Buffer.from("# Budget Planner\\n\\nCustomer instructions and listing information.\\n".padEnd(100, "r"))]
  ]);
  let savedArtifact = null;
  const env = { DB: { prepare(sql) {
    return { bind(...values) {
      return {
        first: async () => {
          if (sql.includes("FROM user_sessions s JOIN users u")) return { id: "owner-user", email: "owner@example.com" };
          if (sql.includes("FROM user_jobs WHERE id=? AND user_id=?")) return {
            id: jobId, studio: "product", status: "ready_for_review",
            artifact_json: JSON.stringify(artifact), qa_json: "[]"
          };
          return null;
        },
        run: async () => {
          if (sql.startsWith("UPDATE user_jobs SET artifact_json")) savedArtifact = JSON.parse(values[0]);
          return { meta: { changes: 1 } };
        }
      };
    }};
  } } };
  const response = await worker.fetch(new Request("https://agent.example/v2/jobs/" + jobId + "/export-verification", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/zip" },
    body: zip
  }), env);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.verified, true);
  assert.ok(savedArtifact.exportVerification.entries.includes("product/Zero-Friction-Budget-Workbook.xlsx"));
});

test("Cron runs the shared continuous studio sequence without a local-time window", async () => {
  const sqlStatements = [];
  const waits = [];
  const env = { GEMINI_FREE_TIER_ONLY: "true", DB: {
    prepare(sql) {
      sqlStatements.push(sql);
      return {
        bind() { return this; },
        first: async () => null,
        run: async () => ({ meta: { changes: 0 } }),
        all: async () => ({ results: [] })
      };
    }
  } };
  await worker.scheduled({}, env, { waitUntil(promise) { waits.push(promise); } });
  await Promise.all(waits);
  assert.ok(sqlStatements.some(sql => sql.includes("shared_automation_state")));
  assert.ok(!sqlStatements.some(sql => sql.includes("SELECT settings.user_id FROM user_agent_settings settings")));
  assert.ok(!sqlStatements.some(sql => sql.includes("FROM daily_runs WHERE local_date")));
  const sequence = await runSharedSequence({ DB: env.DB });
  assert.deepEqual(sequence, { status: "not_configured", reason: "SHARED_AUTOMATION_MIGRATION_REQUIRED" });
});

test("Shorts preferences GET and PUT are private to the authenticated account", async () => {
  const token = "shorts-preferences-session-token";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const writes = [];
  const env = { DB: {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.includes("FROM user_sessions")) {
            assert.equal(values[0], tokenHash);
            return { first: async () => ({ id: "user-A", email: "a@example.com" }) };
          }
          if (sql.includes("FROM user_shorts_preferences")) {
            assert.deepEqual(values, ["user-A"]);
            return { first: async () => null };
          }
          if (sql.includes("INSERT INTO user_shorts_preferences") || sql.includes("INSERT INTO user_youtube_video_preferences")) {
            writes.push({ sql, values });
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          if (sql.includes("INSERT INTO user_audit_log")) {
            assert.equal(values[0], "user-A");
            return { run: async () => ({ meta: { changes: 1 } }) };
          }
          throw new Error("Unexpected SQL: " + sql);
        }
      };
    }
  } };
  const get = await worker.fetch(new Request("https://agent.example/v2/shorts/preferences", {
    headers: { authorization: "Bearer " + token }
  }), env);
  assert.equal(get.status, 200);
  const defaults = await get.json();
  assert.equal(defaults.saved, false);
  assert.equal(defaults.preferences.durationSeconds, 30);
  assert.equal(defaults.preferences.language, "English");
  assert.equal(defaults.preferences.videoMode, "shorts");
  assert.equal(defaults.preferences.longDurationMinutes, 7);

  const put = await worker.fetch(new Request("https://agent.example/v2/shorts/preferences", {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ durationSeconds: 22, categoryDescription: "Hindi history mysteries explained clearly", language: "Hindi", videoMode: "long", longDurationMinutes: 8 })
  }), env);
  assert.equal(put.status, 200);
  const saved = await put.json();
  assert.equal(saved.saved, true);
  assert.equal(saved.preferences.durationSeconds, 22);
  assert.equal(saved.preferences.language, "Hindi");
  assert.equal(saved.preferences.videoMode, "long");
  assert.equal(saved.preferences.longDurationMinutes, 7);
  assert.equal(writes.length, 2);
  const shortsWrite = writes.find(item => item.sql.includes("user_shorts_preferences"));
  const modeWrite = writes.find(item => item.sql.includes("user_youtube_video_preferences"));
  assert.equal(shortsWrite.values[0], "user-A");
  assert.deepEqual(shortsWrite.values.slice(1, 4), [22, "Hindi history mysteries explained clearly", "Hindi"]);
  assert.deepEqual(modeWrite.values, ["user-A", "long", 7, modeWrite.values[3]]);
  assert.equal(typeof modeWrite.values[3], "string");
});

test("Shorts preferences endpoint rejects unsupported duration and Urdu narration language", async () => {
  const token = "shorts-invalid-preferences-token";
  const tokenHash = createHash("sha256").update(token).digest("base64");
  const env = { DB: {
    prepare(sql) {
      return { bind(...values) {
        if (sql.includes("FROM user_sessions")) return { first: async () => ({ id: "user-B", email: "b@example.com" }) };
        throw new Error("Unexpected DB access: " + sql);
      } };
    }
  } };
  const response = await worker.fetch(new Request("https://agent.example/v2/shorts/preferences", {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ durationSeconds: 40, categoryDescription: "Science facts", language: "English" })
  }), env);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "SHORTS_DURATION_MUST_BE_5_TO_39_SECONDS");

  const languageResponse = await worker.fetch(new Request("https://agent.example/v2/shorts/preferences", {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ durationSeconds: 30, categoryDescription: "Science facts", language: "Urdu" })
  }), env);
  assert.equal(languageResponse.status, 400);
  assert.equal((await languageResponse.json()).error, "SHORTS_LANGUAGE_NOT_SUPPORTED");
});


test("runSharedSequence completes nine scheduler turns and rotates three accounts in three-task batches", async () => {
  const accounts = ["account-A", "account-B", "account-C"];
  const state = {
    id: 1, batch_user_id: null, batch_completed_count: 0, last_user_id: null,
    active_task_id: null, active_user_id: null, active_studio: null, active_topic: null
  };
  const sequence = { sequence_position: 0 };
  const tasks = new Map();
  const generatedByAccount = new Map(accounts.map(account => [account, { product: 0, shorts: 0, long: 0 }]));
  const observed = [];
  let taskNumber = 0;
  const DB = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() {
          if (sql.includes("SELECT * FROM shared_automation_state")) return { ...state };
          if (sql.includes("SELECT sequence_position FROM shared_automation_sequence")) return { ...sequence };
          if (sql.includes("SELECT monthly.user_id")) return null;
          if (sql.includes("SELECT task.id,task.user_id,task.local_date") &&
              (sql.includes("MONTHLY_EBOOK_BATCH") || sql.includes("SEQUENCE_STEP") || sql.includes("PROVIDER_REQUEST_FAILED"))) return null;
          if (sql.includes("UPDATE shared_automation_state SET active_task_id=?")) {
            if (state.active_task_id) return null;
            state.active_task_id = values[0];
            state.active_user_id = values[1];
            state.active_studio = values[2];
            state.active_topic = values[3];
            return { id: 1 };
          }
          if (sql.includes("SELECT * FROM user_scheduled_tasks WHERE id=?")) return tasks.get(values[0]) || null;
          return null;
        },
        async all() {
          if (sql.includes("SELECT settings.user_id FROM user_agent_settings")) {
            const batchOwner = values[1];
            const lastUser = values[2];
            return { results: accounts.slice().sort((a, b) => {
              const rank = id => id === batchOwner ? 0 : id === lastUser ? 2 : 1;
              return rank(a) - rank(b) || accounts.indexOf(a) - accounts.indexOf(b);
            }).map(user_id => ({ user_id })) };
          }
          if (sql.includes("SELECT CASE WHEN job.studio='product'")) {
            const counts = generatedByAccount.get(values[0]);
            return { results: [
              { category: "product", total: counts.product },
              { category: "shorts", total: counts.shorts },
              { category: "long", total: counts.long }
            ] };
          }
          return { results: [] };
        },
        async run() {
          if (sql.startsWith("INSERT OR IGNORE INTO user_scheduled_tasks")) {
            const [id, user_id, local_date, studio, topic, reason] = values;
            tasks.set(id, { id, user_id, local_date, studio, topic, reason, status: "queued", job_id: null, error_code: null });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith("UPDATE user_scheduled_tasks SET status='running'")) {
            const task = tasks.get(values[1]);
            if (task) task.status = "running";
          } else if (sql.startsWith("UPDATE user_scheduled_tasks SET status='completed'")) {
            const task = tasks.get(values[2]);
            if (task) { task.status = "completed"; task.job_id = values[0]; }
          } else if (sql.startsWith("UPDATE shared_automation_sequence SET sequence_position=")) {
            sequence.sequence_position = values[0];
          } else if (sql.startsWith("UPDATE shared_automation_state SET next_studio=")) {
            state.last_user_id = values[1];
            state.batch_user_id = values[2];
            state.batch_completed_count = values[3];
            state.active_task_id = null;
            state.active_user_id = null;
            state.active_studio = null;
            state.active_topic = null;
          } else if (sql.startsWith("UPDATE shared_automation_state SET active_task_id=NULL")) {
            state.active_task_id = null;
            state.active_user_id = null;
            state.active_studio = null;
            state.active_topic = null;
          }
          return { meta: { changes: 1 } };
        }
      };
    }
  };
  const env = { DB };
  const dependencies = {
    trendEvidence: async () => [{ kind: "evergreen_fallback", topics: ["test topic"] }],
    createUserJob: async (_env, userId, studio, _trigger, _topic, options) => {
      const counts = generatedByAccount.get(userId);
      const category = options.forceLongVideo ? "long" : studio;
      counts[category]++;
      const jobId = "simulated-job-" + (++taskNumber);
      observed.push({ userId, studio, category, forceLongVideo: options.forceLongVideo, jobId });
      return { id: jobId, status: "ready_for_review" };
    }
  };

  for (let turn = 0; turn < 9; turn++) {
    const result = await runSharedSequence(env, dependencies);
    assert.equal(result.status, "completed", "scheduler turn " + (turn + 1) + " should complete");
  }

  assert.deepEqual(observed.map(item => item.userId), [
    "account-A", "account-A", "account-A",
    "account-B", "account-B", "account-B",
    "account-C", "account-C", "account-C"
  ]);
  for (const account of accounts) {
    assert.deepEqual(generatedByAccount.get(account), { product: 1, shorts: 1, long: 1 });
  }
  assert.deepEqual(observed.slice(0, 3).map(item => item.category), ["product", "shorts", "long"]);
  assert.deepEqual(observed.slice(3, 6).map(item => item.category), ["product", "shorts", "long"]);
  assert.deepEqual(observed.slice(6, 9).map(item => item.category), ["product", "shorts", "long"]);
  assert.equal(state.batch_user_id, null);
  assert.equal(state.batch_completed_count, 0);
  assert.equal(state.active_task_id, null, "global heavy-task lock must be released after every completion");
  assert.equal([...tasks.values()].filter(task => task.status === "completed").length, 9);
});

test("scheduler rotates complete three-task batches across three accounts", () => {
  const accounts = ["account-A", "account-B", "account-C"];
  let batchUserId = null;
  let completedCount = 0;
  let lastUserId = null;
  const observed = [];
  for (let index = 0; index < 9; index++) {
    const selected = batchUserId || accounts[(accounts.indexOf(lastUserId) + 1 + accounts.length) % accounts.length];
    observed.push(selected);
    const next = nextAccountBatchState(batchUserId, completedCount, selected);
    batchUserId = next.batchUserId;
    completedCount = next.completedCount;
    lastUserId = selected;
  }
  assert.deepEqual(observed, [
    "account-A", "account-A", "account-A",
    "account-B", "account-B", "account-B",
    "account-C", "account-C", "account-C"
  ]);
  assert.equal(batchUserId, null);
  assert.equal(completedCount, 0);
});

test("scheduler defers transient 5xx retries for 15 minutes so another account can run", async () => {
  const statements = [];
  const state = { id: 1, batch_user_id: "account-A", batch_completed_count: 2,
    active_task_id: null, active_user_id: null, active_studio: null, active_topic: null, last_user_id: "account-A" };
  const env = { DB: { prepare(sql) {
    const entry = { sql, values: [] }; statements.push(entry);
    return { bind(...values) { entry.values = values; return this; },
      first: async () => {
        if (sql.includes("SELECT * FROM shared_automation_state")) return state;
        if (sql.includes("SELECT sequence_position FROM shared_automation_sequence")) return { sequence_position: 0 };
        if (sql.includes("SELECT monthly.user_id")) return null;
        if (sql.includes("SELECT task.id,task.user_id,task.local_date")) return null;
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => ({ meta: { changes: 1 } })
    };
  } } };
  const result = await runSharedSequence(env);
  assert.equal(result.status, "idle");
  const retryQuery = statements.find(item => item.sql.includes("PROVIDER_REQUEST_FAILED_5%"));
  assert.ok(retryQuery, "scheduler should query deferred provider failures");
  assert.ok(retryQuery.sql.includes("task.started_at IS NOT NULL"));
  assert.ok(retryQuery.sql.includes("'-15 minutes'"));
  assert.deepEqual(retryQuery.values, [retryQuery.values[0], retryQuery.values[0], "account-A", "account-A"]);
  assert.equal(state.active_task_id, null);
});

test("paused active account releases the global lock and requeues its unfinished task", async () => {
  const statements = [];
  const state = { batch_user_id: "account-A", batch_completed_count: 2, active_task_id: "task-A",
    active_user_id: "account-A", active_studio: "product", active_topic: "topic-A", last_user_id: null };
  const task = { id: "task-A", user_id: "account-A", local_date: "2026-12-18", studio: "product",
    topic: "topic-A", reason: "SEQUENCE_STEP:0", status: "running", started_at: "2026-12-18T00:00:00Z", job_id: null };
  const env = { DB: { prepare(sql) {
    const entry = { sql, values: [] }; statements.push(entry);
    return { bind(...values) { entry.values = values; return this; },
      first: async () => {
        if (sql.includes("SELECT * FROM shared_automation_state")) return state;
        if (sql.includes("SELECT sequence_position FROM shared_automation_sequence")) return { sequence_position: 0 };
        if (sql.includes("SELECT * FROM user_scheduled_tasks")) return task;
        if (sql.includes("SELECT automation_paused,emergency_stop")) return { automation_paused: 1, emergency_stop: 0 };
        return null;
      },
      run: async () => {
        if (sql.includes("UPDATE user_scheduled_tasks SET status='queued'")) task.status = "queued";
        if (sql.includes("UPDATE shared_automation_state SET last_user_id=")) {
          state.active_task_id = null; state.active_user_id = null; state.active_studio = null;
          state.batch_user_id = null; state.batch_completed_count = 0;
        }
        return { meta: { changes: 1 } };
      }
    };
  } } };
  const result = await runSharedSequence(env);
  assert.equal(result.status, "paused");
  assert.equal(result.lockReleased, true);
  assert.equal(task.status, "queued");
  assert.equal(state.active_task_id, null);
  assert.equal(state.batch_user_id, null);
  assert.equal(state.batch_completed_count, 0);
  assert.ok(statements.some(item => item.sql.includes("UPDATE user_scheduled_tasks SET status='queued'")));
  assert.ok(statements.some(item => item.sql.includes("active_task_id=NULL") && item.sql.includes("WHERE id=1 AND active_task_id=?")));
});


test("scheduler reclaims the same paused sequence task after the account is re-enabled", async () => {
  const statements = [];
  const state = { id: 1, batch_user_id: null, batch_completed_count: 0, last_user_id: "account-A",
    active_task_id: null, active_user_id: null, active_studio: null, active_topic: null };
  const task = { id: "paused-task-A", user_id: "account-A", local_date: "2026-12-18",
    studio: "product", topic: "original-topic", reason: "SEQUENCE_STEP:1",
    status: "queued", job_id: null, error_code: null };
  const stop = new Error("STOP_AFTER_TASK_RECLAIM");
  const env = { DB: { prepare(sql) {
    const entry = { sql, values: [] }; statements.push(entry);
    return { bind(...values) { entry.values = values; return this; },
      first: async () => {
        if (sql.includes("SELECT * FROM shared_automation_state")) return state;
        if (sql.includes("SELECT sequence_position FROM shared_automation_sequence")) return { sequence_position: 0 };
        if (sql.includes("SELECT monthly.user_id")) return null;
        if (sql.includes("task.status='queued' AND task.error_code IS NULL") && sql.includes("task.reason LIKE 'SEQUENCE_STEP:%'")) return task;
        if (sql.includes("UPDATE shared_automation_state SET active_task_id=?")) {
          state.active_task_id = entry.values[0];
          state.active_user_id = entry.values[1];
          return { id: 1 };
        }
        return null;
      },
      all: async () => ({ results: [] }),
      run: async () => {
        if (sql.includes("UPDATE user_scheduled_tasks SET status='running'")) throw stop;
        return { meta: { changes: 1 } };
      }
    };
  } } };
  await assert.rejects(runSharedSequence(env), error => error === stop);
  const recoveryQuery = statements.find(item => item.sql.includes("task.status='queued' AND task.error_code IS NULL"));
  assert.ok(recoveryQuery, "scheduler must query re-enabled accounts for orphaned queued sequence tasks");
  assert.deepEqual(recoveryQuery.values, ["", ""]);
  const lockClaim = statements.find(item => item.sql.includes("UPDATE shared_automation_state SET active_task_id=?"));
  assert.equal(lockClaim.values[0], "paused-task-A");
  assert.equal(lockClaim.values[1], "account-A");
  assert.equal(state.active_task_id, "paused-task-A");
});

test("Trading identity endpoint requires an authenticated app session and configured issuer secret", async () => {
  let dbTouched = false;
  const unauthenticated = await worker.fetch(new Request("https://agent.example/v2/trading/identity-token", { method: "POST" }), {
    DB: { prepare() { dbTouched = true; throw new Error("Unauthenticated request must not query DB"); } }
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(dbTouched, false);

  const response = await worker.fetch(new Request("https://agent.example/v2/trading/identity-token", {
    method: "POST", headers: { authorization: "Bearer valid-session-token" }
  }), {
    DB: { prepare(sql) {
      assert.ok(sql.includes("user_sessions"));
      return { bind() { return { first: async () => ({ id: "owner-42", email: "owner@example.com" }) }; } };
    } },
    TRADING_IDENTITY_HMAC_SECRET: "integration-test-secret-with-more-than-32-bytes",
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: "xau-trading"
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.tokenType, "Bearer");
  assert.equal(body.audience, "xau-trading");
  assert.ok(body.expiresAt > Math.floor(Date.now() / 1000));
  const claims = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(claims.sub, "owner-42");
  assert.equal(claims.iss, "myearning-ai");
  assert.equal(claims.aud, "xau-trading");
  assert.ok(claims.exp - claims.iat <= 60);
  assert.equal("secret" in body, false);
});

test("staging Trading identity endpoint uses the configured identity secret and staging audience", async () => {
  const request = () => new Request("https://agent.example/v2/trading/staging/identity-token", {
    method: "POST", headers: { authorization: "Bearer valid-session-token" }
  });
  const unauthenticated = await worker.fetch(request(), {
    DB: { prepare(sql) {
      assert.ok(sql.includes("user_sessions"));
      return { bind() { return { first: async () => null }; } };
    } },
    TRADING_IDENTITY_HMAC_SECRET: "shared-trading-hmac-secret-with-more-than-32-bytes"
  });
  assert.equal(unauthenticated.status, 401);
  const baseEnv = {
    APP_ENV: "staging",
    DB: { prepare(sql) {
      assert.ok(sql.includes("user_sessions"));
      return { bind() { return { first: async () => ({ id: "owner-42", email: "owner@example.com" }) }; } };
    } },
    TRADING_IDENTITY_HMAC_SECRET: "shared-trading-hmac-secret-with-more-than-32-bytes",
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: "xau-trading"
  };
  const response = await worker.fetch(request(), baseEnv);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.audience, "xau-trading-staging");
  const claims = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(claims.sub, "owner-42");
  assert.equal(claims.aud, "xau-trading-staging");
  assert.equal(claims.iss, "myearning-ai");
});
test("staging identity endpoint is unavailable outside the staging Agent Worker", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v2/trading/staging/identity-token", {
    method: "POST", headers: { authorization: "Bearer valid-session-token" }
  }), {
    APP_ENV: "production",
    DB: { prepare(sql) {
      assert.ok(sql.includes("user_sessions"));
      return { bind() { return { first: async () => ({ id: "owner-42", email: "owner@example.com" }) }; } };
    } },
    TRADING_IDENTITY_HMAC_SECRET: "shared-trading-hmac-secret-with-more-than-32-bytes"
  });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "NOT_FOUND" });
});

test("Trading identity endpoint fails closed when issuer secret is not configured", async () => {
  const response = await worker.fetch(new Request("https://agent.example/v2/trading/identity-token", {
    method: "POST", headers: { authorization: "Bearer valid-session-token" }
  }), {
    DB: { prepare(sql) {
      return { bind() { return { first: async () => ({ id: "owner-42", email: "owner@example.com" }) }; } };
    } }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "TRADING_IDENTITY_NOT_CONFIGURED" });
});

test("Trading identity routes are POST-only and ignore caller-supplied identity fields", async () => {
  const makeEnv = () => ({
    APP_ENV: "staging",
    DB: { prepare(sql) {
      assert.ok(sql.includes("user_sessions"));
      return { bind() { return { first: async () => ({ id: "authenticated-owner", email: "owner@example.com" }) }; } };
    } },
    TRADING_IDENTITY_HMAC_SECRET: "shared-trading-hmac-secret-with-more-than-32-bytes",
    TRADING_TOKEN_ISSUER: "myearning-ai",
    TRADING_TOKEN_AUDIENCE: "xau-trading"
  });

  for (const path of ["/v2/trading/identity-token", "/v2/trading/staging/identity-token"]) {
    const getResponse = await worker.fetch(new Request("https://agent.example" + path, {
      method: "GET", headers: { authorization: "Bearer valid-session-token" }
    }), makeEnv());
    assert.equal(getResponse.status, 405, path + " must reject GET");

    const postResponse = await worker.fetch(new Request("https://agent.example" + path, {
      method: "POST",
      headers: { authorization: "Bearer valid-session-token", "content-type": "application/json" },
      body: JSON.stringify({ userId: "attacker-selected-user", sub: "attacker-selected-user", accountId: "other-account" })
    }), makeEnv());
    assert.equal(postResponse.status, 200, path + " should issue for authenticated session");
    const body = await postResponse.json();
    const claims = JSON.parse(Buffer.from(body.token.split(".")[1], "base64url").toString("utf8"));
    assert.equal(claims.sub, "authenticated-owner", "token subject must come from authenticated session, not request body");
    assert.equal(claims.aud, path.includes("/staging/") ? "xau-trading-staging" : "xau-trading");
  }
});
