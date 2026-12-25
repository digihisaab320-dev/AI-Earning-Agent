import { readFile, writeFile } from "node:fs/promises";

const databaseId = process.env.TRADING_STAGING_D1_DATABASE_ID || "";
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || "";
const apiToken = process.env.CLOUDFLARE_API_TOKEN || "";

if (!/^[0-9a-fA-F-]{36}$/.test(databaseId) || !accountId || !apiToken) {
  throw new Error("STAGING_D1_VALIDATION_INPUT_MISSING");
}

const configPath = new URL("../wrangler.staging.toml", import.meta.url);
let config = await readFile(configPath, "utf8");
const placeholder = "REPLACE_WITH_NEW_STAGING_D1_DATABASE_ID";
const placeholderCount = config.split(placeholder).length - 1;
const databaseIdLines = [...config.matchAll(/^database_id\s*=\s*"([^"]+)"\s*$/gm)].map((match) => match[1]);
const configChecks = {
  workerName: config.includes('name = "myearning-trading-staging"'),
  databaseName: config.includes('database_name = "myearning-trading-staging"'),
  binding: config.includes('binding = "TRADING_DB"'),
  previewDatabase: config.includes('[[previews.d1_databases]]'),
  databaseIdLineCount: databaseIdLines.length === 2,
  placeholderCount: placeholderCount === 0 || placeholderCount === 2,
  resolvedIdsMatchSecret:
    placeholderCount === 2 || databaseIdLines.every((id) => id === databaseId),
};
const failedChecks = Object.entries(configChecks)
  .filter(([, passed]) => !passed)
  .map(([name]) => name);
if (failedChecks.length > 0) {
  throw new Error(`STAGING_WRANGLER_CONFIG_MISMATCH: ${failedChecks.join(",")}`);
}

const response = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database`,
  { headers: { Authorization: `Bearer ${apiToken}` } }
);
if (!response.ok) throw new Error("CLOUDFLARE_D1_LOOKUP_FAILED");
const payload = await response.json();
if (payload.success !== true || !Array.isArray(payload.result)) {
  throw new Error("CLOUDFLARE_D1_LOOKUP_INVALID");
}
const selected = payload.result.find((database) => database.uuid === databaseId);
if (!selected || selected.name !== "myearning-trading-staging" || selected.name === "myearning-agent") {
  throw new Error("D1_ID_IS_NOT_THE_NEW_TRADING_STAGING_DATABASE");
}

if (placeholderCount === 2) config = config.replaceAll(placeholder, databaseId);
await writeFile(configPath, config, "utf8");
console.log("Verified exact staging D1 identity and prepared isolated Wrangler config.");
