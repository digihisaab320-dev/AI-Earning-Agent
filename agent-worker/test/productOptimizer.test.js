import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGumroadProduct, buildProductOptimizationPrompt, validateProductOptimization } from "../src/productOptimizer.js";

test("normalizes seller product metadata without exposing unrelated fields", () => {
  const product = normalizeGumroadProduct({
    id: "prod_1", name: "A useful tracker", description: "A".repeat(220), price: 499,
    currency: "usd", short_url: "https://example.gumroad.com/l/test", published: true,
    tags: ["Tracker", "tracker", "Planning"], file_info: { download_url: "private" }, customer_email: "private@example.com"
  });
  assert.equal(product.id, "prod_1");
  assert.deepEqual(product.tags, ["tracker", "planning"]);
  assert.equal("customer_email" in product, false);
  assert.equal(product.fileInfoAvailable, true);
  assert.equal("file_info" in product, false);
});

test("normalization preserves paragraph breaks in buyer-facing descriptions", () => {
  const product = normalizeGumroadProduct({ id: "p", name: "Product", description: "First paragraph.\n\nSecond paragraph." });
  assert.match(product.description, /First paragraph\.\n\nSecond paragraph\./);
});

test("optimizer prompt explicitly prevents false file-audit and sales claims", () => {
  const prompt = buildProductOptimizationPrompt({ id: "p", name: "Budget template", price: 499 });
  assert.match(prompt, /file bytes and contents are NOT supplied/i);
  assert.match(prompt, /Do not invent features, deliverables, customer results, sales/i);
  assert.match(prompt, /Sales evidence handling/);
  assert.match(prompt, /never infer conversion rate, traffic, buyer satisfaction/);
  assert.match(prompt, /never guarantee that a listing change will increase sales/);
  assert.match(prompt, /suggestedPriceMinor/);
});

test("validates optimization output and forces file audit to remain uninspected", () => {
  const result = validateProductOptimization({
    title: "A clearer product title",
    description: "A practical product description. ".repeat(8),
    tags: ["tracker", "planning", "career"],
    changes: ["Clarifies the audience"],
    buyerPreview: {
      whoItsFor: "People organizing research",
      whatIsIncluded: "A reusable template and guide",
      howToUse: "Download and fill in each section",
      limitations: "Requires user verification"
    },
    suggestedPriceMinor: 499,
    priceRationale: "A cautious suggestion only.",
    marketingKit: {
      pinterest: [{ title: "Organize your research", description: "A practical way to structure your work." }],
      instagram: ["A practical tool to organize your work."]
    },
    fileAudit: { status: "passed", reason: "model claims it inspected a file" },
    limitations: []
  });
  assert.ok(result.tags.every(tag => tag.length >= 2 && tag.length <= 20));
  assert.equal(result.fileAudit.status, "not_inspected");
  assert.ok(result.limitations.some(item => /Downloadable product files were not inspected/.test(item)));
});

test("rejects incomplete listing optimization", () => {
  assert.throws(() => validateProductOptimization({ title: "x" }), /PRODUCT_OPTIMIZATION_INCOMPLETE/);
});
