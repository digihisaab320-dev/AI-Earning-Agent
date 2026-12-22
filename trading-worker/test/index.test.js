import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest, verifyIdentityToken } from "../src/index.js";
const secret = "phase-one-test-secret-with-at-least-32-bytes";
const env = { TRADING_IDENTITY_HMAC_SECRET: secret, TRADING_TOKEN_ISSUER: "myearning-ai", TRADING_TOKEN_AUDIENCE: "xau-trading" };
const sessionToken = "a".repeat(64);
function b64url(value) { return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url"); }
async function tokenFor(overrides = {}, signingSecret = secret) {
 const now = Math.floor(Date.now()/1000);
 const header = b64url({alg:"HS256",typ:"JWT"});
 const payload = b64url({iss:"myearning-ai",aud:"xau-trading",sub:"user-account-1",iat:now,exp:now+120,jti:"test-jti-unique-00000001",...overrides});
 const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(signingSecret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const input = header+"."+payload;
 const signature = await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(input));
 return input+"."+Buffer.from(signature).toString("base64url");
}
function mockDb({ existing = null, account = null, rows = [] } = {}) {
 const calls = [];
 let insertedAccountId = null;
 return {
  calls,
  prepare(sql) {
   return { bind(...args) {
    return {
     all: async () => { calls.push({kind:"all",sql,args}); return {results:rows}; },
     first: async () => {
      calls.push({kind:"first",sql,args});
      if (sql.includes("trading_sessions")) return {owner_user_id:"user-account-1"};
      if (sql.includes("request_key")) { const n=calls.filter(c=>c.kind==="first" && c.sql.includes("request_key")).length; return n===1 ? existing : (account ? {...account,id:insertedAccountId || account.id} : null); }
      return null;
     },
     run: async () => {
      calls.push({kind:"run",sql,args});
      if (sql.includes("INSERT OR IGNORE INTO trading_accounts")) insertedAccountId=args[0];
      return {success:true};
     }
    };
   }};
  }
 };
}
test("health endpoint reports execution disabled",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/health"),{});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,service:"myearning-trading-worker",tradingExecutionEnabled:false});
});
test("private identity endpoint rejects missing and malformed bearer tokens",async()=>{
 for(const authorization of [null,"Bearer bad.token"]){
  const response=await handleTradingRequest(new Request("https://trading.test/v1/me",{headers:authorization?{authorization}:{}}),env);
  assert.equal(response.status,401);
 }
});
test("raw identity assertion is not accepted as a reusable session",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/me",{headers:{authorization:"Bearer "+await tokenFor()}}),env);
 assert.equal(response.status,401);
});
test("opaque session resolves its owner identity",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/me",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{userId:"user-account-1",tradingExecutionEnabled:false});
});
test("rejects wrong issuer, audience, expired token and excessive lifetime",async()=>{
 const now=Math.floor(Date.now()/1000);
 for(const claims of [{iss:"attacker"},{aud:"existing-api"},{exp:now-1},{exp:now+600}])
  assert.equal(await verifyIdentityToken(await tokenFor(claims),env),null);
});
test("rejects tampered payload and token signed with another secret",async()=>{
 const [header,payload,signature]=(await tokenFor()).split(".");
 const tampered=header+"."+b64url({sub:"other-user"})+"."+signature;
 assert.equal(await verifyIdentityToken(tampered,env),null);
 assert.equal(await verifyIdentityToken(await tokenFor({},"different-secret-with-at-least-32-bytes"),env),null);
});
test("rejects weak or missing signing secret",async()=>{
 const token=await tokenFor();
 assert.equal(await verifyIdentityToken(token,{...env,TRADING_IDENTITY_HMAC_SECRET:"short"}),null);
 assert.equal(await verifyIdentityToken(token,{}),null);
});
test("unknown routes do not expose trading operations",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/orders",{method:"POST"}),env);
 assert.equal(response.status,404);
});
test("account listing is always scoped to the signed-in owner",async()=>{
 const db=mockDb({rows:[{id:"acct-1",display_label:"Account 1"}]});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const ownerQuery=db.calls.find(call=>call.kind==="all");
 assert.equal(ownerQuery.args[0],"user-account-1");
 assert.match(ownerQuery.sql,/WHERE owner_user_id = \?/);
 assert.deepEqual(await response.json(),{accounts:[{id:"acct-1",display_label:"Account 1"}]});
});
test("account creation ignores client owner and broker fields and uses signed identity",async()=>{
 const created={id:"server-account-id",broker:"exness",account_type:"standard_cent",display_label:"Friend account",trading_symbol:null,status:"pending"};
 const db=mockDb({existing:null,account:created});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json","idempotency-key":"request-key-00000001"},
  body:JSON.stringify({owner_user_id:"victim-user",broker:"other",displayLabel:"Friend account"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,201);
 const insert=db.calls.find(c=>c.kind==="run" && c.sql.includes("INSERT OR IGNORE INTO trading_accounts"));
 assert.equal(insert.args[1],"user-account-1");
 assert.equal(insert.args[2],"Friend account");
 assert.equal(insert.args.includes("victim-user"),false);
 assert.equal(db.calls.some(c=>c.sql.includes("INSERT OR IGNORE INTO trading_risk_profiles")),true);
});
test("account creation requires an idempotency key",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:"{}"
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,400);
 assert.equal(db.calls.filter(c=>c.kind==="run" || c.kind==="all").length,0);
});
test("account APIs reject unauthenticated requests and missing database",async()=>{
 const unauthorized=await handleTradingRequest(new Request("https://trading.test/v1/accounts"),{...env,TRADING_DB:mockDb()});
 assert.equal(unauthorized.status,401);
 const unavailable=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{headers:{authorization:"Bearer "+sessionToken}}),env);
 assert.equal(unavailable.status,401);
});
