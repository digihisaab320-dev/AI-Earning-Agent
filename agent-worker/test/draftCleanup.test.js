import test from "node:test";
import assert from "node:assert/strict";
import { PENDING_DRAFT_CANDIDATE_WHERE } from "../src/index.js";

test("global cleanup is limited to unreviewed pending drafts in the three studios", () => {
  assert.match(PENDING_DRAFT_CANDIDATE_WHERE, /status='ready_for_review'/);
  assert.match(PENDING_DRAFT_CANDIDATE_WHERE, /review_decision IS NULL/);
  assert.match(PENDING_DRAFT_CANDIDATE_WHERE, /studio IN \('product','shorts','book'\)/);
  assert.match(PENDING_DRAFT_CANDIDATE_WHERE, /NOT EXISTS \(SELECT 1 FROM user_publish_jobs/);
  assert.match(PENDING_DRAFT_CANDIDATE_WHERE, /NOT EXISTS \(SELECT 1 FROM user_gumroad_drafts/);
});

test("cleanup policy does not target reviewed, rejected, failed, or published jobs", () => {
  assert.doesNotMatch(PENDING_DRAFT_CANDIDATE_WHERE, /status='rejected'/);
  assert.doesNotMatch(PENDING_DRAFT_CANDIDATE_WHERE, /status='failed'/);
  assert.doesNotMatch(PENDING_DRAFT_CANDIDATE_WHERE, /DELETE FROM users|DELETE FROM user_agent_settings|DELETE FROM provider_credentials/);
});
