import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const screen = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/ExnessTradingStudioScreen.kt", import.meta.url), "utf8");

test("Android pins staging for debug and production for release builds", () => {
  const gradle = readFileSync(new URL("../../android-app/app/build.gradle.kts", import.meta.url), "utf8");
  assert.match(gradle, /AGENT_WORKER_URL.*myearning-ai-backend-staging\.digitalhisaab-app\.workers\.dev/);
  assert.match(gradle, /getByName\("release"\)[\s\S]*?AGENT_WORKER_URL.*myearning-ai-backend\.digitalhisaab-app\.workers\.dev/);
  assert.match(gradle, /buildConfigField\("String", "TRADING_WORKER_URL", "\\"https:\/\/myearning-trading-staging\.digitalhisaab-app\.workers\.dev\\""/);
  assert.match(gradle, /getByName\("release"\)[\s\S]*?buildConfigField\("String", "TRADING_WORKER_URL", "\\"https:\/\/myearning-trading-backend\.digitalhisaab-app\.workers\.dev\\""/);
  assert.match(screen, /fun workerUrl\(\): String = BuildConfig\.TRADING_WORKER_URL/);
  const connection = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/AgentConnection.kt", import.meta.url), "utf8");
  assert.match(connection, /fun endpoint\(\): String = BuildConfig\.AGENT_WORKER_URL/);
  assert.match(connection, /endpoint == BuildConfig\.AGENT_WORKER_URL/);
  assert.match(connection, /if \(BuildConfig\.TRADING_STAGING\) "\/v2\/trading\/staging\/identity-token" else "\/v2\/trading\/identity-token"/);
  assert.match(screen, /instanceFollowRedirects = false/);
  assert.doesNotMatch(screen, /fun setWorkerUrl|OutlinedTextField\(workerUrl/);
});

test("Trading UI state and async responses are isolated across MyEarning account switches", () => {
  assert.match(screen, /val executor = remember\(currentOwnerId\) \{ Executors\.newSingleThreadExecutor\(\) \}/);
  assert.match(screen, /DisposableEffect\(executor\) \{ onDispose \{ executor\.shutdownNow\(\) \} \}/);
  assert.equal((screen.match(/remember\(currentOwnerId\) \{ mutableStateOf/g) || []).length, 16);
  assert.match(screen, /fun postForCurrentOwner\(action: \(\) -> Unit\)/);
  assert.match(screen, /if \(AgentConnectionStore\(context\)\.userId\(\) == currentOwnerId\) action\(\)/);
  assert.equal((screen.match(/main\.post \{/g) || []).length, 1);
  assert.doesNotMatch(screen, /main\.post \{(?![\s\S]{0,160}AgentConnectionStore)/);
});

test("daily-risk UI discloses first-heartbeat baseline uncertainty and observed drawdown", () => {
  assert.match(screen, /Baseline status: .*baselineStatus/);
  assert.match(screen, /Observed drawdown check: .*observedDrawdownDecision/);
  assert.match(screen, /daily\.optString\("reason"\)/);
});

test("new account risk placeholders stay blank and cannot be owner-confirmed", () => {
  assert.ok(screen.includes('var riskPercent by remember(currentOwnerId) { mutableStateOf("") }'));
  assert.ok(screen.includes('var dailyLimit by remember(currentOwnerId) { mutableStateOf("") }'));
  assert.ok(screen.includes('val ownerConfigured = confirmed || version > 1'));
  assert.ok(screen.includes('if (!riskProfileConfirmed && riskProfileVersion > 1)'));
  assert.doesNotMatch(screen, /mutableStateOf\("0\.5"\)|mutableStateOf\("2"\)/);
});

test("Android Trading API refuses redirect-following for bearer credentials", () => {
  assert.equal((screen.match(/instanceFollowRedirects = false/g) || []).length, 2);
});

test("switching or creating an Exness account clears prior account snapshots and devices", () => {
  assert.equal((screen.match(/accountSnapshot = null; dailyRiskSnapshot = null; accountTelemetry = null; devices = emptyList\(\); pairingCode = ""/g) || []).length, 2);
  assert.match(screen, /Waiting for its own MT5 heartbeat/);
});

const connection = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/AgentConnection.kt", import.meta.url), "utf8");

test("Android revokes owner-bound Trading sessions before clearing on logout and account switch", () => {
  assert.match(connection, /if \(!previousAccountId\.isNullOrBlank\(\) && previousAccountId != accountId\) \{[\s\S]*?clearTradingSession\(\)/);
  assert.match(connection, /fun clear\(\): Boolean \{\s*val tradingRevoked = clearTradingSession\(\)/);
  assert.match(connection, /private fun clearTradingSession\(\): Boolean \{[\s\S]*?revokeTradingSessionForOwner\(context, ownerId\)/);
  assert.match(connection, /fun logout\(\): Boolean[\s\S]*?remoteLogoutConfirmed = store\.clear\(\) && remoteLogoutConfirmed/);
  assert.match(screen, /fun revokeSession\(\): Boolean = request\("\/v1\/session\/revoke", "POST", allowExpiredForRevocation = true\)\.optBoolean\("ok"\)/);
  assert.match(screen, /fun revocationToken\(\): String \{[\s\S]*?return decryptStoredToken\(\)/);
  assert.match(screen, /val bearer = if \(allowExpiredForRevocation\) store\.revocationToken\(\) else store\.sessionToken\(\)/);
  assert.match(screen, /internal fun revokeTradingSessionForOwner\(context: Context, ownerUserId: String\)/);
  const signOut = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/AgentConnectionScreen.kt", import.meta.url), "utf8");
  const passphraseGate = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/PassphraseGateScreen.kt", import.meta.url), "utf8");
  assert.match(signOut, /val signOutConfirmed = api\.logout\(\)[\s\S]*?val localSessionRemains = store\.isConfigured\(\)[\s\S]*?accountConnected = localSessionRemains[\s\S]*?configured = localSessionRemains/);
  assert.match(signOut, /if \(!localSessionRemains\) \{[\s\S]*?\} else \{[\s\S]*?Sign-out cleanup is incomplete[\s\S]*?retry Sign out/);
  assert.doesNotMatch(signOut, /else \{\s*accountConnected = false/);
  assert.match(passphraseGate, /Previous Trading session revoke could not be confirmed/);
  assert.match(connection, /getSharedPreferences\("exness_trading_session_v1", Context\.MODE_PRIVATE\)[\s\S]*?edit\(\)\.clear\(\)\.apply\(\)/);
  assert.match(connection, /deleteEntry\("myearning_exness_trading_session_v1"\)/);
});

test("failed Trading revocation preserves the local bearer and blocks account switch or logout", () => {
  assert.match(connection, /if \(!previousTradingSessionRevoked\) return false/);
  assert.match(connection, /if \(!tradingRevoked\) return false/);
  assert.match(connection, /if \(!tradingRevoked\) return false[\s\S]*?getSharedPreferences\("exness_trading_session_v1"/);
  assert.match(connection, /check\(previousTradingSessionRevoked\)[\s\S]*?Previous Trading session revoke could not be confirmed/);
});

const backupRules = readFileSync(new URL("../../android-app/app/src/main/res/xml/backup_rules.xml", import.meta.url), "utf8");
const extractionRules = readFileSync(new URL("../../android-app/app/src/main/res/xml/data_extraction_rules.xml", import.meta.url), "utf8");

test("encrypted Trading session preferences are excluded from Android backup and device transfer", () => {
  assert.match(backupRules, /exclude domain="sharedpref" path="exness_trading_session_v1.xml"/);
  assert.match(extractionRules, /<cloud-backup>[\s\S]*?exclude domain="sharedpref" path="exness_trading_session_v1.xml"/);
  assert.match(extractionRules, /<device-transfer>[\s\S]*?exclude domain="sharedpref" path="exness_trading_session_v1.xml"/);
});


const mainActivity = readFileSync(new URL("../../android-app/app/src/main/java/com/myearning/ai/MainActivity.kt", import.meta.url), "utf8");

test("adding Exness Trading Studio preserves all four existing Studio routes", () => {
  for (const route of ["Book Studio", "Product Studio", "Shorts Studio", "Long Video Studio"]) {
    assert.ok(mainActivity.includes('"'+route+'"'), "Missing existing route: " + route);
  }
  assert.match(mainActivity, /"Book Studio" -> AutonomousStudioScreen\("Book Publishing Studio"/);
  assert.match(mainActivity, /"Product Studio" -> AutonomousStudioScreen\("Digital Product Studio"/);
  assert.match(mainActivity, /"Shorts Studio" -> AutonomousStudioScreen\("YouTube Shorts Studio"/);
  assert.match(mainActivity, /"Long Video Studio" -> AutonomousStudioScreen\("YouTube Long Video Studio"/);
  assert.match(mainActivity, /"Exness Trading Studio" -> ExnessTradingStudioScreen/);
  assert.match(mainActivity, /"Studios" -> StudiosScreen\([\s\S]*?\{ page = "Trading" \}\)/);
});
