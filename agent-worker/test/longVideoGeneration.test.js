import test from "node:test";
import assert from "node:assert/strict";
import { longVideoScriptWordBounds, normalizeLongVideoOutput, resolveYoutubeTaskMode } from "../src/index.js";

const photoBrief = (index) => [
  "Documentary photograph of a scientist examining a glass beaker in a bright research laboratory, soft window light, medium close-up, detailed instruments behind.",
  "Wide documentary photograph of solar panels stretching across a dry desert plain at sunrise, warm side lighting, distant mountains visible behind.",
  "Close-up documentary photograph of a technician assembling a microchip on an anti-static bench, cool laboratory lighting, precision tools in the background.",
  "Aerial documentary photograph of a coastal city skyline at blue hour, glowing streetlights, reflective water and layered buildings in the distance.",
  "Documentary photograph of a farmer testing soil beside young crops in a green field, golden morning light, wide rural landscape behind.",
  "A close-up photograph of a human hand holding a weathered paper map beside a compass on a wooden table, warm directional light.",
  "Documentary photograph of a doctor studying a medical scan on a monitor in a modern clinic, balanced cool light, equipment visible behind.",
  "Wide documentary photograph of an old stone observatory beneath a clear night sky, telescope aimed upward, moonlight and stars above.",
  "Documentary photograph of a busy train station with commuters crossing the platform, natural daylight, dynamic wide-angle camera framing and architecture.",
  "Close-up documentary photograph of a glass recycling worker sorting clear bottles on a conveyor, bright industrial light, machinery visible behind.",
  "Documentary photograph of a student building a small robot at a classroom workbench, warm daylight, wires and tools arranged nearby.",
  "Wide documentary photograph of a mountain river flowing past a hydroelectric dam, misty morning light, forested slopes and water visible."
][index % 12];

function makeDraft(minutes, sceneCount) {
  const bounds = longVideoScriptWordBounds(minutes);
  const wordsPerScene = Math.ceil(bounds.min / sceneCount);
  const scenes = Array.from({ length: sceneCount }, (_, index) => ({
    seconds: 20 + index,
    caption: "Chapter " + (index + 1),
    visualBrief: photoBrief(index),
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
