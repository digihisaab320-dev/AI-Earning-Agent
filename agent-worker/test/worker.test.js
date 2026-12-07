import test from "node:test";
import assert from "node:assert/strict";
import worker, { validateOutput } from "../src/index.js";

test("health endpoint exposes status but no secret material", async () => {
  const response = await worker.fetch(new Request("https://agent.example/health"), {});
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.configured, false);
  assert.equal("apiKey" in body, false);
  assert.equal("token" in body, false);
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

test("Short validator requires five scenes and exactly 40 seconds", () => {
  const valid = {
    title: "A short fact", summary: "A short summary",
    script: Array(85).fill("word").join(" "),
    scenes: Array.from({ length: 5 }, (_, i) => ({ seconds: 8, visualBrief: "Original graphic scene " + i, caption: "Caption " + i }))
  };
  assert.equal(validateOutput("shorts", valid).title, "A short fact");
  assert.throws(() => validateOutput("shorts", { ...valid, scenes: valid.scenes.map((s, i) => ({ ...s, seconds: i === 4 ? 7 : 8 })) }), /SHORTS_OUTPUT_INCOMPLETE/);
});

test("Book validator rejects incomplete chapter bodies", () => {
  const body = Array(500).fill("original").join(" ");
  const valid = { title: "A practical guide", summary: "A guide summary", chapters: Array.from({ length: 4 }, (_, i) => ({ title: "Chapter " + i, body })) };
  assert.equal(validateOutput("book", valid).chapters.length, 4);
  assert.throws(() => validateOutput("book", { ...valid, chapters: valid.chapters.map((chapter, i) => i === 0 ? { ...chapter, body: "Too short" } : chapter) }), /BOOK_OUTPUT_INCOMPLETE/);
});

test("Digital product validator requires at least two usable files", () => {
  const valid = { title: "Shop toolkit", summary: "A shop toolkit", files: [
    { name: "guide.md", content: "A".repeat(120) },
    { name: "tracker.csv", content: "B".repeat(120) }
  ] };
  assert.equal(validateOutput("product", valid).files.length, 2);
  assert.throws(() => validateOutput("product", { ...valid, files: valid.files.slice(0, 1) }), /PRODUCT_OUTPUT_INCOMPLETE/);
});
