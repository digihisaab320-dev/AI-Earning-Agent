import test from "node:test";
import assert from "node:assert/strict";
import { collectProductMarketResearch } from "../src/productResearch.js";

test("product market research rejects an empty topic", async () => {
  await assert.rejects(() => collectProductMarketResearch(""), /PRODUCT_RESEARCH_TOPIC_REQUIRED/);
});

test("product market research collects autocomplete, marketplace and discussion signals without claiming sales", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const value = String(url);
    if (value.includes("suggestqueries.google.com")) {
      const query = new URL(value).searchParams.get("q");
      return new Response(JSON.stringify([query, [query + " free", query + " examples"]]), { status: 200 });
    }
    if (value.includes("bing.com")) {
      return new Response('<rss><channel><item><title>Budget template review</title><link>https://example.com/listing</link><description>Compare templates</description></item></channel></rss>', { status: 200 });
    }
    if (value.includes("reddit.com")) {
      return new Response('<rss><channel><item><title>How do you track expenses?</title><link>https://reddit.com/r/test/1</link><description>Looking for a simple tracker</description></item></channel></rss>', { status: 200 });
    }
    throw new Error("Unexpected URL " + value);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  const result = await collectProductMarketResearch("beginner budgeting");
  assert.equal(result.kind, "digital_product_market_research");
  assert.equal(result.searchIntent.suggestions.length, 8);
  assert.equal(result.marketplaceDiscovery.results.length, 1);
  assert.equal(result.customerDiscussions.results.length, 1);
  assert.equal(result.confidence, "broader_public_signals");
  assert.match(result.scoreMeaning, /not search volume, sales, conversion/);
  assert.equal(result.recommendedDecision, "research_informed_concept_requires_human_review");
});

test("product market research degrades safely when public sources are unavailable", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network unavailable"); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const result = await collectProductMarketResearch("simple home inventory");
  assert.equal(result.confidence, "weak_or_unavailable");
  assert.equal(result.recommendedDecision, "evergreen_fallback_requires_human_review");
  assert.ok(result.researchLimitations.length >= 3);
});
