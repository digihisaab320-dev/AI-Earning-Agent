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


test("SQLite/D1 integration: quota-deferred task is retried once per local day, not every Cron minute", async () => {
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
  const env = { DB };
  const dependencies = {
    trendEvidence: async () => [{ kind: "evergreen_fallback", topics: ["fresh topic"] }],
    createUserJob: async (_env, userId, studio, _trigger, _topic, options) => {
      observed.push({ studio, long: options.forceLongVideo === true });
      const jobId = "quota-retry-job-" + observed.length;
      const status = observed.length === 1 ? "failed" : "ready_for_review";
      const errorCode = status === "failed" ? "PROVIDER_QUOTA_EXCEEDED" : null;
      await DB.prepare(
        "INSERT INTO user_jobs(id,user_id,studio,trigger_type,status,error_code,created_at,updated_at) VALUES(?,?,?,'daily_schedule',?,?,?,?)"
      ).bind(jobId, userId, studio, status, errorCode, timestamp, timestamp).run();
      return { id: jobId, status, errorCode };
    }
  };

  const first = await runSharedSequence(env, dependencies);
  assert.equal(first.status, "deferred");
  assert.equal(first.reason, "WAITING_FOR_FREE_QUOTA");
  const deferred = db.prepare("SELECT local_date,error_code,job_id,status FROM user_scheduled_tasks WHERE id='quota-long-task'").get();
  assert.equal(deferred.local_date, today, "quota deferral must consume today's retry slot");
  assert.equal(deferred.error_code, "WAITING_FOR_FREE_QUOTA");
  assert.equal(deferred.job_id, "quota-retry-job-1");

  await runSharedSequence(env, dependencies);
  assert.equal(observed.filter(item => item.long).length, 1, "same long-video task must not retry again during the same local day");
  assert.equal(db.prepare("SELECT local_date FROM user_scheduled_tasks WHERE id='quota-long-task'").get().local_date, today);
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
