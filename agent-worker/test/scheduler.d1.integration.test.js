import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runSharedSequence, nextSharedDailySequencePosition, localClock, loadGumroadOptimizationStatus } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const workerRoot = dirname(here);

// Back the D1-shaped adapter with SQLite and apply the repository schema plus every migration.
function createSqliteD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(join(workerRoot, "schema.sql"), "utf8"));
  const migrations = readdirSync(join(workerRoot, "migrations"))
    .filter(name => /^\d+.*\.sql$/.test(name)).sort();
  for (const migration of migrations) {
    db.exec(readFileSync(join(workerRoot, "migrations", migration), "utf8"));
  }
  const DB = {
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        async first() { return db.prepare(sql).get(...values) ?? null; },
        async all() { return { results: db.prepare(sql).all(...values) }; },
        async run() {
          const result = db.prepare(sql).run(...values);
          return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
        }
      };
    }
  };
  return { db, DB };
}

function seedAccounts(db, accounts) {
  for (const userId of accounts) {
    db.prepare("INSERT INTO users(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)")
      .run(userId, userId + "@example.test", "test-hash", "test-salt", new Date().toISOString());
    db.prepare("INSERT INTO user_agent_settings(user_id,automation_paused,emergency_stop,selected_provider,updated_at) VALUES(?,0,0,'gemini',?)")
      .run(userId, new Date().toISOString());
    db.prepare("INSERT INTO provider_credentials(user_id,provider,encrypted_api_key,updated_at) VALUES(?,'gemini','test-encrypted-key',?)")
      .run(userId, new Date().toISOString());
  }
}

function generationDependencies(accounts, observed, options = {}) {
  return {
    trendEvidence: async () => {
      if (options.trendBarrier) await options.trendBarrier();
      return [{ kind: "evergreen_fallback", topics: ["same repeated research topic"] }];
    },
    createUserJob: async (env, userId, studio, _trigger, _topic, generationOptions) => {
      observed.push({ userId, studio, long: generationOptions.forceLongVideo === true });
      if (options.generationBarrier) await options.generationBarrier();
      if (!accounts.includes(userId)) throw new Error("unexpected account selected");
      const jobId = "sqlite-job-" + observed.length;
      const timestamp = new Date().toISOString();
      await env.DB.prepare("INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at) VALUES(?,?,?,'daily_schedule','ready_for_review',?,?)")
        .bind(jobId, userId, studio, timestamp, timestamp).run();
      return { id: jobId, status: "ready_for_review" };
    }
  };
}

test("SQLite/D1 integration: nine real SQL-backed scheduler turns rotate three accounts in three-task batches", async () => {
  const accounts = ["account-A", "account-B", "account-C"];
  const { db, DB } = createSqliteD1();
  seedAccounts(db, accounts);
  const observed = [];
  const env = { DB };

  for (let turn = 0; turn < 9; turn++) {
    const result = await runSharedSequence(env, generationDependencies(accounts, observed));
    assert.equal(result.status, "completed", "scheduler turn " + (turn + 1) + ": " + JSON.stringify(result) + "; tasks=" + JSON.stringify(db.prepare("SELECT user_id,local_date,studio,topic,reason,status FROM user_scheduled_tasks").all()) + "; jobs=" + JSON.stringify(db.prepare("SELECT id,user_id,studio,created_at FROM user_jobs").all()) + "; sequence=" + JSON.stringify(db.prepare("SELECT * FROM shared_automation_sequence").all()));
    if (turn === 0) assert.equal(await nextSharedDailySequencePosition(env, "account-A", 0), 1, "first product must advance account's next position");
  }

  assert.deepEqual(observed.map(item => item.userId), [
    "account-A", "account-A", "account-A",
    "account-B", "account-B", "account-B",
    "account-C", "account-C", "account-C"
  ]);
  for (const account of accounts) {
    const rows = db.prepare("SELECT studio,reason,status FROM user_scheduled_tasks WHERE user_id=? ORDER BY reason").all(account);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map(row => row.studio), ["product", "shorts", "shorts"]);
    assert.deepEqual(rows.map(row => row.status), ["completed", "completed", "completed"]);
    assert.equal(rows.filter(row => row.reason.endsWith(":LONG_VIDEO")).length, 1);
    assert.ok(rows.every(row => row.reason.startsWith("SEQUENCE_V2_STEP:")));
  }
  const state = db.prepare("SELECT * FROM shared_automation_state WHERE id=1").get();
  assert.equal(state.active_task_id, null);
  assert.equal(state.batch_user_id, null);
  assert.equal(state.batch_completed_count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user_scheduled_tasks WHERE status='running'").get().count, 0);
  db.close();
});

test("SQLite/D1 integration: overlapping scheduler invocations cannot both acquire the global heavy-task lock", async () => {
  const accounts = ["account-A", "account-B", "account-C"];
  const { db, DB } = createSqliteD1();
  seedAccounts(db, accounts);
  let arrivals = 0;
  let releaseBarrier;
  const barrier = new Promise(resolve => { releaseBarrier = resolve; });
  const trendBarrier = async () => {
    arrivals++;
    if (arrivals === 2) releaseBarrier();
    await barrier;
  };
  const observed = [];
  const dependencies = generationDependencies(accounts, observed, { trendBarrier });
  const env = { DB };

  const results = await Promise.all([
    runSharedSequence(env, dependencies),
    runSharedSequence(env, dependencies)
  ]);

  assert.equal(arrivals, 2, "both Cron-like invocations reached the same pre-lock point");
  assert.equal(results.filter(result => result.status === "completed").length, 1);
  assert.equal(results.filter(result => result.status === "busy").length, 1);
  assert.equal(observed.length, 1, "only the lock owner may start heavy generation");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user_scheduled_tasks WHERE status='completed'").get().count, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user_scheduled_tasks WHERE status='queued'").get().count, 0);
  assert.equal(db.prepare("SELECT active_task_id FROM shared_automation_state WHERE id=1").get().active_task_id, null);
  db.close();
});


test("SQLite/D1 integration: quota-deferred long video blocks a fresh cycle and resumes the same job next local day", async () => {
  const accounts = ["account-A"];
  const { db, DB } = createSqliteD1();
  seedAccounts(db, accounts);
  const today = localClock().date;
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const timestamp = new Date().toISOString();
  db.prepare("UPDATE shared_automation_state SET batch_user_id=? WHERE id=1").run("account-A");
  db.prepare(
    "INSERT INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,error_code,created_at) VALUES('quota-long-task','account-A',?,'shorts','Long video quota retry','SEQUENCE_V2_STEP:2:LONG_VIDEO',50,'queued','WAITING_FOR_FREE_QUOTA',?)"
  ).run(yesterday, timestamp);

  const observed = [];
  const retried = [];
  const env = { DB };
  const dependencies = {
    trendEvidence: async () => [{ kind: "evergreen_fallback", topics: ["fresh topic"] }],
    createUserJob: async (_env, userId, studio, _trigger, topic, options) => {
      observed.push({ userId, studio, topic, long: options.forceLongVideo === true });
      const jobId = "quota-retry-job-1";
      await DB.prepare(
        "INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,error_code,created_at,updated_at) VALUES(?,?,?,'daily_schedule','failed','PROVIDER_QUOTA_EXCEEDED',?,?)"
      ).bind(jobId, userId, studio, timestamp, timestamp).run();
      return { id: jobId, status: "failed", errorCode: "PROVIDER_QUOTA_EXCEEDED" };
    },
    retryUserJob: async (_env, userId, jobId, topic, forceLongVideo) => {
      retried.push({ userId, jobId, topic, forceLongVideo });
      await DB.prepare("UPDATE user_jobs SET status='ready_for_review',error_code=NULL,updated_at=? WHERE id=? AND user_id=?")
        .bind(new Date().toISOString(), jobId, userId).run();
      return { id: jobId, status: "ready_for_review" };
    }
  };

  const first = await runSharedSequence(env, dependencies);
  assert.equal(first.status, "deferred");
  assert.equal(first.reason, "WAITING_FOR_FREE_QUOTA");
  const deferred = db.prepare("SELECT local_date,error_code,job_id,status,topic,reason FROM user_scheduled_tasks WHERE id='quota-long-task'").get();
  assert.equal(deferred.local_date, today, "quota deferral must consume today's retry slot");
  assert.equal(deferred.error_code, "WAITING_FOR_FREE_QUOTA");
  assert.equal(deferred.job_id, "quota-retry-job-1");
  assert.equal(deferred.topic, "Long video quota retry");
  assert.match(deferred.reason, /:LONG_VIDEO$/);

  const sameDay = await runSharedSequence(env, dependencies);
  assert.equal(sameDay.status, "idle");
  assert.equal(observed.length, 1, "same account must not start a fresh Product/Short cycle while its Long Video waits for quota");
  assert.equal(retried.length, 0, "same job must not retry again on the same local day");

  db.prepare("UPDATE user_scheduled_tasks SET local_date=? WHERE id='quota-long-task'").run(yesterday);
  const nextDay = await runSharedSequence(env, dependencies);
  assert.equal(nextDay.status, "completed");
  assert.equal(retried.length, 1);
  assert.deepEqual(retried[0], {
    userId: "account-A",
    jobId: "quota-retry-job-1",
    topic: "Long video quota retry",
    forceLongVideo: true
  }, "next local day must resume the same job, topic, and long-video mode");
  const completed = db.prepare("SELECT status,job_id,error_code,reason FROM user_scheduled_tasks WHERE id='quota-long-task'").get();
  assert.equal(completed.status, "completed");
  assert.equal(completed.job_id, "quota-retry-job-1");
  assert.equal(completed.error_code, null);
  assert.match(completed.reason, /:LONG_VIDEO$/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM user_scheduled_tasks WHERE user_id='account-A'").get().count, 1, "no duplicate sequence task may be created");
  db.close();
});

test("SQLite/D1 integration: transient 5xx cooldown also blocks a fresh cycle until the same task is retryable", async () => {
  const { db, DB } = createSqliteD1();
  seedAccounts(db, ["account-A"]);
  const timestamp = new Date().toISOString();
  db.prepare("UPDATE shared_automation_state SET batch_user_id=? WHERE id=1").run("account-A");
  db.prepare(
    "INSERT INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,error_code,started_at,created_at) VALUES('transient-long-task','account-A',?,'shorts','Long video 524 retry','SEQUENCE_V2_STEP:2:LONG_VIDEO',50,'queued','PROVIDER_REQUEST_FAILED_524',?,?)"
  ).run(localClock().date, timestamp, timestamp);

  let retries = 0;
  const env = { DB };
  const dependencies = {
    retryUserJob: async (_env, userId, jobId, topic, forceLongVideo) => {
      retries++;
      assert.equal(userId, "account-A");
      assert.equal(jobId, "transient-long-job");
      assert.equal(topic, "Long video 524 retry");
      assert.equal(forceLongVideo, true);
      return { id: jobId, status: "ready_for_review" };
    },
    createUserJob: async () => { throw new Error("fresh task must not start during retry cooldown"); }
  };

  const cooldown = await runSharedSequence(env, dependencies);
  assert.equal(cooldown.status, "idle");
  assert.equal(retries, 0);

  db.prepare("INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at) VALUES('transient-long-job','account-A','shorts','daily_schedule','failed',?,?)")
    .run(timestamp, timestamp);
  db.prepare("UPDATE user_scheduled_tasks SET started_at=strftime('%Y-%m-%dT%H:%M:%SZ','now','-20 minutes'),job_id='transient-long-job' WHERE id='transient-long-task'").run();
  const retried = await runSharedSequence(env, dependencies);
  assert.equal(retried.status, "completed");
  assert.equal(retries, 1);
  assert.equal(db.prepare("SELECT status FROM user_scheduled_tasks WHERE id='transient-long-task'").get().status, "completed");
  db.close();
});

test("SQLite/D1 integration: Gumroad optimizer completion persists per account and suppresses repeat analysis", async () => {
  const { db, DB } = createSqliteD1();
  seedAccounts(db, ["account-A", "account-B"]);
  const timestamp = new Date().toISOString();
  await DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind("account-A", "gumroad_product_optimization_generated", JSON.stringify({ productId: "product-1" }), timestamp).run();
  await DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind("account-A", "gumroad_product_listing_optimized", JSON.stringify({ productId: "product-1" }), timestamp).run();
  await DB.prepare("INSERT INTO user_audit_log(user_id,event,detail_json,created_at) VALUES(?,?,?,?)")
    .bind("account-B", "gumroad_product_optimization_generated", JSON.stringify({ productId: "product-2" }), timestamp).run();

  const accountA = await loadGumroadOptimizationStatus({ DB }, "account-A");
  const accountB = await loadGumroadOptimizationStatus({ DB }, "account-B");
  assert.deepEqual(accountA.optimizedProductIds, ["product-1"]);
  assert.deepEqual(accountA.appliedProductIds, ["product-1"]);
  assert.deepEqual(accountB.optimizedProductIds, ["product-2"]);
  assert.deepEqual(accountB.appliedProductIds, []);
  db.close();
});


test("SQLite/D1 integration: historical Long Video backlog retries oldest-first and only one item per account per local day", async () => {
  const { db, DB } = createSqliteD1();
  seedAccounts(db, ["account-A"]);
  const today = localClock().date;
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const timestamp = new Date().toISOString();
  const oldJobTimestamp = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE shared_automation_state SET batch_user_id=? WHERE id=1").run("account-A");
  for (const [taskId, jobId, offset] of [
    ["long-backlog-1", "long-job-1", 1],
    ["long-backlog-2", "long-job-2", 2]
  ]) {
    db.prepare("INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,created_at,updated_at) VALUES(?,?,'shorts','daily_schedule','failed',?,?)")
      .run(jobId, "account-A", oldJobTimestamp, oldJobTimestamp);
    db.prepare(
      "INSERT INTO user_scheduled_tasks(id,user_id,local_date,studio,topic,reason,priority,status,error_code,job_id,created_at) VALUES(?,? ,?,'shorts',?,'SEQUENCE_V2_STEP:2:LONG_VIDEO',50,'queued','WAITING_FOR_FREE_QUOTA',?,?)"
    ).run(taskId, "account-A", yesterday, "backlog topic " + offset, jobId, new Date(Date.parse(timestamp) + offset * 1000).toISOString());
  }

  const retried = [];
  const env = { DB };
  const dependencies = {
    retryUserJob: async (_env, userId, jobId, topic, forceLongVideo) => {
      retried.push({ userId, jobId, topic, forceLongVideo });
      if (jobId === "long-job-1" && retried.length === 1) {
        return { id: jobId, status: "failed", errorCode: "PROVIDER_QUOTA_EXCEEDED" };
      }
      return { id: jobId, status: "ready_for_review" };
    },
    createUserJob: async () => { throw new Error("fresh sequence must remain blocked while Long Video backlog exists"); }
  };

  const firstAttempt = await runSharedSequence(env, dependencies);
  assert.equal(firstAttempt.status, "deferred");
  assert.equal(retried.length, 1);
  assert.equal(retried[0].jobId, "long-job-1", "oldest Long Video must be selected first");

  const sameDayAfterQuota = await runSharedSequence(env, dependencies);
  assert.equal(sameDayAfterQuota.status, "idle");
  assert.equal(retried.length, 1, "newer backlog item must not consume another provider attempt on the same day");

  // Simulate the next local day: the oldest task becomes eligible again.
  db.prepare("UPDATE user_scheduled_tasks SET local_date=? WHERE id IN ('long-backlog-1','long-backlog-2')").run(yesterday);
  const recovered = await runSharedSequence(env, dependencies);
  assert.equal(recovered.status, "completed");
  assert.equal(retried.length, 2);
  assert.equal(retried[1].jobId, "long-job-1", "the same oldest job must resume before the next backlog item");

  const sameDayAfterSuccess = await runSharedSequence(env, dependencies);
  assert.equal(sameDayAfterSuccess.status, "idle");
  assert.equal(retried.length, 2, "a second Long Video must wait until the next local day after one succeeds");
  assert.equal(db.prepare("SELECT status FROM user_scheduled_tasks WHERE id='long-backlog-2'").get().status, "queued");
  db.close();
});
