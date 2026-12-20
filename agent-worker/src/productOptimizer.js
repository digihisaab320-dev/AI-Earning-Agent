const clean = (value, max = 5000) => String(value ?? "")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
  .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max);

export function normalizeGumroadProduct(product) {
  if (!product || typeof product !== "object" || Array.isArray(product)) throw new Error("GUMROAD_PRODUCT_INVALID");
  const id = clean(product.id, 120);
  const name = clean(product.name, 180);
  if (!id || !name) throw new Error("GUMROAD_PRODUCT_ID_OR_NAME_MISSING");
  return {
    id, name,
    description: clean(product.description, 5000),
    price: Number.isFinite(Number(product.price)) ? Math.max(0, Number(product.price)) : null,
    currency: clean(product.currency, 12).toUpperCase(),
    shortUrl: /^https:\/\//i.test(String(product.short_url || "")) ? clean(product.short_url, 500) : "",
    published: product.published === true,
    tags: Array.isArray(product.tags) ? [...new Set(product.tags.map(tag => clean(tag, 60).toLowerCase()).filter(Boolean))].slice(0, 20) : [],
    salesCount: Number.isFinite(Number(product.sales_count)) ? Math.max(0, Number(product.sales_count)) : null,
    salesUsdCents: Number.isFinite(Number(product.sales_usd_cents)) ? Math.max(0, Number(product.sales_usd_cents)) : null,
    thumbnailUrl: /^https:\/\//i.test(String(product.thumbnail_url || "")) ? clean(product.thumbnail_url, 1000) : "",
    fileInfoAvailable: product.file_info_available === true || Boolean(product.file_info && Object.keys(product.file_info).length)
  };
}

export function buildProductOptimizationPrompt(product) {
  const safe = normalizeGumroadProduct(product);
  return [
    "You are MyEarning AI's digital-product listing optimizer.",
    "Return valid JSON only. Do not invent features, deliverables, customer results, sales, reviews, demand, competitor facts, statistics, citations, or file contents.",
    "Optimize the existing Gumroad listing using only the supplied product metadata. Preserve the product's actual scope. If information is missing, say it is missing and do not fill it with guesses.",
    "The downloadable file bytes and contents are NOT supplied. Never claim to have inspected the ZIP, spreadsheet formulas, workbook usability, instructions, or actual preview images. Set fileAudit.status to 'not_inspected' and explain that a local product-file audit is still required.",
    "Create a clearer title (max 100 characters), persuasive but factual description (max 4500 characters), 5-10 specific tag suggestions, each 2-20 characters, buyer-facing contents/benefits preview, and a small organic marketing kit.",
    "Marketing kit: 3 Pinterest pin concepts with titles/descriptions, 2 Instagram post captions, and 1 LinkedIn post only if the product audience fits LinkedIn. Do not suggest spam, fake reviews, paid ads, or unrelated audiences.",
    "Price is only a recommendation. Do not imply guaranteed sales. Return suggestedPriceMinor as null unless the supplied product data and stated scope justify a cautious range; explain uncertainty.",
    "JSON schema: {title,description,tags:[...],changes:[...],buyerPreview:{whoItsFor,whatIsIncluded,howToUse,limitations},suggestedPriceMinor:number|null,priceRationale,marketingKit:{pinterest:[{title,description}],instagram:[...],linkedin:string},fileAudit:{status,reason},limitations:[...]}",
    "Sales evidence handling: salesCount and salesUsdCents, when present, are actual seller-account snapshot fields. You may describe these exact observed totals with an as-of caveat, but never infer conversion rate, traffic, buyer satisfaction, repeat purchases, or why sales happened. If null or absent, state that sales data is unavailable. Do not present a zero as proof of no demand unless the field is explicitly supplied as zero.",
    "Use observed sales totals only to frame cautious next experiments (for example, improve clarity or test a more specific audience); never guarantee that a listing change will increase sales and never fabricate customer feedback.",
    "Existing listing data: " + JSON.stringify(safe)
  ].join("\n");
}

export function validateProductOptimization(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("PRODUCT_OPTIMIZATION_INVALID");
  const title = clean(value.title, 100);
  const description = clean(value.description, 4500);
  const tags = Array.isArray(value.tags) ? [...new Set(value.tags.map(tag => clean(tag, 20).toLowerCase()).filter(tag => tag.length >= 2))].slice(0, 10) : [];
  const changes = Array.isArray(value.changes) ? value.changes.map(item => clean(item, 240)).filter(Boolean).slice(0, 12) : [];
  const preview = value.buyerPreview && typeof value.buyerPreview === "object" ? value.buyerPreview : {};
  const buyerPreview = {
    whoItsFor: clean(preview.whoItsFor, 500),
    whatIsIncluded: clean(preview.whatIsIncluded, 1200),
    howToUse: clean(preview.howToUse, 1000),
    limitations: clean(preview.limitations, 800)
  };
  const kit = value.marketingKit && typeof value.marketingKit === "object" ? value.marketingKit : {};
  const pinterest = Array.isArray(kit.pinterest) ? kit.pinterest.slice(0, 3).map(item => ({
    title: clean(item?.title, 100), description: clean(item?.description, 500)
  })).filter(item => item.title && item.description) : [];
  const instagram = Array.isArray(kit.instagram) ? kit.instagram.map(item => clean(item, 1200)).filter(Boolean).slice(0, 2) : [];
  const linkedin = clean(kit.linkedin, 1600);
  const fileAudit = value.fileAudit && typeof value.fileAudit === "object" ? value.fileAudit : {};
  const limitations = Array.isArray(value.limitations) ? value.limitations.map(item => clean(item, 300)).filter(Boolean).slice(0, 10) : [];
  const suggested = value.suggestedPriceMinor === null || value.suggestedPriceMinor === undefined ? null : Number(value.suggestedPriceMinor);
  if (!title || description.length < 180 || tags.length < 3 ||
      !buyerPreview.whoItsFor || !buyerPreview.whatIsIncluded || !buyerPreview.howToUse ||
      pinterest.length < 1 || instagram.length < 1 ||
      (suggested !== null && (!Number.isSafeInteger(suggested) || suggested < 1 || suggested > 100000000))) {
    throw new Error("PRODUCT_OPTIMIZATION_INCOMPLETE");
  }
  return {
    title, description, tags, changes, buyerPreview,
    suggestedPriceMinor: suggested,
    priceRationale: clean(value.priceRationale, 700),
    marketingKit: { pinterest, instagram, linkedin },
    fileAudit: {
      status: "not_inspected",
      reason: clean(fileAudit.reason || "Gumroad listing metadata does not provide downloadable file contents for an actual ZIP or workbook audit.", 500)
    },
    limitations: [...new Set([...limitations, "Downloadable product files were not inspected; upload the package to MyEarning AI for a full file-level audit.", "Public discovery signals and product metadata cannot guarantee sales or conversion."])]
  };
}
