import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest } from "../src/index.js";

const owners = [
  { id: "owner-alpha", token: "a".repeat(64), account: "acct-alpha", device: "device-alpha" },
  { id: "owner-bravo", token: "b".repeat(64), account: "acct-bravo", device: "device-bravo" },
  { id: "owner-charlie", token: "c".repeat(64), account: "acct-charlie", device: "device-charlie" }
];
const accounts = owners.map((owner) => ({
  id: owner.account, broker: "exness", account_type: "standard",
  display_label: owner.id, trading_symbol: "XAUUSD", status: "demo_connected"
}));
const devices = owners.map((owner) => ({
  id: owner.device, device_label: owner.id + " MT5", status: "active",
  account_id: owner.account
}));
const profiles = owners.map((owner) => ({
  account_id: owner.account, risk_percent: 0.5, daily_loss_limit_percent: 2,
  max_open_positions: 2, enabled: 0, updated_at: "2026-12-31T00:00:00.000Z",
  profile_version: 2, confirmed_version: null, confirmed_at: null
}));

async function tokenHash(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function multiOwnerDb() {
  const sessions = new Map();
  for (const owner of owners) sessions.set(await tokenHash(owner.token), owner.id);
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return { bind(...args) {
        return {
          sql, args,
          first: async () => {
            calls.push({ method: "first", sql, args });
            if (sql.includes("FROM trading_sessions")) {
              return { owner_user_id: sessions.get(args[0]) || null };
            }
            if (sql.includes("FROM trading_risk_profiles")) {
              const accountOwner = owners.find((owner) => owner.account === args[0]);
              if (!accountOwner || accountOwner.id !== args[1]) return null;
              return profiles.find((profile) => profile.account_id === args[0]) || null;
            }
            return null;
          },
          all: async () => {
            calls.push({ method: "all", sql, args });
            if (sql.includes("FROM trading_accounts WHERE owner_user_id = ?")) {
              return { results: accounts.filter((account) =>
                owners.find((owner) => owner.account === account.id)?.id === args[0]) };
            }
            if (sql.includes("FROM trading_ea_devices")) {
              const owner = owners.find((candidate) => candidate.account === args[0]);
              return { results: owner && owner.id === args[1]
                ? devices.filter((device) => device.account_id === args[0]) : [] };
            }
            return { results: [] };
          }
        };
      }};
    }
  };
}

test("three independent session owners cannot list, read risk settings, or enumerate devices belonging to another owner", async () => {
  const db = await multiOwnerDb();
  const env = { TRADING_DB: db };
  for (const owner of owners) {
    const headers = { authorization: "Bearer " + owner.token };
    const list = await handleTradingRequest(new Request("https://trading.test/v1/accounts", { headers }), env);
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).accounts.map((account) => account.id), [owner.account]);

    const ownRisk = await handleTradingRequest(new Request(
      "https://trading.test/v1/accounts/" + owner.account + "/risk-profile", { headers }
    ), env);
    assert.equal(ownRisk.status, 200);
    assert.equal((await ownRisk.json()).riskProfile.riskPercent, 0.5);

    const ownDevices = await handleTradingRequest(new Request(
      "https://trading.test/v1/accounts/" + owner.account + "/devices", { headers }
    ), env);
    assert.equal(ownDevices.status, 200);
    assert.deepEqual((await ownDevices.json()).devices.map((device) => device.id), [owner.device]);

    for (const other of owners.filter((candidate) => candidate.id !== owner.id)) {
      const foreignRisk = await handleTradingRequest(new Request(
        "https://trading.test/v1/accounts/" + other.account + "/risk-profile", { headers }
      ), env);
      assert.equal(foreignRisk.status, 404, owner.id + " must not read " + other.id + " risk profile");
      assert.deepEqual(await foreignRisk.json(), { error: "ACCOUNT_NOT_FOUND" });

      const foreignDevices = await handleTradingRequest(new Request(
        "https://trading.test/v1/accounts/" + other.account + "/devices", { headers }
      ), env);
      assert.equal(foreignDevices.status, 200);
      assert.deepEqual((await foreignDevices.json()).devices, []);
    }
  }
  assert.ok(db.calls.some((call) => call.sql.includes("a.owner_user_id = ?")));
});
