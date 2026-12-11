export function oauthConnectPage() {
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>MyEarning AI · Account connections</title>
<style>
:root{color-scheme:light}*{box-sizing:border-box}body{font:16px system-ui,-apple-system,sans-serif;background:#f5f6fb;color:#182033;margin:0;padding:24px}
main{max-width:520px;margin:7vh auto;background:white;padding:26px;border-radius:18px;box-shadow:0 8px 30px #18203312}
h1{font-size:24px;margin:0 0 8px}p{line-height:1.5;color:#596174}.hint{font-size:13px}
label{display:block;font-weight:600;margin:20px 0 7px}input{width:100%;padding:13px;border:1px solid #cbd1dc;border-radius:10px;font:inherit}
button{width:100%;padding:13px;border:0;border-radius:10px;background:#384bd8;color:white;font:600 15px system-ui;margin-top:12px}
button.secondary{background:#edf0ff;color:#2637a8}button:disabled{opacity:.55}
#status{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:18px;font-size:14px}
.item{padding:12px 0;border-top:1px solid #e7e9ef}.muted{color:#687086;font-size:13px}
</style></head><body><main>
<h1>Connect your accounts</h1><p>Sign in with your private MyEarning AI passphrase, then securely connect your YouTube channel or Gumroad seller account.</p>
<form id="login"><label for="phrase">MyEarning AI passphrase</label><input id="phrase" type="password" minlength="24" maxlength="128" autocomplete="current-password" required><button id="loginBtn">Sign in securely</button></form>
<section id="accounts" hidden><h2>Connected accounts</h2><div id="list"></div>
<button class="secondary" id="youtube">Connect YouTube</button><button class="secondary" id="gumroad">Connect Gumroad</button>
<p class="hint">Your session stays only in this page's memory and is not saved in browser storage. Connecting an account does not publish content.</p></section>
<div id="status" role="status" aria-live="polite"></div>
</main><script>
(() => {
 let sessionToken = "";
 const status = document.getElementById("status");
 const loginForm = document.getElementById("login");
 const accounts = document.getElementById("accounts");
 const list = document.getElementById("list");
 const say = value => { status.textContent = value; };
 async function api(path, options = {}) {
   const response = await fetch(path, { ...options, headers: {
     ...(options.headers || {}), ...(sessionToken ? { Authorization: "Bearer " + sessionToken } : {})
   }, cache: "no-store", credentials: "same-origin" });
   const data = await response.json().catch(() => ({}));
   if (!response.ok) throw new Error(data.error || "Request failed (" + response.status + ")");
   return data;
 }
 async function refresh() {
   const data = await api("/v2/publishing/connections");
   list.replaceChildren();
   if (!data.connections.length) {
     const empty = document.createElement("p"); empty.textContent = "No accounts connected yet."; list.append(empty);
   }
   for (const connection of data.connections) {
     const item = document.createElement("div"); item.className = "item";
     const name = document.createElement("strong");
     name.textContent = connection.platform === "youtube" ? "YouTube" : "Gumroad";
     const detail = document.createElement("div"); detail.className = "muted";
     detail.textContent = (connection.label || "Connected account") + " · " + connection.status;
     item.append(name, detail); list.append(item);
   }
 }
 loginForm.addEventListener("submit", async event => {
   event.preventDefault(); const button = document.getElementById("loginBtn"); button.disabled = true;
   say("Signing in…");
   try {
     const result = await fetch("/v1/auth/passphrase/login", {
       method: "POST", headers: { "content-type": "application/json" },
       body: JSON.stringify({ passphrase: document.getElementById("phrase").value }),
       cache: "no-store", credentials: "same-origin"
     });
     const data = await result.json().catch(() => ({}));
     if (!result.ok || !data.session?.token) throw new Error(data.error || "Sign-in failed");
     sessionToken = data.session.token;
     document.getElementById("phrase").value = "";
     loginForm.hidden = true; accounts.hidden = false;
     await refresh(); say("Signed in. Choose an account to connect.");
   } catch (error) { say(error.message || "Sign-in failed"); }
   finally { button.disabled = false; }
 });
 async function connect(platform, button) {
   button.disabled = true; say("Preparing secure " + platform + " authorization…");
   try {
     const data = await api("/v2/publishing/" + platform + "/connect", { method: "POST" });
     if (!data.authorizationUrl || !data.authorizationUrl.startsWith("https://")) throw new Error("Authorization URL was not returned");
     window.location.assign(data.authorizationUrl);
   } catch (error) { say(error.message || "Could not start connection"); button.disabled = false; }
 }
 document.getElementById("youtube").addEventListener("click", event => connect("youtube", event.currentTarget));
 document.getElementById("gumroad").addEventListener("click", event => connect("gumroad", event.currentTarget));
})();
</script></body></html>`, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}
