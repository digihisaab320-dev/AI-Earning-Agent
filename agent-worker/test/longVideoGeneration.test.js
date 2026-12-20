import test from "node:test";
import assert from "node:assert/strict";
import { longVideoScriptWordBounds, normalizeLongVideoOutput, resolveYoutubeTaskMode, longVideoCategoryFitValid, longVideoRequiresFactualSources, longVideoFactualEvidenceValid } from "../src/index.js";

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
][index % 12] + " Distinct editorial frame " + (index + 1) + ".";

function makeDraft(sceneCount = 18, wordCount = 1300) {
  const wordsPerScene = Math.floor(wordCount / sceneCount);
  const remainder = wordCount - wordsPerScene * sceneCount;
  const scenes = Array.from({ length: sceneCount }, (_, index) => ({
    seconds: 20 + index,
    caption: "Chapter " + (index + 1),
    visualBrief: photoBrief(index),
    voiceover: Array.from({ length: wordsPerScene + (index < remainder ? 1 : 0) }, (_, word) => "narration" + word).join(" ")
  }));
  return {
    title: "A useful original explainer",
    summary: "A practical evidence-first educational video.",
    script: "This separately generated script is intentionally not authoritative.",
    scenes
  };
}

test("long video uses one fixed word target and internal 420-second scene baseline", () => {
  assert.deepEqual(longVideoScriptWordBounds(5), { min: 1200, max: 1400, target: 1300 });
  assert.deepEqual(longVideoScriptWordBounds(10), { min: 1200, max: 1400, target: 1300 });
  for (const sceneCount of [18]) {
    const result = normalizeLongVideoOutput(makeDraft(sceneCount), 7);
    assert.equal(result.format, "youtube_long");
    assert.equal(result.scenes.length, sceneCount);
    assert.equal(result.scenes.reduce((sum, scene) => sum + scene.seconds, 0), 420);
    assert.ok(result.scenes.every(scene => scene.seconds >= 10));
    assert.ok(result.script.includes(result.scenes[0].voiceover));
    assert.equal(result.chapters.length, 4);
    const words = result.script.trim().split(/\s+/).filter(Boolean).length;
    assert.ok(words >= 1200 && words <= 1400);
    assert.ok(result.hashtags.length >= 3);
  }
});

test("new long videos require exactly 18 scenes", () => {
  for (const sceneCount of [8, 10, 12]) {
    assert.throws(() => normalizeLongVideoOutput(makeDraft(sceneCount), 7), /scene_count_.*_expected_exactly_18/);
  }
});

test("long video rejects missing scene narration instead of fabricating content", () => {
  const draft = makeDraft();
  draft.scenes[2].voiceover = "";
  assert.throws(() => normalizeLongVideoOutput(draft, 7), /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("long video rejects 773-word narration and requires automatic expansion", () => {
  const draft = makeDraft(18, 773);
  assert.throws(() => normalizeLongVideoOutput(draft, 7), /narration_words_773_expected_1200_to_1400/);
});

test("saved YouTube video preference cannot change a scheduled Shorts task type", () => {
  assert.equal(resolveYoutubeTaskMode(false), "shorts");
  assert.equal(resolveYoutubeTaskMode(undefined), "shorts");
  assert.equal(resolveYoutubeTaskMode(true), "long");
});


test("long-video category contract must match the saved per-account description and selected topic", () => {
  const category = "Mystery & True Real-Life Stories";
  const valid = {
    topic: "The documented disappearance of a lighthouse keeper",
    categoryFit: {
      category,
      selectedTopic: "The documented disappearance of a lighthouse keeper",
      fitExplanation: "This is a documented real-life disappearance case, told as a chronological mystery story with evidence and unresolved questions."
    }
  };
  assert.equal(longVideoCategoryFitValid(valid, category), true);
  assert.equal(longVideoCategoryFitValid(valid, "Personal finance explainers"), false);
  assert.equal(longVideoCategoryFitValid({ ...valid, categoryFit: { ...valid.categoryFit, selectedTopic: "A generic investigation tutorial" } }, category), false);
  assert.equal(longVideoRequiresFactualSources(category), true);
  assert.equal(longVideoRequiresFactualSources("Beginner productivity tutorials"), false);
});

test("factual long-video claims must cite URLs present in the account category research", () => {
  const category = "Mystery & True Real-Life Stories";
  const researchEvidence = [{ kind: "shorts_category_research", results: [
    { url: "https://news.example/case-report" },
    { url: "https://archive.example/historical-record" }
  ] }];
  const draft = {
    sourceSuggestions: ["https://news.example/case-report"],
    factChecks: [
      { claim: "A documented witness statement was recorded in the official case file.", sourceUrl: "https://news.example/case-report" },
      { claim: "The historical record confirms the location and date of the reported event.", sourceUrl: "https://archive.example/historical-record" },
      { claim: "Investigators later published a separate chronology of the incident.", sourceUrl: "https://news.example/case-report" }
    ]
  };
  assert.equal(longVideoFactualEvidenceValid(draft, category, researchEvidence), true);
  const inventedLink = structuredClone(draft);
  inventedLink.factChecks[2].sourceUrl = "https://made-up.example/source";
  assert.equal(longVideoFactualEvidenceValid(inventedLink, category, researchEvidence), false);
  assert.equal(longVideoFactualEvidenceValid({}, "Beginner productivity tutorials", []), true);
});
