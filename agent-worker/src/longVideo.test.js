import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLongVideoOutput } from "./index.js";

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

function makeLongVideo({ sceneCount = 8, wordsPerScene = 105, seconds = 1 } = {}) {
  return {
    title: "How everyday technology works",
    summary: "A practical explanation of familiar technology.",
    scenes: Array.from({ length: sceneCount }, (_, index) => ({
      seconds,
      caption: "Part " + (index + 1),
      visualBrief: photoBrief(index),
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
\ntest("uses TTS-safe narration word bounds for 5- and 10-minute videos", async () => {\n  const { longVideoScriptWordBounds } = await import("./index.js");\n  assert.deepEqual(longVideoScriptWordBounds(5), { min: 810, max: 960 });\n  assert.deepEqual(longVideoScriptWordBounds(10), { min: 1620, max: 1920 });\n});\n