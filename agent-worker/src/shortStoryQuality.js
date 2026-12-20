const STORY_CATEGORY_PATTERN = /\b(stories|story|kahani|mystery|mysteries|mysterious|true[ -]?crime|true[ -]?(?:real[ -]?)?(?:life|story|stories)|real[ -]life|biograph|documentary[ -]?story)\b/i;
const FACTUAL_CATEGORY_PATTERN = /\b(true|real[ -]?life|documentary|historical|actual incident|true crime)\b/i;
const REQUIRED_STORY_BEATS = ["hook", "setup", "clue", "reveal", "payoff"];

function plain(value, max = 2000) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function words(value) {
  return plain(value, 12000).match(/[\p{L}\p{N}]+/gu) || [];
}
export function isShortStoryCategory(categoryDescription) {
  return STORY_CATEGORY_PATTERN.test(plain(categoryDescription, 1000));
}
export function validateShortStoryQuality(value, categoryDescription, researchEvidence = []) {
  if (!isShortStoryCategory(categoryDescription)) return { applicable: false, passed: true, checks: [] };
  const scenes = Array.isArray(value?.scenes) ? value.scenes : [];
  const checks = [];
  const add = (id, passed, detail) => checks.push({ id, passed: Boolean(passed), detail });
  const beats = scenes.map(scene => plain(scene?.narrativeBeat, 30).toLowerCase());
  const beatOrder = REQUIRED_STORY_BEATS.every((beat, index) => beats[index] === beat);
  add("story_arc", scenes.length === 5 && beatOrder,
    "Five scene beats must progress in order: hook, setup, clue, reveal and payoff.");
  const voiceovers = scenes.map(scene => plain(scene?.voiceover, 2500));
  const allNarration = voiceovers.join(" ");
  const hook = plain(value?.hook, 300);
  const firstLine = plain(voiceovers[0]?.split(/[.!?।]+/)[0], 300);
  add("hook_narration_alignment", Boolean(hook && firstLine &&
    (firstLine === hook || hook.includes(firstLine) || firstLine.includes(hook))),
    "The hook must match the first spoken line; the hook field is a preview label, not an extra spoken sentence.");
  const sceneWordCounts = voiceovers.map(line => words(line).length);
  add("scene_narration_completeness", sceneWordCounts.length === 5 &&
    sceneWordCounts.every(count => count >= 5) && new Set(voiceovers.map(line => line.toLowerCase())).size === 5,
    "Every scene needs distinct spoken narration; no empty or repeated scene voiceovers.");
  const ending = voiceovers[4] || "";
  const endingHasResolution = /[.!?।]$/.test(ending) && words(ending).length >= 7 &&
    !/\b(to be continued|more to come|what happened next|stay tuned)\b/i.test(ending);
  add("earned_ending", endingHasResolution,
    "The final scene must resolve the central question or deliver a complete emotional/practical payoff.");
  const script = plain(value?.script, 12000);
  const narrationMatches = Boolean(script) && voiceovers.join(" ") === script;
  add("script_scene_sync", narrationMatches,
    "The complete script must exactly match the five scene voiceovers in order.");
  const factualCategory = FACTUAL_CATEGORY_PATTERN.test(plain(categoryDescription, 1000));
  const storyType = plain(value?.storyType, 30).toLowerCase();
  const editorialLabel = plain(value?.editorialLabel, 100);
  const limitations = Array.isArray(value?.limitations) ? value.limitations.map(item => plain(item, 500)) : [];
  const factualChecks = Array.isArray(value?.factChecks) ? value.factChecks : [];
  // Only category-specific research links may support a factual story.
  // Trend feeds and unrelated evidence are discovery signals, not story sources.
  const suppliedUrls = new Set((researchEvidence || [])
    .filter(item => item?.kind === "shorts_category_research")
    .flatMap(item => Array.isArray(item?.results) ? item.results.map(result => result?.url) : [])
    .map(url => plain(url, 1000))
    .filter(url => /^https:\/\//i.test(url)));
  if (storyType === "fictional" || storyType === "inspired") {
    const explicitlyLabeled = /काल्पनिक|fictional|inspired/i.test(editorialLabel + " " + plain(value?.description, 2000));
    const disclosed = limitations.some(item => /fiction|काल्पनिक|inspired/i.test(item));
    add("truth_label", explicitlyLabeled && disclosed,
      "Fictional or inspired stories must be visibly labelled and disclosed in limitations; never present them as true incidents.");
  } else if (storyType === "factual") {
    const sourceSuggestions = Array.isArray(value?.sourceSuggestions) ? value.sourceSuggestions : [];
    const sourceUrls = sourceSuggestions.map(item => typeof item === "string" ? plain(item, 1000) : plain(item?.url, 1000));
    const traceable = sourceUrls.length >= 1 &&
      sourceUrls.every(url => /^https:\/\//i.test(url) && suppliedUrls.has(url));
    const normalizedClaims = factualChecks.map(item => plain(item?.claim, 500).toLowerCase());
    const claimsTraceable = factualChecks.length >= 3 &&
      new Set(normalizedClaims.filter(claim => claim.length >= 20)).size >= 3 &&
      factualChecks.every(item => {
        const sourceUrl = plain(item?.sourceUrl, 1000);
        return plain(item?.claim, 500).length >= 20 &&
          /^https:\/\//i.test(sourceUrl) && suppliedUrls.has(sourceUrl) &&
          sourceUrls.includes(sourceUrl) &&
          /needs[_ -]human[_ -]review|needs[_ -]verification|review[_ -]required|unverified/i.test(plain(item?.status, 80));
      });
    add("factual_source_traceability", traceable && claimsTraceable,
      "Real-life claims need supplied source links and at least three claim-level fact checks marked for human verification; RSS snippets alone do not prove a story.");
  } else {
    add("story_type_disclosure", false,
      "Declare storyType as factual, fictional or inspired and provide an honest editorialLabel.");
  }
  if (factualCategory && storyType !== "factual") {
    add("true_story_category_integrity", storyType === "fictional" || storyType === "inspired",
      "A true-story channel may contain a clearly labelled fictional/inspired draft, but it must never be presented as a verified real event.");
  }
  const passed = checks.every(item => item.passed);
  return { applicable: true, passed, checks, storyType, factualCategory, wordCount: words(allNarration).length };
}
