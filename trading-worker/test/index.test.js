import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest, readBoundedRequestText, verifyIdentityToken } from "../src/index.js";
import { createTradingIdentityToken } from "../../agent-worker/src/tradingIdentity.js";
const secret = "phase-one-test-secret-with-at-least-32-bytes";
const env = { TRADING_IDENTITY_HMAC_SECRET: secret, TRADING_TOKEN_ISSUER: "myearning-ai", TRADING_TOKEN_AUDIENCE: "xau-trading", TRADING_DEVICE_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" };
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

test("bounded request reader cancels an oversized streaming body without buffering it all",async()=>{
 let cancelled=false;
 const body=new ReadableStream({
  pull(controller){controller.enqueue(new Uint8Array(1024));},
  cancel(){cancelled=true;}
 });
 const result=await readBoundedRequestText({body},2048);
 assert.equal(result,null);
 assert.equal(cancelled,true);
});
test("bounded request reader accepts exact UTF-8 byte limit and rejects invalid UTF-8",async()=>{
 const encoder=new TextEncoder();
 const exact=encoder.encode("😀");
 assert.equal(await readBoundedRequestText({body:new Blob([exact]).stream()},4),"😀");
 await assert.rejects(()=>readBoundedRequestText({body:new Blob([new Uint8Array([0xff])]).stream()},4),/encoded data/);
});
const deviceSigningSecret = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
async function encryptedDeviceFixture() {
 const key=await crypto.subtle.importKey("raw",Buffer.from(env.TRADING_DEVICE_ENCRYPTION_KEY,"hex"),"AES-GCM",false,["encrypt"]);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,Buffer.from(deviceSigningSecret,"hex"));
 return {id:"device-1",account_id:"acct-1",owner_user_id:"user-account-1",signing_secret_ciphertext:Buffer.from(ciphertext).toString("hex"),signing_secret_iv:Buffer.from(iv).toString("hex")};
}
async function signedHeartbeatRequest(body, secretHex=deviceSigningSecret, timestamp=Math.floor(Date.now()/1000), signatureOverride=null) {
 const raw=JSON.stringify(body);
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
 const digestHex=Buffer.from(digest).toString("hex");
 const canonical="POST\n/v1/device/heartbeat\n"+timestamp+"\n"+body.sequence+"\n"+digestHex;
 const key=await crypto.subtle.importKey("raw",Buffer.from(secretHex,"hex"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signature=Buffer.from(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(canonical))).toString("hex");
 return new Request("https://trading.test/v1/device/heartbeat",{method:"POST",headers:{authorization:"Bearer "+"d".repeat(64),"content-type":"application/json","x-device-timestamp":String(timestamp),"x-device-signature":signatureOverride||signature},body:raw});
}
function mockDb({ existing = null, account = null, rows = [], device = null, changes = 1, batchResults = null, batchError = false, rateAttempts = 1 } = {}) {
 const calls = [];
 let insertedAccountId = null;
 return {
  calls,
  prepare(sql) {
   return { bind(...args) {
    return {
     sql, args,
     all: async () => { calls.push({kind:"all",sql,args}); return {results:rows}; },
     first: async () => {
      calls.push({kind:"first",sql,args});
      if (sql.includes("trading_sessions")) return {owner_user_id:"user-account-1"};
      if (sql.includes("trading_risk_profiles")) return {risk_percent:0.75,daily_loss_limit_percent:2.5,max_open_positions:2,enabled:0,updated_at:"2026-12-24T00:00:00.000Z",profile_version:2,confirmed_version:null,confirmed_at:null};
      if (sql.includes("trading_rate_limits")) return {attempts:rateAttempts};
      if (sql.includes("JOIN trading_accounts")) return device;
      if (sql.includes("pairing_code_hash")) return device;
      if (sql.includes("FROM trading_accounts WHERE id")) return {id:"acct-1"};
      if (sql.includes("request_key")) { const n=calls.filter(c=>c.kind==="first" && c.sql.includes("request_key")).length; return n===1 ? existing : (account ? {...account,id:insertedAccountId || account.id} : null); }
      return null;
     },
     run: async () => {
      calls.push({kind:"run",sql,args});
      if (sql.includes("INSERT OR IGNORE INTO trading_accounts")) insertedAccountId=args[0];
      return {success:true,meta:{changes}};
     }
    };
   }};
  },
  async batch(statements) {
   calls.push({kind:"batch",statementCount:statements.length,statements:statements.map(statement=>({sql:statement.sql,args:statement.args}))});
   if(batchError) throw new Error("SIMULATED_BATCH_FAILURE");
   if(statements[0]?.sql?.includes("INSERT OR IGNORE INTO trading_accounts")) insertedAccountId=statements[0].args[0];
   return batchResults || statements.map((_,index)=>({success:true,meta:{changes:index===0?changes:1}}));
  }
 };
}
test("worker exposes no order placement, execution, command-claim or trade-management routes",async()=>{
 for(const [method,path] of [
  ["POST","/v1/orders"],
  ["POST","/v1/execute"],
  ["POST","/v1/commands/claim"],
  ["POST","/v1/trades"],
  ["POST","/v1/accounts/acct-1/orders"],
  ["DELETE","/v1/positions/position-1"]
 ]){
  const response=await handleTradingRequest(new Request("https://trading.test"+path,{method}),env);
  assert.equal(response.status,404,method+" "+path+" must remain unavailable");
  assert.deepEqual(await response.json(),{error:"NOT_FOUND"});
 }
});
test("opaque Trading session can revoke only the presented active bearer",async()=>{
 const db=mockDb({changes:1});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/revoke",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,revoked:true,alreadyInactive:false,tradingExecutionEnabled:false});
 const update=db.calls.find(call=>call.kind==="run");
 assert.match(update.sql,/UPDATE trading_sessions SET revoked_at/);
 assert.doesNotMatch(update.sql,/owner_user_id|account_id/);
 const expectedHash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sessionToken))).toString("hex");
 assert.equal(update.args[1],expectedHash);
 assert.ok(Number.isFinite(Date.parse(update.args[0])));
 assert.ok(Number.isFinite(Date.parse(update.args[2])));
 assert.ok(Date.parse(update.args[2])>=Date.parse(update.args[0]));
});
test("Trading session revocation rejects missing bearer and treats repeated or expired tokens idempotently",async()=>{
 const missing=await handleTradingRequest(new Request("https://trading.test/v1/session/revoke",{method:"POST"}),{...env,TRADING_DB:mockDb()});
 assert.equal(missing.status,401);
 const repeated=await handleTradingRequest(new Request("https://trading.test/v1/session/revoke",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:mockDb({changes:0})});
 assert.equal(repeated.status,200);
 assert.deepEqual(await repeated.json(),{ok:true,revoked:false,alreadyInactive:true,tradingExecutionEnabled:false});
});
test("revoked Trading bearer can no longer resolve private identity",async()=>{
 const tokenHash=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sessionToken))).toString("hex");
 let revoked=false;
 const db={prepare(sql){return{bind(...args){return{
  run:async()=>{
   if(!sql.includes("UPDATE trading_sessions SET revoked_at")||args[1]!==tokenHash)return{meta:{changes:0}};
   revoked=true;return{meta:{changes:1}};
  },
  first:async()=>{
   if(!sql.includes("SELECT owner_user_id FROM trading_sessions"))throw new Error("Unexpected SQL: "+sql);
   return revoked?null:{owner_user_id:"user-account-1"};
  }
 };}};}};
 const revoke=await handleTradingRequest(new Request("https://trading.test/v1/session/revoke",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(revoke.status,200);
 const me=await handleTradingRequest(new Request("https://trading.test/v1/me",{
  headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(me.status,401);
 assert.deepEqual(await me.json(),{error:"UNAUTHORIZED"});
});
test("session revoke endpoint does not accept non-POST methods",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/revoke",{method:"GET"}),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,404);
});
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
test("identity exchange creates an opaque 15-minute session in the same D1 batch as jti consumption",async()=>{
 const db=mockDb({batchResults:[{success:true,meta:{changes:1}},{success:true,meta:{changes:1}}]});
 const identityToken=await tokenFor({jti:"exchange-jti-unique-0001"});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.match(body.accessToken,/^[a-f0-9]{64}$/);
 assert.notEqual(body.accessToken,identityToken);
 assert.equal(body.tokenType,"Bearer");
 assert.equal(Date.parse(body.expiresAt)-Date.now() > 14*60*1000,true);
 assert.equal(Date.parse(body.expiresAt)-Date.now() <= 15*60*1000,true);
 assert.equal(db.calls.filter(call=>call.kind==="batch").length,1);
 assert.equal(db.calls.find(call=>call.kind==="batch").statementCount,2);
 const cleanup=db.calls.filter(call=>call.kind==="run").map(call=>call.sql);
 assert.ok(cleanup.some(sql=>sql.includes("DELETE FROM trading_consumed_identity_tokens")));
 assert.ok(cleanup.some(sql=>sql.includes("DELETE FROM trading_sessions")));
});
test("identity session exchange is rate-limited per verified owner before session creation",async()=>{
 const db=mockDb({rateAttempts:11});
 const identityToken=await tokenFor({jti:"exchange-rate-limit-jti-0001"});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,429);
 assert.deepEqual(await response.json(),{error:"SESSION_EXCHANGE_RATE_LIMITED"});
 const rateInsert=db.calls.find(call=>call.kind==="first"&&call.sql.includes("INSERT INTO trading_rate_limits"));
 assert.ok(rateInsert);
 assert.equal(rateInsert.args[0],Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("identity-session-exchange\nuser-account-1"))).toString("hex"));
 assert.equal(db.calls.filter(call=>call.kind==="batch").length,0);
 assert.equal(db.calls.some(call=>call.sql?.includes("DELETE FROM trading_consumed_identity_tokens")),false);
});
test("identity session exchange fails closed when its rate-limit store is unavailable",async()=>{
 const db=mockDb();
 const prepare=db.prepare.bind(db);
 db.prepare=(sql)=>{
  if(sql.includes("INSERT INTO trading_rate_limits")) return {bind(){return{first:async()=>{throw new Error("RATE_LIMIT_STORE_DOWN");}}}};
  return prepare(sql);
 };
 const identityToken=await tokenFor({jti:"exchange-rate-limit-down-0001"});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"SESSION_EXCHANGE_RATE_LIMIT_UNAVAILABLE"});
 assert.equal(db.calls.filter(call=>call.kind==="batch").length,0);
});
test("identity assertion jti can be consumed only once across repeated exchange attempts",async()=>{
 const db=mockDb();
 let consumed=false;
 db.batch=async statements=>{
  db.calls.push({kind:"batch",statementCount:statements.length,statements:statements.map(statement=>({sql:statement.sql,args:statement.args}))});
  assert.equal(statements.length,2);
  assert.match(statements[0].sql,/INSERT INTO trading_consumed_identity_tokens/);
  assert.match(statements[1].sql,/INSERT INTO trading_sessions/);
  if(consumed) throw new Error("UNIQUE constraint failed: trading_consumed_identity_tokens.jti");
  consumed=true;
  return [{success:true,meta:{changes:1}},{success:true,meta:{changes:1}}];
 };
 const identityToken=await tokenFor({jti:"single-use-jti-replay-0001"});
 const request=()=>new Request("https://trading.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 });
 const first=await handleTradingRequest(request(),{...env,TRADING_DB:db});
 assert.equal(first.status,200);
 const second=await handleTradingRequest(request(),{...env,TRADING_DB:db});
 assert.equal(second.status,401);
 assert.deepEqual(await second.json(),{error:"IDENTITY_TOKEN_ALREADY_USED_OR_INVALID"});
 assert.equal(db.calls.filter(call=>call.kind==="batch").length,2);
});
test("identity exchange fails closed when atomic jti/session batch fails",async()=>{
 const db=mockDb({batchError:true});
 const identityToken=await tokenFor({jti:"exchange-jti-failure-0001"});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,401);
 assert.deepEqual(await response.json(),{error:"IDENTITY_TOKEN_ALREADY_USED_OR_INVALID"});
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
test("staging identity assertions cannot be exchanged by production and vice versa",async()=>{
 const stagingSecret="staging-only-secret-with-at-least-32-bytes";
 const stagingEnv={...env,TRADING_IDENTITY_HMAC_SECRET:stagingSecret,TRADING_TOKEN_AUDIENCE:"xau-trading-staging"};
 const stagingToken=await tokenFor({aud:"xau-trading-staging"},stagingSecret);
 const productionToken=await tokenFor({aud:"xau-trading"});
 assert.equal(await verifyIdentityToken(stagingToken,env),null);
 assert.equal(await verifyIdentityToken(productionToken,stagingEnv),null);
 assert.ok(await verifyIdentityToken(stagingToken,stagingEnv));
 assert.ok(await verifyIdentityToken(productionToken,env));
});
test("rejects future-issued, malformed-jti, and non-string-subject identity assertions",async()=>{
 const now=Math.floor(Date.now()/1000);
 for(const claims of [
  {iat:now+31,exp:now+60},
  {jti:"short"},
  {jti:"contains spaces and is invalid"},
  {sub:42},
  {sub:""}
 ]) assert.equal(await verifyIdentityToken(await tokenFor(claims),env),null);
});
test("JWT issued-at and expiry claims must be numeric safe integers",async()=>{
 const now=Math.floor(Date.now()/1000);
 for(const claims of [
  {iat:String(now)},
  {exp:String(now+60)},
  {iat:now+0.5},
  {exp:Number.MAX_SAFE_INTEGER+1}
 ]) assert.equal(await verifyIdentityToken(await tokenFor(claims),env),null);
});

test("rejects unsupported JWT headers and malformed token segment counts",async()=>{
 const valid=await tokenFor();
 const [header,payload,signature]=valid.split(".");
 const noneHeader=b64url({alg:"none",typ:"JWT"});
 const wrongTypeHeader=b64url({alg:"HS256",typ:"JWE"});
 assert.equal(await verifyIdentityToken(noneHeader+"."+payload+"."+signature,env),null);
 assert.equal(await verifyIdentityToken(wrongTypeHeader+"."+payload+"."+signature,env),null);
 assert.equal(await verifyIdentityToken(valid+".extra",env),null);
 assert.equal(await verifyIdentityToken(header+"."+payload+".AA",env),null);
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
 const created={id:"server-account-id",broker:"exness",account_type:"standard",display_label:"Friend account",trading_symbol:null,status:"pending"};
 const db=mockDb({existing:null,account:created});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json","idempotency-key":"request-key-00000001"},
  body:JSON.stringify({owner_user_id:"victim-user",broker:"other",displayLabel:"Friend account"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,201);
 const batch=db.calls.find(c=>c.kind==="batch" && c.statementCount===2);
 assert.ok(batch,"account and default risk profile must be created in one D1 transaction");
 assert.equal(batch.statements[0].args[1],"user-account-1");
 assert.equal(batch.statements[0].args[2],"Friend account");
 assert.equal(batch.statements[0].args.includes("victim-user"),false);
 assert.match(batch.statements[1].sql,/INSERT OR IGNORE INTO trading_risk_profiles.*SELECT id/);
});
test("account and risk profile creation fail together when the D1 transaction fails",async()=>{
 const db=mockDb({batchError:true});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json","idempotency-key":"request-key-00000002"},
  body:JSON.stringify({displayLabel:"Atomic test"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.equal(db.calls.filter(call=>call.kind==="batch").length,1);
 assert.equal(db.calls.some(call=>call.kind==="run"),false);
 assert.equal(db.calls.filter(call=>call.kind==="first" && call.sql.includes("request_key")).length,1);
});
test("account creation requires an idempotency key",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:"{}"
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,400);
 assert.equal(db.calls.filter(c=>c.kind==="run" || c.kind==="all").length,0);
});
test("risk profile updates are owner-scoped and reject another owner's account",async()=>{
 for(const changes of [1,0]){
  const calls=[];
  const db={prepare(sql){return {bind(...args){return {sql,args,first:async()=>{
   calls.push({kind:"first",sql,args});
   if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
   if(sql.includes("trading_risk_profiles"))return {risk_percent:0.75,daily_loss_limit_percent:3,max_open_positions:2,enabled:0,updated_at:"2026-12-24T00:00:00.000Z",profile_version:2,confirmed_version:null,confirmed_at:null};
   return null;
  }};}};},async batch(statements){calls.push({kind:"batch",statements:statements.map(x=>({sql:x.sql,args:x.args}))});return [{success:true,meta:{changes}},{success:true,meta:{changes}}];}};
  const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-target/risk-profile",{method:"PUT",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({riskPercent:0.75,dailyLossLimitPercent:3,maxOpenPositions:2,owner_user_id:"victim-user"})}),{...env,TRADING_DB:db});
  const batch=calls.find(call=>call.kind==="batch");
  assert.ok(batch);
  assert.match(batch.statements[0].sql,/owner_user_id = \?/);
  assert.deepEqual(batch.statements[0].args.slice(-3),["acct-target","acct-target","user-account-1"]);
  assert.equal(batch.statements[0].args.includes("victim-user"),false);
  if(changes===1){assert.equal(response.status,200);assert.equal((await response.json()).riskProfile.riskPercent,0.75);}
  else {assert.equal(response.status,404);assert.deepEqual(await response.json(),{error:"ACCOUNT_NOT_FOUND"});}
 }
});
test("account APIs reject unauthenticated requests and missing database",async()=>{
 const unauthorized=await handleTradingRequest(new Request("https://trading.test/v1/accounts"),{...env,TRADING_DB:mockDb()});
 assert.equal(unauthorized.status,401);
 const unavailable=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{headers:{authorization:"Bearer "+sessionToken}}),env);
 assert.equal(unavailable.status,401);
});

test("owner can create a short-lived one-time device pairing code",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/device-pairings",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({label:"My MT5"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,201);
 const body=await response.json();
 assert.match(body.pairingCode,/^[a-f0-9]{32}$/);
 assert.ok(Date.parse(body.expiresAt)>Date.now());
 const insert=db.calls.find(call=>call.sql.includes("INSERT INTO trading_ea_devices"));
 assert.ok(insert);
 assert.equal(insert.args[2],"My MT5");
});
test("pairing-code creation prunes expired rate-limit buckets",async()=>{
 const db=mockDb({rateAttempts:1});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/device-pairings",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},
  body:JSON.stringify({label:"My MT5"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,201);
 const cleanup=db.calls.find(call=>call.kind==="run" && call.sql.includes("DELETE FROM trading_rate_limits"));
 assert.ok(cleanup);
 assert.equal(cleanup.args[0] < Math.floor(Date.now()/1000),true);
});
test("pairing-code creation is rate limited per owner account",async()=>{
 const db=mockDb({rateAttempts:6});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/device-pairings",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({label:"My MT5"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,429);
 assert.equal((await response.json()).error,"PAIRING_RATE_LIMITED");
 assert.equal(db.calls.some(call=>call.sql.includes("INSERT INTO trading_ea_devices")),false);
 assert.ok(db.calls.some(call=>call.sql.includes("trading_rate_limits")));
});
test("pairing-code creation fails closed when the rate-limit store is unavailable",async()=>{
 const db=mockDb();
 const prepare=db.prepare.bind(db);
 db.prepare=(sql)=>{
  if(sql.includes("INSERT INTO trading_rate_limits")) return {bind(){return{first:async()=>{throw new Error("RATE_LIMIT_STORE_DOWN");}}}};
  return prepare(sql);
 };
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/device-pairings",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({label:"My MT5"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"PAIRING_RATE_LIMIT_UNAVAILABLE"});
 assert.equal(db.calls.some(call=>call.sql.includes("INSERT INTO trading_ea_devices")),false);
});
test("device pairing claims are rate limited by client IP before code lookup",async()=>{
 const db=mockDb({rateAttempts:21});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.9"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,429);
 assert.equal((await response.json()).error,"PAIRING_RATE_LIMITED");
 assert.equal(db.calls.some(call=>call.sql.includes("pairing_code_hash = ?")),false);
});
test("device pairing fails closed when Cloudflare client IP is unavailable",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.equal((await response.json()).error,"CLIENT_IP_UNAVAILABLE");
 assert.equal(db.calls.length,0);
});
test("device pairing rate limit hashes the Cloudflare connecting IP header",async()=>{
 const db=mockDb({rateAttempts:21});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.12"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,429);
 const rateCall=db.calls.find(call=>call.kind==="first" && call.sql.includes("trading_rate_limits"));
 const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("device-pair-claim\n203.0.113.12"));
 assert.equal(rateCall.args[0],Buffer.from(digest).toString("hex"));
});
test("device pairing claim fails closed when the rate-limit store is unavailable",async()=>{
 const db=mockDb();
 const prepare=db.prepare.bind(db);
 db.prepare=(sql)=>{
  if(sql.includes("INSERT INTO trading_rate_limits")) return {bind(){return{first:async()=>{throw new Error("RATE_LIMIT_STORE_DOWN");}}}};
  return prepare(sql);
 };
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.19"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.deepEqual(await response.json(),{error:"PAIRING_RATE_LIMIT_UNAVAILABLE"});
 assert.equal(db.calls.some(call=>call.sql.includes("pairing_code_hash = ?")),false);
});
test("pairing JSON enforces the byte limit for multibyte UTF-8",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64),padding:"😀".repeat(600)})
 }),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,400);
 assert.equal((await response.json()).error,"PAIRING_DATA_INVALID");
});
test("heartbeat enforces its byte limit for multibyte UTF-8",async()=>{
 const body={sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500,padding:"😀".repeat(1100)};
 const response=await handleTradingRequest(await signedHeartbeatRequest(body),{...env,TRADING_DB:mockDb({device:await encryptedDeviceFixture()})});
 assert.equal(response.status,413);
 assert.equal((await response.json()).error,"REQUEST_TOO_LARGE");
});
test("device pairing fails safely before rate limiting when encryption key is missing or malformed",async()=>{
 const db=mockDb();
 for (const key of [undefined,"not-a-32-byte-hex-key"]) {
  const configured={...env,TRADING_DB:db};
  if (key === undefined) delete configured.TRADING_DEVICE_ENCRYPTION_KEY;
  else configured.TRADING_DEVICE_ENCRYPTION_KEY=key;
  const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
   method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
  }),configured);
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,"DEVICE_ENCRYPTION_NOT_CONFIGURED");
 }
 assert.equal(db.calls.length,0);
});

test("device pairing claim is one-time and returns a device token",async()=>{
 const db=mockDb({device:{id:"device-1",account_id:"acct-1"}});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.10"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,201);
 const body=await response.json();
 assert.equal(body.deviceId,"device-1");
 assert.match(body.deviceToken,/^[a-f0-9]{64}$/);
 assert.match(body.signingSecret,/^[a-f0-9]{64}$/);
 const claim=db.calls.find(call=>call.sql.includes("signing_secret_ciphertext"));
 assert.ok(claim);
 assert.equal(claim.args[2].length,96);
 assert.equal(claim.args[3].length,24);
 assert.equal(claim.args.includes(body.signingSecret),false);
 assert.ok(db.calls.some(call=>call.sql.includes("pairing_code_hash = NULL")));
});
test("device pairing rejects an already claimed code",async()=>{
 const db=mockDb({device:{id:"device-1",account_id:"acct-1"},changes:0});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/device/pair",{
  method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"203.0.113.11"},
  body:JSON.stringify({pairingCode:"a".repeat(32),fingerprint:"b".repeat(64)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,409);
});
test("heartbeat accepts increasing sequence and persists only account snapshot",async()=>{
 const db=mockDb({device:await encryptedDeviceFixture()});
 const response=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500}),{...env,TRADING_DB:db});
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 assert.equal((await response.json()).tradingExecutionEnabled,false);
 assert.ok(db.calls.some(call=>call.kind==="batch" && call.statementCount===5));
 const batch = db.calls.find(call=>call.kind==="batch");
 assert.match(batch.statements[1].sql,/ON CONFLICT\(account_id\) DO UPDATE/);
 assert.match(batch.statements[3].sql,/trading_daily_risk_state/);
 assert.match(batch.statements[3].sql,/MAX\(trading_daily_risk_state\.max_daily_loss_percent/);
 assert.match(batch.statements[4].sql,/trading_day_utc < date\('now', '-90 days'\)/);
 assert.equal(db.calls.some(call=>call.kind==="run" && call.sql.includes("INSERT INTO trading_account_snapshots")),false);
});
test("heartbeat accepts margin-call snapshots where margin exceeds equity",async()=>{
 const db=mockDb({device:await encryptedDeviceFixture()});
 const response=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:40,margin:50,freeMargin:-10}),{...env,TRADING_DB:db});
 assert.equal(response.status,200,JSON.stringify(await response.clone().json()));
 assert.equal((await response.json()).accepted,true);
});
test("heartbeat rejects replayed or too-frequent sequence",async()=>{
 const db=mockDb({device:await encryptedDeviceFixture(),changes:0});
 const response=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSD",currency:"USD",balance:20,equity:20,margin:0,freeMargin:20}),{...env,TRADING_DB:db});
 assert.equal(response.status,409);
 assert.ok(db.calls.some(call=>call.kind==="batch" && call.statementCount===5));
});
test("heartbeat batch failure returns 503 without accepting a partial snapshot",async()=>{
 const db=mockDb({device:await encryptedDeviceFixture(),batchError:true});
 const response=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500}),{...env,TRADING_DB:db});
 assert.equal(response.status,503);
 assert.ok(db.calls.some(call=>call.kind==="batch" && call.statementCount===5));
 assert.equal(db.calls.some(call=>call.kind==="run"),false);
});
test("heartbeat batch gates snapshot and account updates when sequence compare fails",async()=>{
 const db=mockDb({device:await encryptedDeviceFixture(),changes:0});
 const response=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500}),{...env,TRADING_DB:db});
 assert.equal(response.status,409);
});
test("heartbeat rejects real-account and non-XAUUSD snapshots",async()=>{
 const fixture=await encryptedDeviceFixture();
 for(const body of [
  {sequence:1,accountMode:"real",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500},
  {sequence:1,accountMode:"demo",symbol:"EURUSD",currency:"USD",balance:500,equity:500,margin:0,freeMargin:500}
 ]){
  const response=await handleTradingRequest(await signedHeartbeatRequest(body),{...env,TRADING_DB:mockDb({device:fixture})});
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"HEARTBEAT_DATA_INVALID");
 }
});

test("legacy heartbeat rejects negative balance or non-positive equity before any database access",async()=>{
 for(const body of [
  {sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:-1,equity:500,margin:0,freeMargin:500},
  {sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:0,margin:0,freeMargin:500},
  {sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:-1,margin:0,freeMargin:500}
 ]){
  const db=mockDb({device:await encryptedDeviceFixture()});
  const response=await handleTradingRequest(await signedHeartbeatRequest(body),{...env,TRADING_DB:db});
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"ACCOUNT_SNAPSHOT_INVALID");
  assert.equal(db.calls.length,0);
 }
});

test("heartbeat rejects inconsistent account snapshot and missing device token",async()=>{
 const invalid=await handleTradingRequest(await signedHeartbeatRequest({sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:10,equity:10,margin:-1,freeMargin:0}),{...env,TRADING_DB:mockDb({device:await encryptedDeviceFixture()})});
 assert.equal(invalid.status,400);
 const unauthorized=await handleTradingRequest(new Request("https://trading.test/v1/device/heartbeat",{method:"POST"}),{...env,TRADING_DB:mockDb()});
 assert.equal(unauthorized.status,401);
});

test("account owner can revoke an EA device and its token",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/devices/device-1/revoke",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{revoked:true,deviceId:"device-1"});
 const revoke=db.calls.find(call=>call.kind==="run" && call.sql.includes("SET status = 'revoked'"));
 assert.ok(revoke);
 assert.equal(revoke.args[1],"device-1");
 assert.equal(revoke.args[3],"user-account-1");
});
test("device revocation cannot affect another owner's account",async()=>{
 const db=mockDb({changes:0});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-other/devices/device-1/revoke",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,404);
});
 
test("device list returns only devices belonging to the requested owner account",async()=>{
 const db=mockDb({rows:[{id:"device-1",device_label:"My MT5",status:"active",account_id:"acct-1"}]});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/devices",{
  headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{devices:[{id:"device-1",device_label:"My MT5",status:"active",account_id:"acct-1"}]});
 const query=db.calls.find(call=>call.kind==="all");
 assert.match(query.sql,/a\.owner_user_id = \?/);
 assert.equal(query.args[0],"acct-1");
 assert.equal(query.args[1],"user-account-1");
});
test("device list rejects unauthenticated and cross-owner account requests",async()=>{
 const unauthorized=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/devices"),{...env,TRADING_DB:mockDb()});
 assert.equal(unauthorized.status,401);
 const db=mockDb({rows:[],changes:0});
 const missing=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-other/devices",{
  headers:{authorization:"Bearer "+sessionToken}
 }),{...env,TRADING_DB:db});
 assert.equal(missing.status,200);
 assert.deepEqual(await missing.json(),{devices:[]});
 assert.equal(db.calls.find(call=>call.kind==="all").args[1],"user-account-1");
});

test("heartbeat rejects missing, stale and invalid device signatures before changing state",async()=>{
 const body={sequence:1,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500};
 const db=mockDb({device:await encryptedDeviceFixture()});
 const missing=await handleTradingRequest(new Request("https://trading.test/v1/device/heartbeat",{method:"POST",headers:{authorization:"Bearer "+"d".repeat(64)},body:JSON.stringify(body)}),{...env,TRADING_DB:db});
 assert.equal(missing.status,401);
 const stale=await handleTradingRequest(await signedHeartbeatRequest(body,deviceSigningSecret,Math.floor(Date.now()/1000)-120),{...env,TRADING_DB:db});
 assert.equal(stale.status,401);
 const invalid=await handleTradingRequest(await signedHeartbeatRequest(body,deviceSigningSecret,Math.floor(Date.now()/1000),"0".repeat(64)),{...env,TRADING_DB:db});
 assert.equal(invalid.status,401);
 assert.equal(db.calls.some(call=>call.sql.includes("SET last_sequence")),false);
});

test("heartbeat sequence update is conditional on active token so concurrent revocation blocks snapshot writes",async()=>{
 const body={sequence:2,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500};
 const db=mockDb({device:await encryptedDeviceFixture(),batchResults:[
  {success:true,meta:{changes:0}},
  {success:true,meta:{changes:0}},
  {success:true,meta:{changes:0}},
  {success:true,meta:{changes:0}},
  {success:true,meta:{changes:0}}
 ]});
 const response=await handleTradingRequest(await signedHeartbeatRequest(body),{...env,TRADING_DB:db});
 assert.equal(response.status,409);
 assert.deepEqual(await response.json(),{error:"HEARTBEAT_REPLAY_OR_TOO_FREQUENT"});
 const batch=db.calls.find(call=>call.kind==="batch");
 assert.ok(batch);
 assert.match(batch.statements[0].sql,/token_hash = \? AND status = 'active'/);
 assert.match(batch.statements[0].sql,/last_sequence < \?/);
 assert.match(batch.statements[1].sql,/WHERE changes\(\) = 1/);
 assert.equal(batch.statements.length,5);
});
test("revoked EA device token cannot submit another heartbeat",async()=>{
 const body={sequence:2,accountMode:"demo",symbol:"XAUUSDc",currency:"USC",balance:500,equity:500,margin:0,freeMargin:500};
 const db=mockDb({device:null});
 const response=await handleTradingRequest(
  await signedHeartbeatRequest(body,deviceSigningSecret,Math.floor(Date.now()/1000)),
  {...env,TRADING_DB:db}
 );
 assert.equal(response.status,401);
 assert.deepEqual(await response.json(),{error:"DEVICE_UNAUTHORIZED"});
 assert.equal(db.calls.some(call=>call.sql.includes("SET last_sequence")),false);
});

test("latest account snapshot is owner-scoped and never enables execution",async()=>{
 const calls=[];
 const snapshot={balance:500,equity:501.25,margin:12.5,free_margin:488.75,currency:"USC",observed_at:"2026-12-22T00:00:00.000Z"};
 const db={prepare(sql){return {bind(...args){return {first:async()=>{calls.push({sql,args});return sql.includes("trading_sessions")?{owner_user_id:"user-account-1"}:snapshot;}};}};}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/snapshot",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{snapshot,snapshotStale:true,tradingExecutionEnabled:false});
 const ownerScopedRead=calls.find(call=>call.sql.includes("trading_account_snapshots"));
 assert.deepEqual(ownerScopedRead.args,["acct-1","user-account-1"]);
 assert.match(ownerScopedRead.sql,/a\.owner_user_id = \?/);
});
test("snapshot endpoint marks missing or older-than-90-second data stale",async()=>{
 const db=mockDb({snapshot:{balance:500,equity:501,margin:12,free_margin:489,currency:"USC",observed_at:new Date(Date.now()-120000).toISOString()}});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/snapshot",{headers:{Authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 const body=await response.json();
 assert.equal(body.snapshotStale,true);
 assert.equal(body.tradingExecutionEnabled,false);
});
test("snapshot endpoint marks implausibly future-dated data stale",async()=>{
 const db=mockDb({snapshot:{balance:500,equity:501,margin:12,free_margin:489,currency:"USC",observed_at:new Date(Date.now()+120000).toISOString()}});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/snapshot",{headers:{Authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 const body=await response.json();
 assert.equal(body.snapshotStale,true);
 assert.equal(body.tradingExecutionEnabled,false);
});
test("latest account snapshot rejects unauthenticated requests",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/snapshot"),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,401);
});
test("account telemetry read is owner-scoped and returns freshness for positions and symbol metadata",async()=>{
 const calls=[];
 const positions=[{broker_position_id:"42",symbol:"XAUUSD",side:"buy",volume:0.01,open_price:2300,stop_loss:2290,opened_at:"2026-12-22T00:00:00.000Z",current_price:2301,observed_at:new Date().toISOString()}];
 const metadata={symbol:"XAUUSD",digits:2,tick_size:0.01,tick_value_per_lot:1,volume_min:0.01,volume_step:0.01,volume_max:100,bid:2300,ask:2300.01,spread_ticks:1,observed_at:new Date().toISOString()};
 const db={prepare(sql){return {bind(...args){return {
  all:async()=>{calls.push({kind:"all",sql,args});return {results:positions};},
  first:async()=>{calls.push({kind:"first",sql,args});if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};if(sql.includes("trading_symbol_metadata"))return metadata;return null;}
 };}};}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/telemetry",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.positions.length,1);
 assert.equal(body.positionsStale,false);
 assert.equal(body.symbolMetadata.symbol,"XAUUSD");
 assert.equal(body.symbolMetadataStale,false);
 assert.equal(body.tradingExecutionEnabled,false);
 for(const call of calls.filter(call=>call.sql.includes("trading_open_positions")||call.sql.includes("trading_symbol_metadata"))){
  assert.deepEqual(call.args,["acct-1","user-account-1"]);
  assert.match(call.sql,/a\.owner_user_id = \?/);
 }
});
test("empty complete positions snapshot is fresh when its broker heartbeat metadata is fresh",async()=>{
 const metadata={symbol:"XAUUSD",observed_at:new Date().toISOString()};
 const db={prepare(sql){return {bind(){return {
  all:async()=>({results:[]}),
  first:async()=>sql.includes("trading_sessions")?{owner_user_id:"user-account-1"}:metadata
 };}};}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/telemetry",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.deepEqual(body.positions,[]);
 assert.equal(body.positionsStale,false);
 assert.equal(body.symbolMetadataStale,false);
});
test("account telemetry read marks missing, stale and future-dated telemetry untrusted",async()=>{
 const stale={broker_position_id:"42",observed_at:new Date(Date.now()-120000).toISOString()};
 const future={symbol:"XAUUSD",observed_at:new Date(Date.now()+120000).toISOString()};
 const db={prepare(sql){return {bind(){return {
  all:async()=>({results:[stale]}),
  first:async()=>sql.includes("trading_sessions")?{owner_user_id:"user-account-1"}:future
 };}};}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/telemetry",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 const body=await response.json();
 assert.equal(body.positionsStale,true);
 assert.equal(body.symbolMetadataStale,true);
 assert.equal(body.tradingExecutionEnabled,false);
});
test("account telemetry read rejects unauthenticated requests",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/telemetry"),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,401);
});
test("daily risk endpoint exposes first-heartbeat drawdown but keeps the unverified baseline fail-closed",async()=>{
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {first:async()=>{
  calls.push({sql,args});
  if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
  return {daily_loss_limit_percent:2,trading_day_utc:"2026-12-23",starting_equity:500,current_equity:489,max_daily_loss_percent:2.2,observed_at:new Date().toISOString()};
 }};}}}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/daily-risk",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.dailyRisk.decision,"NO_TRADE");
 assert.equal(body.dailyRisk.reason,"DAILY_RISK_BASELINE_UNVERIFIED");
 assert.equal(body.dailyRisk.baselineStatus,"first_heartbeat_unverified");
 assert.equal(body.dailyRisk.observedDrawdownDecision,"NO_TRADE");
 assert.equal(body.dailyRisk.observedDrawdownReason,"DAILY_LOSS_LIMIT_REACHED");
 assert.equal(body.dailyRisk.maxDailyLossPercent,2.2);
 const query=calls.find(call=>call.sql.includes("trading_daily_risk_state"));
 assert.ok(query);
 assert.ok(query.sql.includes("a.owner_user_id = ?"));
 assert.deepEqual(query.args,["acct-1","user-account-1"]);
});
test("daily risk endpoint does not treat a small first-heartbeat drawdown as a verified day loss",async()=>{
 const db = {
  prepare(sql) {
   return { bind() {
    return { first: async () => {
     if (sql.includes("trading_sessions")) return { owner_user_id: "user-account-1" };
     return { daily_loss_limit_percent: 2, trading_day_utc: "2026-12-23", starting_equity: 500,
      current_equity: 499, max_daily_loss_percent: 0.2, observed_at: new Date().toISOString() };
    }};
   }};
  }
 };
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/daily-risk",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 const risk=(await response.json()).dailyRisk;
 assert.equal(risk.decision,"NO_TRADE");
 assert.equal(risk.reason,"DAILY_RISK_BASELINE_UNVERIFIED");
 assert.equal(risk.observedDrawdownDecision,"RISK_WITHIN_LIMITS");
 assert.equal(risk.baselineStatus,"first_heartbeat_unverified");
});
test("daily risk endpoint fails closed before a positive day-start equity baseline exists",async()=>{
 const db={prepare(sql){return {bind(){return {first:async()=>sql.includes("trading_sessions")?{owner_user_id:"user-account-1"}:{daily_loss_limit_percent:1,trading_day_utc:null,max_daily_loss_percent:null}};}}}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/daily-risk",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.dailyRisk.decision,"NO_TRADE");
 assert.equal(body.dailyRisk.reason,"DAILY_RISK_BASELINE_UNAVAILABLE");
});
test("daily risk endpoint never carries yesterday's baseline into the new UTC day",async()=>{
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {first:async()=>{
  calls.push({sql,args});
  if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
  // Simulate the D1 LEFT JOIN for the current UTC day: yesterday's row exists,
  // but it must not be selected as today's opening-equity baseline.
  if(sql.includes("d.trading_day_utc = date('now')")) {
   return {daily_loss_limit_percent:2,trading_day_utc:null,starting_equity:null,current_equity:null,max_daily_loss_percent:null,observed_at:null};
  }
  return {daily_loss_limit_percent:2,trading_day_utc:"2026-12-26",starting_equity:500,current_equity:490,
   max_daily_loss_percent:2,observed_at:new Date().toISOString()};
 }};}}}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/daily-risk",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const risk=(await response.json()).dailyRisk;
 assert.equal(risk.decision,"NO_TRADE");
 assert.equal(risk.reason,"DAILY_RISK_BASELINE_UNAVAILABLE");
 assert.equal(risk.baselineStatus,"unavailable");
 const query=calls.find(call=>call.sql.includes("trading_daily_risk_state"));
 assert.ok(query);
 assert.match(query.sql,/d\.trading_day_utc = date\('now'\)/);
 assert.match(query.sql,/a\.owner_user_id = \?/);
 assert.deepEqual(query.args,["acct-1","user-account-1"]);
});
test("daily risk endpoint fails closed when the last signed heartbeat is stale",async()=>{
 const db={prepare(sql){return {bind(){return {first:async()=>sql.includes("trading_sessions")?{owner_user_id:"user-account-1"}:{daily_loss_limit_percent:2,trading_day_utc:"2026-12-23",starting_equity:500,current_equity:500,max_daily_loss_percent:0,observed_at:new Date(Date.now()-120000).toISOString()}};}}}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/daily-risk",{headers:{authorization:"Bearer "+sessionToken}}),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 assert.equal((await response.json()).dailyRisk.reason,"DAILY_RISK_DATA_STALE");
});
test("risk profile update increments version, invalidates confirmation and keeps execution disabled",async()=>{
 const db=mockDb({changes:1});
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile",{
  method:"PUT",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},
  body:JSON.stringify({riskPercent:0.75,dailyLossLimitPercent:2.5,maxOpenPositions:2,enabled:true,confirmed:true})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.riskProfile.riskPercent,0.75);
 assert.equal(body.riskProfile.confirmed,false);
 assert.equal(body.riskProfile.profileVersion,2);
 assert.equal(body.riskProfile.enabled,false);
 assert.equal(body.tradingExecutionEnabled,false);
 const batch=db.calls.find(call=>call.kind==="batch");
 assert.equal(batch.statementCount,2);
 assert.match(batch.statements[0].sql,/profile_version = COALESCE/);
 assert.match(batch.statements[0].sql,/confirmed_version = NULL, confirmed_at = NULL/);
 assert.match(batch.statements[0].sql,/enabled = 0/);
 assert.match(batch.statements[0].sql,/owner_user_id = \?/);
 assert.match(batch.statements[1].sql,/risk_profile_saved_unconfirmed/);
 assert.equal(batch.statements[0].args[0],0.75);
 assert.equal(batch.statements[0].args[1],2.5);
 assert.equal(batch.statements[0].args.at(-1),"user-account-1");
});
test("risk profile update cannot modify another owner's account",async()=>{
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {sql,args,first:async()=>{
  if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
  if(sql.includes("SELECT 1 AS ok FROM trading_accounts"))return null;
  return null;
 }};}};},async batch(statements){calls.push(...statements.map(x=>({sql:x.sql,args:x.args})));return [{success:true,meta:{changes:0}},{success:true,meta:{changes:0}}];}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/other-owner-account/risk-profile",{method:"PUT",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({riskPercent:1,dailyLossLimitPercent:2,maxOpenPositions:1})}),{...env,TRADING_DB:db});
 assert.equal(response.status,404);assert.equal((await response.json()).error,"ACCOUNT_NOT_FOUND");
 assert.equal(calls.length,2);assert.match(calls[0].sql,/owner_user_id = \?/);assert.equal(calls[0].args.at(-1),"user-account-1");
});
test("unconfigured schema placeholder risk profile cannot be owner-confirmed",async()=>{
  let riskProfileTouched=false;
  let batchTouched=false;
  const db={
   prepare(sql){
    return {bind(){return {first:async()=>{
     if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
     riskProfileTouched=true;
     return null;
    }};}};
   },
   async batch(){batchTouched=true;throw new Error("placeholder confirmation must not write");}
  };
  const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile/confirm",{
   method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({profileVersion:1})
  }),{...env,TRADING_DB:db});
  assert.equal(response.status,409);
  assert.equal((await response.json()).error,"RISK_PROFILE_OWNER_CHOICE_REQUIRED");
  assert.equal(riskProfileTouched,false);
  assert.equal(batchTouched,false);
});

test("owner confirms only the exact current risk profile version and execution stays disabled",async()=>{
 const calls=[];
 const db={prepare(sql){return {bind(...args){return {sql,args,
  first:async()=>{calls.push({kind:"first",sql,args});
   if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
   if(sql.includes("SELECT 1 AS ok FROM trading_accounts"))return {ok:1};
   if(sql.includes("trading_risk_profiles"))return {risk_percent:0.75,daily_loss_limit_percent:2.5,max_open_positions:2,enabled:0,updated_at:"now",profile_version:4,confirmed_version:4,confirmed_at:"2026-12-24T00:00:00.000Z"};
   return null;
  }
 };}};},
 async batch(statements){calls.push({kind:"batch",statements:statements.map(x=>({sql:x.sql,args:x.args}))});return [{success:true,meta:{changes:1}},{success:true,meta:{changes:1}}]}};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile/confirm",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({profileVersion:4})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.riskProfile.confirmed,true);
 assert.equal(body.riskProfile.profileVersion,4);
 assert.equal(body.riskProfile.enabled,false);
 assert.equal(body.tradingExecutionEnabled,false);
 const batch=calls.find(x=>x.kind==="batch");
 assert.match(batch.statements[0].sql,/profile_version = \\?/);
 assert.match(batch.statements[0].sql,/enabled = 0/);
 assert.match(batch.statements[1].sql,/risk_profile_owner_confirmed/);
});

test("stale owner risk confirmation is rejected with conflict",async()=>{
 const db={
  prepare(sql){
   return {bind(){return {first:async()=>{
    if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
    if(sql.includes("SELECT 1 AS ok FROM trading_accounts"))return {ok:1};
    return null;
   }};}};
  },
  async batch(){return [{success:true,meta:{changes:0}},{success:true,meta:{changes:0}}]}
 };
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile/confirm",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify({profileVersion:3})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,409);
 assert.equal((await response.json()).error,"RISK_PROFILE_VERSION_CONFLICT");
});
test("risk confirmation rejects client-supplied owner identity before database writes",async()=>{
 let confirmationQueryTouched=false;
 const db={prepare(sql){
  return {bind(){return {first:async()=>{
   if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
   confirmationQueryTouched=true;
   throw new Error("confirmation query must not run for extra identity fields");
  }};}};
 }};
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile/confirm",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},
  body:JSON.stringify({profileVersion:4,ownerUserId:"another-user"})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,400);
 assert.equal((await response.json()).error,"RISK_PROFILE_CONFIRMATION_INVALID");
 assert.equal(confirmationQueryTouched,false);
});

test("risk confirmation cannot be applied to an account owned by another identity",async()=>{
 const calls=[];
 const db={
  prepare(sql){return {bind(...args){return {sql,args,first:async()=>{
   calls.push({kind:"first",sql,args});
   if(sql.includes("trading_sessions"))return {owner_user_id:"user-account-1"};
   if(sql.includes("SELECT 1 AS ok FROM trading_accounts"))return null;
   return null;
  }};}};},
  async batch(statements){
   calls.push({kind:"batch",statements:statements.map(s=>({sql:s.sql,args:s.args}))});
   return [{success:true,meta:{changes:0}},{success:true,meta:{changes:0}}];
  }
 };
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/other-owner-account/risk-profile/confirm",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},
  body:JSON.stringify({profileVersion:4})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,404);
 assert.equal((await response.json()).error,"ACCOUNT_NOT_FOUND");
 const batch=calls.find(c=>c.kind==="batch");
 assert.ok(batch);
 assert.match(batch.statements[0].sql,/owner_user_id = \\?/);
 assert.ok(batch.statements[0].args.includes("user-account-1"));
 assert.match(batch.statements[1].sql,/owner_user_id = \\?/);
 assert.ok(batch.statements[1].args.includes("user-account-1"));
});

test("risk profile update rejects unsafe values without touching the database",async()=>{
 let touched=false;
 const db={prepare(sql){if(sql.includes("trading_sessions"))return {bind(){return {first:async()=>({owner_user_id:"user-account-1"})}}};touched=true;throw new Error("risk profile query must not run for invalid values");}};
 for(const body of [
  {riskPercent:0,dailyLossLimitPercent:2,maxOpenPositions:1},
  {riskPercent:0.009,dailyLossLimitPercent:2,maxOpenPositions:1},
  {riskPercent:100.01,dailyLossLimitPercent:2,maxOpenPositions:1},
  {riskPercent:0.5,dailyLossLimitPercent:0.009,maxOpenPositions:1},
  {riskPercent:0.5,dailyLossLimitPercent:100.01,maxOpenPositions:1},
  {riskPercent:0.5,dailyLossLimitPercent:2,maxOpenPositions:4}
 ]){
  const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile",{
   method:"PUT",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},body:JSON.stringify(body)
  }),{...env,TRADING_DB:db});
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"RISK_PROFILE_INVALID");
 }
 assert.equal(touched,false);
});
test("risk profile accepts the documented inclusive 0.01 to 100 percent boundaries",async()=>{
 for(const values of [
  {riskPercent:0.01,dailyLossLimitPercent:100,maxOpenPositions:1},
  {riskPercent:100,dailyLossLimitPercent:0.01,maxOpenPositions:3}
 ]){
  const db=mockDb();
  const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile",{
   method:"PUT",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json"},
   body:JSON.stringify(values)
  }),{...env,TRADING_DB:db});
  assert.equal(response.status,200);
  const batch=db.calls.find(call=>call.kind==="batch");
  assert.ok(batch);
  assert.equal(batch.statements[0].args[0],values.riskPercent);
  assert.equal(batch.statements[0].args[1],values.dailyLossLimitPercent);
 }
});

test("risk profile endpoint rejects unauthenticated access",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts/acct-1/risk-profile"),{...env,TRADING_DB:mockDb()});
 assert.equal(response.status,401);
});

test("account creation enforces a UTF-8 byte limit before database writes",async()=>{
 const db=mockDb();
 const response=await handleTradingRequest(new Request("https://trading.test/v1/accounts",{
  method:"POST",headers:{authorization:"Bearer "+sessionToken,"content-type":"application/json","idempotency-key":"request-key-oversized"},
  body:JSON.stringify({displayLabel:"Safe label",padding:"x".repeat(3000)})
 }),{...env,TRADING_DB:db});
 assert.equal(response.status,400);
 assert.equal((await response.json()).error,"INVALID_JSON");
 assert.equal(db.calls.some(call=>call.kind==="batch" || call.kind==="run" || call.kind==="all"),false);
});

test("actual Agent Worker issuer tokens verify in the Trading Worker for staging and production audiences",async()=>{
 const now=1_800_000_000;
 const issuerEnv={TRADING_IDENTITY_HMAC_SECRET:secret,TRADING_TOKEN_ISSUER:"myearning-ai"};
 const stagingIssued=await createTradingIdentityToken({id:"owner-staging-01"},issuerEnv,now,{environment:"staging"});
 const stagingVerifier={...env,TRADING_TOKEN_AUDIENCE:"xau-trading-staging"};
 const stagingIdentity=await verifyIdentityToken(stagingIssued.token,stagingVerifier,now);
 assert.equal(stagingIdentity.userId,"owner-staging-01");
 assert.equal(stagingIdentity.expiresAt,now+60);
 assert.equal(await verifyIdentityToken(stagingIssued.token,env,now),null,"staging assertion must not verify for production audience");

 const productionIssued=await createTradingIdentityToken({id:"owner-production-01"},issuerEnv,now);
 const productionIdentity=await verifyIdentityToken(productionIssued.token,env,now);
 assert.equal(productionIdentity.userId,"owner-production-01");
 assert.equal(await verifyIdentityToken(productionIssued.token,stagingVerifier,now),null,"production assertion must not verify for staging audience");
});

test("synthetic staging handoff exchanges one identity assertion for an owner-scoped session end to end",async()=>{
 const db=mockDb({batchResults:[{success:true,meta:{changes:1}},{success:true,meta:{changes:1}}]});
 const identityToken=await tokenFor({aud:"xau-trading-staging",jti:"synthetic-e2e-staging-0001"});
 const stagingEnv={...env,TRADING_TOKEN_AUDIENCE:"xau-trading-staging",TRADING_DB:db};
 const exchange=await handleTradingRequest(new Request("https://trading-staging.test/v1/session/exchange",{
  method:"POST",headers:{authorization:"Bearer "+identityToken}
 }),stagingEnv);
 assert.equal(exchange.status,200);
 const issued=await exchange.json();
 assert.match(issued.accessToken,/^[a-f0-9]{64}$/);
 assert.notEqual(issued.accessToken,identityToken);
 const me=await handleTradingRequest(new Request("https://trading-staging.test/v1/me",{
  headers:{authorization:"Bearer "+issued.accessToken}
 }),stagingEnv);
 assert.equal(me.status,200);
 assert.deepEqual(await me.json(),{userId:"user-account-1",tradingExecutionEnabled:false});
 const batch=db.calls.find(call=>call.kind==="batch");
 assert.ok(batch,"identity consumption and session issuance must use one atomic D1 batch");
 assert.equal(batch.statementCount,2);
 assert.match(batch.statements[0].sql,/trading_consumed_identity_tokens/);
 assert.match(batch.statements[1].sql,/trading_sessions/);
 assert.equal(batch.statements[1].args.includes(issued.accessToken),false,"raw bearer must never be persisted");
});
