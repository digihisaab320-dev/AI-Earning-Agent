import test from "node:test";
import assert from "node:assert/strict";
import { longVideoScriptWordBounds, normalizeLongVideoOutput, resolveYoutubeTaskMode } from "../src/index.js";

function makeDraft(minutes, sceneCount) {
  const bounds = longVideoScriptWordBounds(minutes);
  const wordsPerScene = Math.ceil(bounds.min / sceneCount);
  const scenes = Array.from({ length: sceneCount }, (_, index) => ({
    seconds: 20 + index,
    caption: "Chapter " + (index + 1),
    visualBrief: "Original illustrated scene " + (index + 1),
    voiceover: Array.from({ length: wordsPerScene }, (_, word) => "narration" + word).join(" ")
  }));
  return {
    title: "A useful original explainer",
    summary: "A practical evidence-first educational video.",
    script: "This separately generated script is intentionally not authoritative.",
    scenes
  };
}

for (const [minutes, count] of [[5, 8], [10, 12]]) {
  test(minutes + "-minute long video normalizes narration and scene timings", () => {
    const result = normalizeLongVideoOutput(makeDraft(minutes, count), minutes);
    assert.equal(result.format, "youtube_long");
    assert.equal(result.scenes.length, count);
    assert.equal(result.scenes.reduce((sum, scene) => sum + scene.seconds, 0), minutes * 60);
    assert.ok(result.scenes.every(scene => scene.seconds >= 10));
    assert.ok(result.script.includes(result.scenes[0].voiceover));
    assert.equal(result.chapters.length, 4);
    const words = result.script.trim().split(/\s+/).filter(Boolean).length;
    const bounds = longVideoScriptWordBounds(minutes);
    assert.ok(words >= bounds.min && words <= bounds.max);
    assert.ok(result.hashtags.length >= 3);
  });
}

test("long video rejects missing scene narration instead of fabricating content", () => {
  const draft = makeDraft(5, 8);
  draft.scenes[2].voiceover = "";
  assert.throws(() => normalizeLongVideoOutput(draft, 5), /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("long video rejects narration outside the requested duration range", () => {
  const draft = makeDraft(5, 8);
  draft.scenes = draft.scenes.map(scene => ({ ...scene, voiceover: "too few words ".repeat(20) }));
  assert.throws(() => normalizeLongVideoOutput(draft, 5), /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("saved YouTube video preference cannot change a scheduled Shorts task type", () => {
  assert.equal(resolveYoutubeTaskMode(false), "shorts");
  assert.equal(resolveYoutubeTaskMode(undefined), "shorts");
  assert.equal(resolveYoutubeTaskMode(true), "long");
});
