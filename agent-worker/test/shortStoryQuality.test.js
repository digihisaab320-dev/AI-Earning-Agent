import test from "node:test";
import assert from "node:assert/strict";
import { isShortStoryCategory, validateShortStoryQuality } from "../src/shortStoryQuality.js";

const baseStory = () => ({
  hook: "उस रात आधी रात को दरवाज़े पर तीन बार दस्तक हुई।",
  storyType: "fictional",
  editorialLabel: "काल्पनिक कहानी",
  title: "आखिरी दस्तक",
  description: "एक काल्पनिक कहानी, जिसमें एक परिवार का पुराना राज़ सामने आता है।",
  script: "",
  limitations: ["यह कहानी काल्पनिक है और किसी वास्तविक घटना का दावा नहीं करती।"],
  scenes: [
    { narrativeBeat: "hook", voiceover: "उस रात आधी रात को दरवाज़े पर तीन बार दस्तक हुई।", seconds: 7, caption: "आधी रात की दस्तक", visualBrief: "A family home at night with a person opening the front door under porch light." },
    { narrativeBeat: "setup", voiceover: "रवि ने दरवाज़ा खोला तो बाहर उसकी बहन खड़ी थी, जिसे वह दस साल से नहीं मिला था।", seconds: 7, caption: "दस साल बाद", visualBrief: "A brother standing in a doorway facing his sister on a quiet rainy street at night." },
    { narrativeBeat: "clue", voiceover: "उसके हाथ में वही पुरानी चाबी थी, जिसे उनकी माँ ने आखिरी दिन छुपाया था।", seconds: 7, caption: "पुरानी चाबी", visualBrief: "A close view of a worn brass key resting in a woman's open palm beside a doorway." },
    { narrativeBeat: "reveal", voiceover: "चाबी से खुली अलमारी में माँ की चिट्ठी मिली, जिसमें दोनों के बिछड़ने की असली वजह लिखी थी।", seconds: 7, caption: "चिट्ठी का सच", visualBrief: "A brother and sister reading an old handwritten letter beside an open wooden cupboard." },
    { narrativeBeat: "payoff", voiceover: "दोनों ने पहली बार एक-दूसरे की बात सुनी और उसी रात बरसों की गलतफहमी खत्म हो गई।", seconds: 7, caption: "गलतफहमी खत्म", visualBrief: "A brother and sister sitting together at a kitchen table holding hands in warm morning light." }
  ]
});
function sync(story) { story.script = story.scenes.map(scene => scene.voiceover).join(" "); return story; }

test("recognizes mystery, mysteries, true-crime and real-life story channel descriptions", () => {
  assert.equal(isShortStoryCategory("Mystery & True Real-Life Stories"), true);
  assert.equal(isShortStoryCategory("Unsolved Mysteries"), true);
  assert.equal(isShortStoryCategory("True Crime"), true);
  assert.equal(isShortStoryCategory("Science facts and technology"), false);
});

test("passes a complete, explicitly labelled fictional story with a full five-beat arc", () => {
  const result = validateShortStoryQuality(sync(baseStory()), "Mystery & True Real-Life Stories", []);
  assert.equal(result.applicable, true);
  assert.equal(result.passed, true);
});

test("rejects missing reveal/payoff beat and unfinished ending", () => {
  const story = sync(baseStory());
  story.scenes[3].narrativeBeat = "clue";
  story.scenes[4].voiceover = "और फिर अचानक...";
  story.script = story.scenes.map(scene => scene.voiceover).join(" ");
  const result = validateShortStoryQuality(story, "Mystery & True Real-Life Stories", []);
  assert.equal(result.passed, false);
  assert.equal(result.checks.find(item => item.id === "story_arc").passed, false);
  assert.equal(result.checks.find(item => item.id === "earned_ending").passed, false);
});

test("rejects a factual story that invents an untraceable source or claims automatic verification", () => {
  const story = sync(baseStory());
  story.storyType = "factual";
  story.editorialLabel = "सच्ची घटना";
  story.sourceSuggestions = ["https://example.com/fake-source"];
  story.factChecks = [{ claim: "यह दावा किसी वास्तविक व्यक्ति के बारे में है और घटना का वर्णन करता है।", status: "verified", sourceUrl: "https://example.com/fake-source" }];
  const result = validateShortStoryQuality(story, "Mystery & True Real-Life Stories", []);
  assert.equal(result.passed, false);
  assert.equal(result.checks.find(item => item.id === "factual_source_traceability").passed, false);
});

test("does not apply story-only checks to non-story Shorts categories", () => {
  const result = validateShortStoryQuality({}, "Educational facts and science", []);
  assert.equal(result.applicable, false);
  assert.equal(result.passed, true);
});

test("accepts factual stories only when three distinct claims map to supplied category research", () => {
  const story = sync(baseStory());
  story.storyType = "factual";
  story.editorialLabel = "तथ्य-आधारित कहानी — मानवीय जाँच आवश्यक";
  story.description = "उपलब्ध स्रोतों पर आधारित कहानी; सभी दावों की मानवीय जाँच आवश्यक है।";
  story.limitations = ["RSS शोध केवल शुरुआती संकेत है; सभी दावों की स्वतंत्र मानवीय पुष्टि बाकी है।"];
  const urls = [
    "https://news.example.org/report-a",
    "https://news.example.org/report-b",
    "https://news.example.org/report-c"
  ];
  story.sourceSuggestions = urls;
  story.factChecks = urls.map((sourceUrl, index) => ({
    claim: [
      "पहला अलग तथ्यात्मक दावा, जिसे संबंधित स्रोत से स्वतंत्र रूप से जाँचना आवश्यक है।",
      "दूसरा अलग तथ्यात्मक दावा, जिसे संबंधित स्रोत से स्वतंत्र रूप से जाँचना आवश्यक है।",
      "तीसरा अलग तथ्यात्मक दावा, जिसे संबंधित स्रोत से स्वतंत्र रूप से जाँचना आवश्यक है।"
    ][index],
    sourceUrl,
    status: "needs_human_review"
  }));
  const evidence = [{ kind: "shorts_category_research", results: urls.map(url => ({ url })) }];
  const result = validateShortStoryQuality(story, "True Real-Life Stories", evidence);
  assert.equal(result.checks.find(item => item.id === "factual_source_traceability").passed, true);
  assert.equal(result.passed, true);
});

test("rejects duplicate claims and sources not present in category research", () => {
  const story = sync(baseStory());
  story.storyType = "factual";
  story.editorialLabel = "तथ्य-आधारित";
  const trusted = "https://news.example.org/trusted";
  const unrelated = "https://trend.example.org/not-a-story-source";
  story.sourceSuggestions = [trusted, unrelated];
  story.factChecks = [1, 2, 3].map(() => ({
    claim: "एक ही दोहराया गया तथ्यात्मक दावा, जिसकी स्वतंत्र जाँच आवश्यक है।",
    sourceUrl: trusted,
    status: "needs_human_review"
  }));
  const evidence = [
    { kind: "shorts_category_research", results: [{ url: trusted }] },
    { kind: "trend_feed", results: [{ url: unrelated }] }
  ];
  const result = validateShortStoryQuality(story, "True Real-Life Stories", evidence);
  assert.equal(result.checks.find(item => item.id === "factual_source_traceability").passed, false);
});
