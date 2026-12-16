import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLongVideoOutput } from "./index.js";

function makeLongVideo({ sceneCount = 8, wordsPerScene = 75, seconds = 1 } = {}) {
  return {
    title: "How everyday technology works",
    summary: "A practical explanation of familiar technology.",
    scenes: Array.from({ length: sceneCount }, (_, index) => ({
      seconds,
      caption: "Part " + (index + 1),
      visualBrief: "Original explanatory footage illustrating part " + (index + 1),
      voiceover: Array.from({ length: wordsPerScene }, (_, word) => "word" + (index + 1) + "_" + word).join(" ")
    }))
  };
}

test("normalizes long-video scene durations to the selected target", () => {
  const output = normalizeLongVideoOutput(makeLongVideo(), 5);
  assert.equal(output.format, "youtube_long");
  assert.equal(output.scenes.length, 8);
  assert.equal(output.scenes.reduce((sum, scene) => sum + scene.seconds, 0), 300);
  assert.ok(output.scenes.every(scene => Number.isInteger(scene.seconds) && scene.seconds >= 10));
  assert.equal(output.chapters.length, 4);
  assert.equal(output.hashtags.length, 3);
  assert.equal(output.script.split(/\s+/).filter(Boolean).length, 600);
});

test("reports an actionable scene-count diagnostic", () => {
  assert.throws(
    () => normalizeLongVideoOutput(makeLongVideo({ sceneCount: 7 }), 5),
    /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION:scene_count_7_expected_8_to_12/
  );
});

test("reports narration word-count diagnostics instead of a generic duration error", () => {
  assert.throws(
    () => normalizeLongVideoOutput(makeLongVideo({ wordsPerScene: 20 }), 5),
    /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION:narration_words_160_expected_600_to_900/
  );
});

test("reports the exact scene missing its narration", () => {
  const output = makeLongVideo();
  output.scenes[2].voiceover = "";
  assert.throws(
    () => normalizeLongVideoOutput(output, 5),
    /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION:scene_3_voiceover_missing/
  );
});


test("calculates concrete per-scene narration targets for a short long-video draft", async () => {
  const { longVideoRepairTargets } = await import("./index.js");
  assert.deepEqual(longVideoRepairTargets(6, 8, 516), {
    sceneCount: 8,
    currentWords: 516,
    minimumWords: 720,
    maximumWords: 1080,
    additionalWordsRequired: 204,
    minimumWordsPerScene: 90,
    targetWordsPerScene: 113
  });
});
