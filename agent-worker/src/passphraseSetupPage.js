export function passphraseSetupPage() {
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>MyEarning AI · First-time security setup</title>
<style>
:root{color-scheme:light}*{box-sizing:border-box}body{font:16px system-ui,-apple-system,sans-serif;background:#f5f6fb;color:#182033;margin:0;padding:20px}
main{max-width:560px;margin:5vh auto;background:#fff;padding:25px;border-radius:18px;box-shadow:0 8px 30px #18203312}
h1{font-size:24px;margin:0 0 8px}p{line-height:1.5;color:#596174}label{display:block;font-weight:600;margin:18px 0 7px}
input{width:100%;padding:13px;border:1px solid #cbd1dc;border-radius:10px;font:inherit}
button{width:100%;padding:13px;border:0;border-radius:10px;background:#384bd8;color:#fff;font:600 15px system-ui;margin-top:12px}
button:disabled{opacity:.55}.muted{font-size:13px;color:#687086}.secret{padding:12px;border:1px solid #dce1ec;border-radius:10px;margin:10px 0;overflow-wrap:anywhere;background:#fafbff}
#status{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:16px;font-size:14px}#results{margin-top:20px}
</style></head><body><main>
<h1>Secure first-time setup</h1>
<p>Sign in with your existing MyEarning AI owner email and password. The server will create three separate private passphrase accounts. Passphrases are generated in this browser and shown only once.</p>
<form id="login">
<label for="email">Owner email</label><input id="email" type="email" autocomplete="username" required>
<label for="password">Owner password</label><input id="password" type="password" autocomplete="current-password" required>
<button id="loginBtn">Sign in securely</button>
</form>
<section id="setup" hidden><p>Owner authentication verified. Generate and provision the three private passphrases below.</p>
<button id="provisionBtn">Generate secure passphrases & complete setup</button></section>
<section id="results" hidden><h2>Save these passphrases now</h2>
<p><strong>They cannot be retrieved later.</strong> Save each one privately and share the two friend passphrases only with their intended users through a secure channel.</p>
<div id="secrets"></div><button id="copyAll">Copy all three passphrases</button>
<p class="muted">Passphrase 1 belongs to your owner account and is used on the account connection page. Passphrases 2 and 3 are separate private accounts. This page does not store them in browser storage.</p>
<a href="/connect">Continue to Connect your accounts</a>
</section>
<div id="status" role="status" aria-live="polite"></div>
</main><script>
(() => {
 let sessionToken = "";
 let generated = [];
 const status = document.getElementById("status");
 const say = value => { status.textContent = value; };
 async function post(path, body) {
   const response = await fetch(path,{method:"POST",headers:{"content-type":"application/json",...(sessionToken?{Authorization:"Bearer "+sessionToken}:{})},body:JSON.stringify(body),cache:"no-store",credentials:"same-origin"});
   const data = await response.json().catch(()=>({}));
   if(!response.ok) throw new Error(data.error || "Request failed ("+response.status+")");
   return data;
 }
 function randomPhrase() {
   const bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
   let binary = ""; for(const byte of bytes) binary += String.fromCharCode(byte);
   return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
 }
 document.getElementById("login").addEventListener("submit",async event=>{
   event.preventDefault(); const button=document.getElementById("loginBtn"); button.disabled=true; say("Verifying owner account…");
   try {
     const data=await post("/v1/auth/login",{email:document.getElementById("email").value,password:document.getElementById("password").value});
     if(!data.session?.token) throw new Error("Owner session was not returned");
     sessionToken=data.session.token; document.getElementById("password").value="";
     document.getElementById("login").hidden=true; document.getElementById("setup").hidden=false;
     say("Owner sign-in successful. Continue with one-time setup.");
   } catch(error){say(error.message||"Sign-in failed");}
   finally{button.disabled=false;}
 });
 document.getElementById("provisionBtn").addEventListener("click",async event=>{
   const button=event.currentTarget; button.disabled=true; say("Generating passphrases and securely saving their hashes…");
   try {
     generated=[randomPhrase(),randomPhrase(),randomPhrase()];
     await post("/v1/auth/passphrase/setup",{passphrases:generated});
     const holder=document.getElementById("secrets"); holder.replaceChildren();
     generated.forEach((phrase,index)=>{
       const item=document.createElement("div"); item.className="secret";
       const heading=document.createElement("strong"); heading.textContent="Private account "+(index+1);
       const value=document.createElement("div"); value.textContent=phrase;
       item.append(heading,value); holder.append(item);
     });
     document.getElementById("setup").hidden=true; document.getElementById("results").hidden=false;
     say("Setup completed. Copy and save all three passphrases before leaving this page.");
   } catch(error){generated=[];say(error.message||"Setup failed");}
   finally{button.disabled=false;}
 });
 document.getElementById("copyAll").addEventListener("click",async()=>{
   try{await navigator.clipboard.writeText(generated.map((value,index)=>"Private account "+(index+1)+": "+value).join("\n"));say("All three passphrases copied. Store them securely.");}
   catch{say("Clipboard access unavailable. Select and copy each passphrase manually.");}
 });
})();
</script></body></html>`,{headers:{
 "content-type":"text/html; charset=utf-8","cache-control":"no-store, no-cache, must-revalidate",
 "referrer-policy":"no-referrer","x-content-type-options":"nosniff",
 "content-security-policy":"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
}});
}
