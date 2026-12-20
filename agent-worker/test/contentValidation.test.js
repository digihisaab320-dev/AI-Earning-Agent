import test from "node:test";
import assert from "node:assert/strict";
import { validateOutput, normalizeShortsPreferences, parseShortsCategoryResearch, shortsScriptWordBounds, longVideoScriptWordBounds } from "../src/index.js";

const words = (count) => Array.from({ length: count }, (_, i) => "useful" + i).join(" ");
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

function shortDraft() {
  return {
    title: "A useful science fact",
    summary: "A concise explanation of a well-established science fact.",
    hook: "What if the thing you see every day works differently than you think?",
    script: words(90),
    description: "An original short explaining a useful science fact.",
    hashtags: ["#science", "#knowledge", "#shorts"],
    scenes: Array.from({ length: 5 }, (_, i) => ({
      seconds: 6, visualBrief: photoBrief(i), caption: "Scene " + i,
      voiceover: words(90).split(" ").slice(i * 18, (i + 1) * 18).join(" ")
    }))
  };
}
function bookDraft() {
  return {
    title: "Practical Learning",
    summary: "A practical learning guide.",
    subtitle: "A step-by-step guide",
    audience: "Adult learners",
    positioning: "A practical beginner-friendly guide with actionable exercises.",
    description: "This practical guide gives readers a clear framework, detailed examples, actionable steps, common mistakes to avoid, and a repeatable process they can use immediately. It explains the reasoning behind each step and includes enough context for beginners to apply the material with confidence.",
    keywords: ["learning", "practical guide", "skills"],
    chapters: Array.from({ length: 4 }, (_, i) => ({ title: "Chapter " + i, body: words(700) + " section" + i })),
    sourceNotes: ["Verify references manually before publication."]
  };
}
function productDraft() {
  const markdown = "# Weekly Planner\n\n## Plan\n\nUse this page to set three weekly priorities, assign each task a due date, and review progress at the end of each day. Write one task per line and keep the next action small and specific.\n\n## Review\n\nAt the end of the week, mark completed tasks, move unfinished work to the next week, and note one improvement for the next planning cycle.\n";
  const csv = "date,priority,task,status,notes\n2026-01-01,high,Plan weekly goals,not started,Write three measurable goals and choose the most important first action for Monday morning.\n2026-01-02,medium,Review progress,in progress,Check completed work and record any blockers before changing the remaining task priorities.\n2026-01-03,low,Prepare next week,not started,Move unfinished tasks forward and write one practical improvement for the next planning cycle.\n";
  return {
    title: "Weekly Planner Kit", summary: "A practical planning kit.",
    customerProblem: "Busy people need a clear weekly planning system to organize priorities and track their next actions.",
    audience: "Busy individuals and independent learners",
    productPositioning: "A lightweight weekly planning system for busy people who need a repeatable routine.",
    differentiation: "Pairs a short planning guide with a structured tracker and a weekly review workflow so the customer can start immediately without a complex app.",
    marketResearchSummary: "Search suggestions are used to ground related planning phrases. These public suggestions are discovery signals only and do not establish search volume, sales or purchase intent.",
    searchIntentKeywords: ["weekly planner template", "weekly task tracker", "simple productivity checklist", "weekly planning for beginners"],
    files: [{ name: "planner.md", mime: "text/markdown", content: markdown }, { name: "tracker.csv", mime: "text/csv", content: csv }],
    instructions: "Open planner.md and write your weekly priorities in the Plan section. Add each task to tracker.csv, set its date and priority, then update the status as you work. Review unfinished tasks at the end of the week.",
    listingDescription: "A simple weekly planning kit for busy people who want to organize priorities and follow through. Includes a Markdown planning worksheet and a structured CSV task tracker with date, priority, task, status and notes columns. Edit the files with any text editor or spreadsheet app.",
    keywords: ["planner", "weekly", "productivity"],
    qaChecklist: ["Confirm dates use the expected format", "Check task status values", "Review weekly priorities", "Verify the tracker opens in a spreadsheet app"],
    limitations: ["This is a manual planning template; it does not sync calendars or send reminders."]
  };
}

test("accepts complete Shorts packages with durations below 40 seconds", () => {
  const result = validateOutput("shorts", shortDraft());
  assert.equal(result.title, "A useful science fact");
  const shorter = shortDraft();
  shorter.script = words(12);
  const shortWords = words(12).split(" ");
  shorter.scenes = Array.from({ length: 5 }, (_, i) => ({ seconds: 1, visualBrief: photoBrief(i), caption: "Scene " + i,
    voiceover: shortWords.slice(Math.floor(i * shortWords.length / 5), Math.floor((i + 1) * shortWords.length / 5)).join(" ") }));
  assert.equal(validateOutput("shorts", shorter).title, "A useful science fact");
  const atForty = shortDraft();
  atForty.scenes[4].seconds = 16;
  assert.throws(() => validateOutput("shorts", atForty), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});
test("rejects repeated or generic icon-style scene visuals", () => {
  const repeated = shortDraft();
  repeated.scenes[1].visualBrief = repeated.scenes[0].visualBrief;
  assert.throws(() => validateOutput("shorts", repeated), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
  const generic = shortDraft();
  generic.scenes[1].visualBrief = "A simple vector icon on a soft gradient background with a generic symbol and no real photographic subject.";
  assert.throws(() => validateOutput("shorts", generic), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
  const nonEnglish = shortDraft();
  nonEnglish.scenes[2].visualBrief = "एक किसान सुबह खेत में मिट्टी की जाँच कर रहा है और पीछे हरे पौधे दिखाई दे रहे हैं। किसान मिट्टी का नमूना लेकर फसल की स्थिति ध्यान से जाँचता है।";
  assert.equal(validateOutput("shorts", nonEnglish).title, "A useful science fact");
  const duplicateNonEnglish = shortDraft();
  duplicateNonEnglish.scenes[2].visualBrief = duplicateNonEnglish.scenes[1].visualBrief.replace("solar panels", "सौर पैनल");
  duplicateNonEnglish.scenes[3].visualBrief = "एक किसान सुबह खेत में मिट्टी की जाँच कर रहा है और पीछे हरे पौधे दिखाई दे रहे हैं। किसान मिट्टी का नमूना लेकर फसल की स्थिति ध्यान से जाँचता है।";
  duplicateNonEnglish.scenes[4].visualBrief = duplicateNonEnglish.scenes[3].visualBrief;
  assert.throws(() => validateOutput("shorts", duplicateNonEnglish), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("Short render script is reconstructed from authoritative scene voiceovers", () => {
  const draft = shortDraft();
  draft.script = "This unrelated script must never be rendered.";
  const result = validateOutput("shorts", draft);
  assert.equal(result.script, draft.scenes.map(scene => scene.voiceover).join(" "));
});

test("rejects Shorts when any scene is missing its spoken narration", () => {
  const draft = shortDraft();
  draft.scenes[2].voiceover = "";
  assert.throws(() => validateOutput("shorts", draft), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("rejects Shorts with insufficient narration or invalid scene duration", () => {
  const short = shortDraft();
  short.script = words(5);
  short.scenes = short.scenes.map((scene, index) => ({ ...scene, voiceover: index === 0 ? words(5) : "" }));
  assert.throws(() => validateOutput("shorts", short), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
  const wrongTiming = shortDraft();
  wrongTiming.scenes[4].seconds = 0;
  assert.throws(() => validateOutput("shorts", wrongTiming), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});
test("accepts an ebook with four substantial chapters and source notes", () => {
  assert.equal(validateOutput("book", bookDraft()).chapters.length, 4);
});
test("rejects ebooks with short chapters or missing verification notes", () => {
  const shortBook = bookDraft();
  shortBook.chapters[0].body = words(699);
  assert.throws(() => validateOutput("book", shortBook), /BOOK_OUTPUT_INCOMPLETE/);
  const noSources = bookDraft();
  noSources.sourceNotes = [];
  assert.throws(() => validateOutput("book", noSources), /BOOK_OUTPUT_INCOMPLETE/);
});
test("accepts digital products with two distinct formats and validated files", () => {
  const result = validateOutput("product", productDraft());
  assert.equal(result.files.length, 2);
  assert.deepEqual(result.productQuality.distinctFormats, ["md", "csv"]);
  assert.equal(result.productQuality.fileChecks.every(file => file.passed), true);
  assert.equal(result.productQuality.score, 90);
});
test("digital product search phrases must be grounded in available autocomplete evidence", () => {
  const draft = productDraft();
  const weakEvidence = { searchIntent: { suggestions: ["budget calculator", "expense organizer"] } };
  assert.throws(() => validateOutput("product", draft, null, "", false, weakEvidence), /PRODUCT_SEARCH_INTENT_NOT_GROUNDED/);
  const matchingEvidence = { searchIntent: { suggestions: ["weekly planner template", "weekly task tracker"] } };
  assert.equal(validateOutput("product", draft, null, "", false, matchingEvidence).productQuality.researchKeywordMatches, 2);
});

test("digital product validation rejects placeholders, vague QA and instructions that omit a deliverable", () => {
  const placeholder = productDraft();
  placeholder.files[0].content += "\n\nTODO: insert content here.";
  assert.throws(() => validateOutput("product", placeholder), /PRODUCT_PLACEHOLDER_CONTENT_FOUND/);

  const vagueQa = productDraft();
  vagueQa.qaChecklist = ["Looks good", "Looks fine", "Seems okay", "Ready to go"];
  assert.throws(() => validateOutput("product", vagueQa), /PRODUCT_QA_CHECKLIST_NOT_ACTIONABLE/);

  const missingFileInstructions = productDraft();
  missingFileInstructions.instructions = "Use the files to plan tasks and review your progress every week. Keep the tracker updated and save your changes after each session.";
  assert.throws(() => validateOutput("product", missingFileInstructions), /PRODUCT_FILE_INSTRUCTIONS_INCOMPLETE/);
});

test("CSV quality validation correctly handles quoted commas and escaped quotes", () => {
  const product = productDraft();
  product.files[1].content = product.files[1].content.replace(
    "Write three measurable goals and choose the most important first action for Monday morning.",
    '"Write three measurable goals, then choose the most important first action for Monday morning."'
  );
  const result = validateOutput("product", product);
  assert.equal(result.productQuality.fileChecks.find(file => file.format === "csv").passed, true);
});

test("rejects incomplete listing metadata", () => {
  const product = productDraft(); product.instructions = "";
  assert.throws(() => validateOutput("product", product), /PRODUCT_LISTING_INCOMPLETE/);
  const weak = productDraft(); weak.listingDescription = "A planner.";
  assert.throws(() => validateOutput("product", weak), /PRODUCT_LISTING_INCOMPLETE/);
});
test("rejects duplicate files, MIME mismatch, malformed CSV and repeated filler", () => {
  const duplicate = productDraft(); duplicate.files[1].content = duplicate.files[0].content;
  assert.throws(() => validateOutput("product", duplicate), /PRODUCT_FILES_NOT_DISTINCT/);
  const mime = productDraft(); mime.files[0].mime = "text/plain";
  assert.throws(() => validateOutput("product", mime), /PRODUCT_OUTPUT_INCOMPLETE/);
  const csv = productDraft(); csv.files[1].content = "one,two,three,four,five\na,b,c,d,e\nthis row has a long but deliberately malformed entry with enough distinct words to exceed the normal content threshold,another column,third,fourth\nlast,row,with,five,columns\n";
  assert.throws(() => validateOutput("product", csv), /PRODUCT_CSV_STRUCTURE_INVALID/);
  const filler = productDraft(); filler.files[0].content = Array(50).fill("same same same same").join(" ");
  assert.throws(() => validateOutput("product", filler), /PRODUCT_FILE_CONTENT_TOO_THIN/);
});
test("requires two distinct file formats", () => {
  const sameFormat = productDraft(); sameFormat.files[1] = {
    name: "tracker.md", mime: "text/markdown",
    content: "# Task Tracker\n\n## Daily Tasks\n\nRecord each task, its due date, its priority and its current status. Review this list every morning and update completed work before adding new actions.\n\n## Weekly Review\n\nAt the end of the week, identify unfinished tasks and move them into the next planning cycle with a clear next action.\n"
  };
  assert.throws(() => validateOutput("product", sameFormat), /PRODUCT_REQUIRES_TWO_DISTINCT_FORMATS/);
});

test("Shorts preferences accept only free-TTS-supported languages and durations below 40 seconds", () => {
  assert.deepEqual(normalizeShortsPreferences({
    durationSeconds: 24,
    categoryDescription: "Hindi science facts for curious learners",
    language: "Hindi"
  }), {
    videoMode: "shorts",
    durationSeconds: 24,
    longDurationMinutes: 7,
    categoryDescription: "Hindi science facts for curious learners",
    language: "Hindi"
  });
  assert.throws(() => normalizeShortsPreferences({ durationSeconds: 24, categoryDescription: "Urdu science facts", language: "Urdu" }), /SHORTS_LANGUAGE_NOT_SUPPORTED/);
  assert.throws(() => normalizeShortsPreferences({ durationSeconds: 40, categoryDescription: "Science facts", language: "English" }), /SHORTS_DURATION_MUST_BE_5_TO_39_SECONDS/);
  assert.throws(() => normalizeShortsPreferences({ durationSeconds: 20, categoryDescription: "Science facts", language: "Arabic" }), /SHORTS_LANGUAGE_NOT_SUPPORTED/);
  assert.throws(() => normalizeShortsPreferences({ durationSeconds: 20, categoryDescription: "x", language: "Hindi" }), /SHORTS_CATEGORY_DESCRIPTION_REQUIRED/);
  assert.equal(normalizeShortsPreferences({ durationSeconds: 20, longDurationMinutes: 11, categoryDescription: "Science facts", language: "English" }).longDurationMinutes, 7);
  assert.throws(() => normalizeShortsPreferences({ durationSeconds: 20, videoMode: "live", categoryDescription: "Science facts", language: "English" }), /YOUTUBE_VIDEO_MODE_INVALID/);
});

test("Shorts output must match the account's saved target duration", () => {
  const preferences = { durationSeconds: 25, categoryDescription: "History stories explained simply", language: "Hindi" };
  const draft = shortDraft();
  draft.script = words(60);
  const narrationWords = words(60).split(" ");
  draft.scenes = Array.from({ length: 5 }, (_, i) => ({ seconds: 5, visualBrief: photoBrief(i), caption: "दृश्य " + i,
    voiceover: narrationWords.slice(i * 12, (i + 1) * 12).join(" ") }));
  assert.equal(validateOutput("shorts", draft, preferences).title, "A useful science fact");
  draft.scenes[4].seconds = 6;
  assert.throws(() => validateOutput("shorts", draft, preferences), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});

test("Shorts category research parser keeps only real HTTPS article links", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title><![CDATA[New science discovery &amp; research]]></title><link>https://news.example/article-1</link><pubDate>Mon, 14 Dec 2026 00:00:00 GMT</pubDate><source url="https://news.example">Science Daily</source><description><![CDATA[<p>A short research summary about the discovery and its limits.</p>]]></description></item>
    <item><title>Duplicate link</title><link>https://news.example/article-1</link></item>
    <item><title>Unsafe result</title><link>javascript:alert(1)</link></item>
  </channel></rss>`;
  const result = parseShortsCategoryResearch(xml, "https://news.google.com/rss/search?q=science", "English");
  assert.equal(result.kind, "shorts_category_research");
  assert.equal(result.language, "English");
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, "https://news.example/article-1");
  assert.match(result.results[0].title, /science discovery/);
  assert.equal(result.results[0].publisher, "Science Daily");
  assert.equal(result.results[0].description, "A short research summary about the discovery and its limits.");
});

test("Shorts narration word limits scale with the selected duration", () => {
  assert.deepEqual(shortsScriptWordBounds(5), { min: 8, max: 16 });
  assert.deepEqual(shortsScriptWordBounds(39), { min: 59, max: 124 });
  const tooLongForFiveSeconds = shortDraft();
  tooLongForFiveSeconds.script = words(17);
  tooLongForFiveSeconds.scenes = Array.from({ length: 5 }, (_, i) => ({ seconds: 1, visualBrief: photoBrief(i), caption: "Scene " + i }));
  assert.throws(() => validateOutput("shorts", tooLongForFiveSeconds), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
});


test("long-form YouTube preferences use automatic duration and preserve Shorts defaults", () => {
  assert.deepEqual(normalizeShortsPreferences({
    videoMode: "long", durationSeconds: 30, longDurationMinutes: 8,
    categoryDescription: "Educational explainers for beginners", language: "English"
  }), {
    videoMode: "long", durationSeconds: 30, longDurationMinutes: 7,
    categoryDescription: "Educational explainers for beginners", language: "English"
  });
  assert.deepEqual(longVideoScriptWordBounds(5), { min: 1200, max: 1400, target: 1300 });
  assert.deepEqual(longVideoScriptWordBounds(10), { min: 1200, max: 1400, target: 1300 });
});

test("long-form YouTube drafts require a full narrated 16:9 scene plan, chapters and matching script", () => {
  const preferences = { videoMode: "long", durationSeconds: 30, longDurationMinutes: 7, categoryDescription: "Science explainers", language: "English" };
  const sceneText = words(73);
  const draft = {
    format: "youtube_long",
    title: "How the human brain learns",
    summary: "An automatically timed long-form explainer.",
    topic: "Learning and memory",
    categoryFit: {
      category: "Science explainers",
      selectedTopic: "Learning and memory",
      fitExplanation: "This topic explains a core science subject through a structured, evidence-led educational video for the selected channel."
    },
    script: Array(18).fill(sceneText).join(" "),
    description: "An educational video about learning and memory.",
    hashtags: ["#science", "#learning", "#education"],
    language: "English",
    thumbnailBrief: "A bright split-screen brain and book illustration.",
    chapters: Array.from({ length: 5 }, (_, i) => ({ title: "Chapter " + i, startSeconds: i * 60 })),
    scenes: Array.from({ length: 18 }, (_, i) => ({
      seconds: 42, visualBrief: photoBrief(i), caption: "Chapter point " + i, voiceover: sceneText
    }))
  };
  assert.throws(() => validateOutput("shorts", draft, preferences), /SHORTS_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
  assert.equal(validateOutput("shorts", draft, preferences, "", true).format, "youtube_long");
  const noNarration = structuredClone(draft);
  noNarration.scenes[0].voiceover = "too short";
  assert.throws(() => validateOutput("shorts", noNarration, preferences, "", true), /LONG_VIDEO_OUTPUT_INCOMPLETE_OR_INVALID_DURATION/);
  const wrongSceneTiming = structuredClone(draft);
  wrongSceneTiming.scenes[9].seconds = 41;
  const normalizedTiming = validateOutput("shorts", wrongSceneTiming, preferences, "", true);
  assert.equal(normalizedTiming.scenes.reduce((sum, scene) => sum + scene.seconds, 0), 420);
  const missingChapter = structuredClone(draft);
  missingChapter.chapters = [];
  assert.equal(validateOutput("shorts", missingChapter, preferences, "", true).chapters.length, 4);
});

test("rejects ebooks without store metadata or with more than six chapters", () => {
  const missingDescription = bookDraft();
  missingDescription.description = "too short";
  assert.throws(() => validateOutput("book", missingDescription), /BOOK_OUTPUT_INCOMPLETE/);
  const tooManyChapters = bookDraft();
  tooManyChapters.chapters.push({ title: "Extra chapter", body: words(700) });
  tooManyChapters.chapters.push({ title: "Another extra chapter", body: words(700) });
  tooManyChapters.chapters.push({ title: "One more chapter", body: words(700) });
  assert.throws(() => validateOutput("book", tooManyChapters), /BOOK_OUTPUT_INCOMPLETE/);
});

test("rejects ebooks with duplicate keywords or blank source notes", () => {
  const duplicateKeywords = bookDraft();
  duplicateKeywords.keywords = ["same", "same", "same"];
  assert.throws(() => validateOutput("book", duplicateKeywords), /BOOK_OUTPUT_INCOMPLETE/);
  const blankSources = bookDraft();
  blankSources.sourceNotes = ["   "];
  assert.throws(() => validateOutput("book", blankSources), /BOOK_OUTPUT_INCOMPLETE/);
});


test("rejects ebooks with repeated chapter titles or copied chapter bodies", () => {
  const repeatedTitles = bookDraft();
  repeatedTitles.chapters[1].title = repeatedTitles.chapters[0].title.toUpperCase();
  assert.throws(() => validateOutput("book", repeatedTitles), /BOOK_OUTPUT_INCOMPLETE/);
  const repeatedBodies = bookDraft();
  repeatedBodies.chapters[2].body = repeatedBodies.chapters[0].body.replace(/\\s+/g, "  ");
  assert.throws(() => validateOutput("book", repeatedBodies), /BOOK_OUTPUT_INCOMPLETE/);
});
