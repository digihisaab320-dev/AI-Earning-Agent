import test from "node:test";
import assert from "node:assert/strict";
import { handleTradingRequest, verifyIdentityToken } from "../src/index.js";
const secret = "phase-one-test-secret-with-at-least-32-bytes";
const env = { TRADING_IDENTITY_HMAC_SECRET: secret, TRADING_TOKEN_ISSUER: "myearning-ai", TRADING_TOKEN_AUDIENCE: "xau-trading" };
function b64url(value) { return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url"); }
async function tokenFor(overrides = {}, signingSecret = secret) {
 const now = Math.floor(Date.now()/1000);
 const header = b64url({alg:"HS256",typ:"JWT"});
 const payload = b64url({iss:"myearning-ai",aud:"xau-trading",sub:"user-account-1",iat:now,exp:now+120,...overrides});
 const key = await crypto.subtle.importKey("raw",new TextEncoder().encode(signingSecret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const input = header+"."+payload;
 const signature = await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(input));
 return input+"."+Buffer.from(signature).toString("base64url");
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
test("valid signed token resolves only its subject identity",async()=>{
 const response=await handleTradingRequest(new Request("https://trading.test/v1/me",{headers:{authorization:"Bearer "+await tokenFor()}}),env);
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
