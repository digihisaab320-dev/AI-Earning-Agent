const USER_AGENT = "MyEarningAI/1.0 (zero-cost digital product market research)";
const MAX_RESULTS = 8;

function clean(value, max = 500) {
  return String(value || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function parseRss(xml, source, kind) {
  const seen = new Set();
  const items = [];
  for (const match of String(xml || "").matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const body = match[1];
    const title = clean(body.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1], 220);
    const link = clean(body.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1], 700);
    const description = clean(body.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1], 500);
    const publishedAt = clean(body.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1], 100);
    if (!title || !/^https:\/\//i.test(link) || seen.has(link)) continue;
    seen.add(link);
    items.push({ title, url: link, description, publishedAt });
    if (items.length >= MAX_RESULTS) break;
  }
  return { kind, source, retrievedAt: new Date().toISOString(), results: items };
}

async function readText(url) {
  const response = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/rss+xml, application/xml, application/json, text/xml, */*" },
    cf: { cacheTtl: 900, cacheEverything: true }
  });
  if (!response.ok) throw new Error("HTTP_" + response.status);
  return response.text();
}

async function autocompleteEvidence(query) {
  const source = "https://suggestqueries.google.com/complete/search?client=firefox&q=" + encodeURIComponent(query);
  try {
    const response = await fetch(source, { headers: { "user-agent": USER_AGENT }, cf: { cacheTtl: 3600, cacheEverything: true } });
    if (!response.ok) throw new Error("HTTP_" + response.status);
    const data = await response.json();
    const suggestions = Array.isArray(data?.[1]) ? data[1].map(item => clean(item, 180)).filter(Boolean).slice(0, 8) : [];
    return { kind: "search_autocomplete", query, source, retrievedAt: new Date().toISOString(), suggestions, status: suggestions.length ? "signals_found" : "no_suggestions" };
  } catch (error) {
    return { kind: "search_autocomplete", query, source, retrievedAt: new Date().toISOString(), suggestions: [], status: "source_unavailable", error: clean(error?.message, 100) };
  }
}

export async function collectProductMarketResearch(topic) {
  const subject = clean(topic, 140);
  if (!subject) throw new Error("PRODUCT_RESEARCH_TOPIC_REQUIRED");
  const keywordQueries = [
    subject + " template",
    subject + " spreadsheet",
    subject + " checklist",
    subject + " for beginners"
  ];
  const marketplaceQuery = "https://www.bing.com/search?format=rss&q=" + encodeURIComponent('"' + subject + '" template OR toolkit OR planner site:gumroad.com OR site:etsy.com');
  const problemQuery = "https://www.reddit.com/search.rss?q=" + encodeURIComponent('"' + subject + '" (problem OR struggle OR recommend OR template)') + "&sort=relevance&t=year";
  const [keywords, marketplace, discussions] = await Promise.all([
    Promise.all(keywordQueries.map(autocompleteEvidence)),
    (async () => {
      try { return parseRss(await readText(marketplaceQuery), marketplaceQuery, "marketplace_discovery"); }
      catch (error) { return { kind: "marketplace_discovery", source: marketplaceQuery, retrievedAt: new Date().toISOString(), results: [], status: "source_unavailable", error: clean(error?.message, 100) }; }
    })(),
    (async () => {
      try { return parseRss(await readText(problemQuery), problemQuery, "customer_discussions"); }
      catch (error) { return { kind: "customer_discussions", source: problemQuery, retrievedAt: new Date().toISOString(), results: [], status: "source_unavailable", error: clean(error?.message, 100) }; }
    })()
  ]);
  const suggestionSet = [...new Set(keywords.flatMap(item => item.suggestions).map(item => item.toLowerCase()))];
  const listingCount = marketplace.results.length;
  const discussionCount = discussions.results.length;
  const keywordCount = suggestionSet.length;
  const evidenceCoverageScore = Math.min(100,
    Math.min(40, keywordCount * 4) +
    Math.min(30, listingCount * 4) +
    Math.min(30, discussionCount * 4));
  const sourcesAvailable = keywords.filter(item => item.status === "signals_found").length +
    (listingCount > 0 ? 1 : 0) + (discussionCount > 0 ? 1 : 0);
  return {
    kind: "digital_product_market_research",
    topic: subject,
    retrievedAt: new Date().toISOString(),
    evidenceCoverageScore,
    scoreMeaning: "Coverage of public discovery signals only; not search volume, sales, conversion or proof of purchase intent.",
    confidence: sourcesAvailable >= 4 ? "broader_public_signals" : sourcesAvailable >= 2 ? "limited_public_signals" : "weak_or_unavailable",
    searchIntent: { queries: keywordQueries, suggestions: suggestionSet.slice(0, 24), sources: keywords.map(item => ({ query: item.query, source: item.source, status: item.status })) },
    marketplaceDiscovery: marketplace,
    customerDiscussions: discussions,
    researchLimitations: [
      "Autocomplete suggestions are discovery signals, not measured keyword volume.",
      "Public marketplace search results do not reveal verified sales or conversion.",
      "Public discussions may be incomplete or unrepresentative.",
      "Competitor pricing, reviews and product quality require human review before publishing."
    ],
    recommendedDecision: sourcesAvailable >= 2 ? "research_informed_concept_requires_human_review" : "evergreen_fallback_requires_human_review"
  };
}
