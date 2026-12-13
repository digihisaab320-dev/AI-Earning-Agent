import test from "node:test";
import assert from "node:assert/strict";
import { validateOutput } from "../src/index.js";

const words = (count) => Array.from({ length: count }, (_, i) => "useful" + i).join(" ");

function shortDraft() {
  return {
    title: "A useful science fact",
    summary: "A concise explanation of a well-established science fact.",
    hook: "What if the thing you see every day works differently than you think?",
    script: words(90),
    description: "An original short explaining a useful science fact.",
    hashtags: ["#science", "#knowledge", "#shorts"],
    scenes: Array.from({ length: 5 }, (_, i) => ({
      seconds: 8, visualBrief: "Original abstract scene " + i, caption: "Scene " + i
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
    chapters: Array.from({ length: 4 }, (_, i) => ({ title: "Chapter " + i, body: words(700) })),
    sourceNotes: ["Verify references manually before publication."]
  };
}
function productDraft() {
  return {
    title: "Weekly Planner Kit",
    summary: "A practical planning kit.",
    customerProblem: "People need a simple weekly planning system.",
    audience: "Busy individuals",
    files: [
      { name: "planner.md", mime: "text/markdown", content: words(120) },
      { name: "tracker.csv", mime: "text/csv", content: words(120) }
    ],
    instructions: "Use the weekly planner and update the tracker every day.",
    listingDescription: "A simple weekly planning kit with a planner and tracker.",
    keywords: ["planner", "weekly", "productivity"],
    qaChecklist: ["Check all fields", "Review formatting"]
  };
}

test("accepts a complete 40-second Shorts package", () => {
  const result = validateOutput("shorts", shortDraft());
  assert.equal(result.title, "A useful science fact");
});
test("rejects Shorts with insufficient narration or incorrect scene timing", () => {
  const short = shortDraft();
  short.script = words(65);
  assert.throws(() => validateOutput("shorts", short), /SHORTS_OUTPUT_INCOMPLETE_OR_NOT_40_SECONDS/);
  const wrongTiming = shortDraft();
  wrongTiming.scenes[4].seconds = 7;
  assert.throws(() => validateOutput("shorts", wrongTiming), /SHORTS_OUTPUT_INCOMPLETE_OR_NOT_40_SECONDS/);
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
test("accepts a usable digital product with instructions and QA checklist", () => {
  assert.equal(validateOutput("product", productDraft()).files.length, 2);
});
test("rejects incomplete digital product packages", () => {
  const product = productDraft();
  product.instructions = "";
  assert.throws(() => validateOutput("product", product), /PRODUCT_OUTPUT_INCOMPLETE/);
});
\ntest("rejects ebooks without store metadata or with more than six chapters", () => {
  const missingDescription = bookDraft();
  missingDescription.description = "too short";
  assert.throws(() => validateOutput("book", missingDescription), /BOOK_OUTPUT_INCOMPLETE/);
  const tooManyChapters = bookDraft();
  tooManyChapters.chapters.push({ title: "Extra chapter", body: words(700) });
  tooManyChapters.chapters.push({ title: "Another extra chapter", body: words(700) });
  tooManyChapters.chapters.push({ title: "One more chapter", body: words(700) });
  assert.throws(() => validateOutput("book", tooManyChapters), /BOOK_OUTPUT_INCOMPLETE/);
});
