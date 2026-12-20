import test from "node:test";
import assert from "node:assert/strict";
import { studioQualityGuidance } from "../src/index.js";

test("Shorts guidance requires a spoken opening hook, progressive scenes and an earned payoff", () => {
  const guidance = studioQualityGuidance("shorts");
  assert.match(guidance, /first spoken sentence must itself deliver the hook/i);
  assert.match(guidance, /scene 2 should deepen the unanswered question/i);
  assert.match(guidance, /final scene must deliver the promised answer or payoff/i);
  assert.match(guidance, /Never invent retention statistics/i);
});

test("long-video guidance strengthens opening, chapter momentum and honest thumbnail briefs", () => {
  const guidance = studioQualityGuidance("shorts", true);
  assert.match(guidance, /opening 15 seconds/i);
  assert.match(guidance, /chapter transition should create a specific reason to continue/i);
  assert.match(guidance, /thumbnail brief must describe one unmistakable focal subject/i);
  assert.match(guidance, /Never invent retention statistics/i);
});

test("digital-product guidance adds a first-time-customer workflow and format-specific checks", () => {
  const guidance = studioQualityGuidance("product");
  assert.match(guidance, /first-time customer/i);
  assert.match(guidance, /completing one realistic example and saving the result/i);
  assert.match(guidance, /For CSV deliverables/i);
  assert.match(guidance, /For HTML/i);
  assert.match(guidance, /For JSON/i);
  assert.match(guidance, /unless an actual test ran/i);
});

test("quality guidance is empty for unrelated studios and does not change their prompts", () => {
  assert.equal(studioQualityGuidance("book"), "");
  assert.equal(studioQualityGuidance("product", true), studioQualityGuidance("product"));
});
