#property strict
#property version   "0.10"
#property description "Demo-only Exness MT5 account monitor. No order execution."

input string InpTradingWorkerUrl = "https://YOUR-TRADING-WORKER.workers.dev";
input string InpOneTimePairingCode = "";
input int    InpHeartbeatSeconds = 30;
input int    InpWebRequestTimeoutMs = 10000;

#define DEVICE_FILE "TradingDevice.dat"
#define HEARTBEAT_PATH "/v1/device/heartbeat"
#define PAIR_PATH "/v1/device/pair"

string g_device_token = "";
string g_signing_secret = "";
string g_worker_base_url = "";
long   g_sequence = 0;
int    g_timer_seconds = 30;
bool   g_ready = false;

int HexNibble(const ushort c)
{
   if(c >= '0' && c <= '9') return (int)(c - '0');
   if(c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
   if(c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
   return -1;
}

string BytesToHex(const uchar &data[])
{
   string out = "";
   for(int i = 0; i < ArraySize(data); i++)
      out += StringFormat("%02x", (int)data[i]);
   return out;
}

bool HexToBytes(const string hex, uchar &out[])
{
   int n = StringLen(hex);
   if(n <= 0 || (n % 2) != 0) return false;
   ArrayResize(out, n / 2);
   for(int i = 0; i < n; i += 2)
   {
      int hi = HexNibble(StringGetCharacter(hex, i));
      int lo = HexNibble(StringGetCharacter(hex, i + 1));
      if(hi < 0 || lo < 0) return false;
      out[i / 2] = (uchar)(hi * 16 + lo);
   }
   return true;
}

bool Utf8Bytes(const string value, uchar &out[])
{
   uchar temp[];
   int copied = StringToCharArray(value, temp, 0, WHOLE_ARRAY, CP_UTF8);
   if(copied <= 0) return false;
   int count = copied;
   if(temp[copied - 1] == 0) count--;
   if(count < 0) return false;
   ArrayResize(out, count);
   for(int i = 0; i < count; i++) out[i] = (uchar)temp[i];
   return true;
}

bool Sha256(const uchar &data[], uchar &digest[])
{
   uchar empty_key[];
   ArrayResize(empty_key, 0);
   int size = CryptEncode(CRYPT_HASH_SHA256, data, empty_key, digest);
   return (size == 32 && ArraySize(digest) == 32);
}

bool JoinBytes(const uchar &left[], const uchar &right[], uchar &joined[])
{
   int a = ArraySize(left);
   int b = ArraySize(right);
   if(ArrayResize(joined, a + b) != a + b) return false;
   for(int i = 0; i < a; i++) joined[i] = left[i];
   for(int j = 0; j < b; j++) joined[a + j] = right[j];
   return true;
}

bool HmacSha256(const string key_hex, const string message, string &signature_hex)
{
   uchar key[];
   uchar message_bytes[];
   if(!HexToBytes(key_hex, key) || ArraySize(key) > 64) return false;
   if(!Utf8Bytes(message, message_bytes)) return false;

   uchar key_block[];
   ArrayResize(key_block, 64);
   ArrayInitialize(key_block, 0);
   for(int i = 0; i < ArraySize(key); i++) key_block[i] = key[i];

   uchar inner_pad[], outer_pad[];
   ArrayResize(inner_pad, 64);
   ArrayResize(outer_pad, 64);
   for(int i = 0; i < 64; i++)
   {
      inner_pad[i] = (uchar)(key_block[i] ^ 0x36);
      outer_pad[i] = (uchar)(key_block[i] ^ 0x5c);
   }

   uchar inner_input[], inner_hash[], outer_input[], final_hash[];
   if(!JoinBytes(inner_pad, message_bytes, inner_input)) return false;
   if(!Sha256(inner_input, inner_hash)) return false;
   if(!JoinBytes(outer_pad, inner_hash, outer_input)) return false;
   if(!Sha256(outer_input, final_hash)) return false;
   signature_hex = BytesToHex(final_hash);
   return (StringLen(signature_hex) == 64);
}

bool HmacSelfTest()
{
   // RFC 4231 HMAC-SHA256 known-answer test.
   string key = "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b";
   string expected = "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7";
   string actual = "";
   if(!HmacSha256(key, "Hi There", actual) || actual != expected) return false;

   // Cross-language signed-heartbeat vector: exact UTF-8 body bytes and canonical LF separators.
   string vector_key = "1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f1f";
   string vector_body = "{\\"sequence\\":7,\\"accountMode\\":\\"demo\\",\\"symbol\\":\\"XAUUSDc\\",\\"currency\\":\\"USC\\",\\"balance\\":500.00,\\"equity\\":501.25,\\"margin\\":12.50,\\"freeMargin\\":488.75}";
   uchar body_bytes[], body_hash[];
   if(!Utf8Bytes(vector_body, body_bytes) || !Sha256(body_bytes, body_hash)) return false;
   string canonical = "POST\\n" + HEARTBEAT_PATH + "\\n1797960000\\n7\\n" + BytesToHex(body_hash);
   string vector_expected = "dab34b9374698c4315413462f20a822f00e1c082e0cd46faa0e4223dfa4b0c12";
   return (HmacSha256(vector_key, canonical, actual) && actual == vector_expected);
}

string JsonStringField(const string json, const string field)
{
   string needle = "\"" + field + "\":\"";
   int start = StringFind(json, needle);
   if(start < 0) return "";
   start += StringLen(needle);
   int finish = StringFind(json, "\"", start);
   if(finish < 0) return "";
   return StringSubstr(json, start, finish - start);
}

bool PostJson(const string path, const string json, const string extra_headers,
              string &response_text, int &http_status)
{
   uchar request_bytes[];
   if(!Utf8Bytes(json, request_bytes)) return false;
   char request_data[];
   ArrayResize(request_data, ArraySize(request_bytes));
   for(int i = 0; i < ArraySize(request_bytes); i++) request_data[i] = (char)request_bytes[i];

   char response_data[];
   string response_headers = "";
   string headers = "Content-Type: application/json\r\n" + extra_headers;
   ResetLastError();
   http_status = WebRequest("POST", g_worker_base_url + path, headers,
                            InpWebRequestTimeoutMs, request_data, response_data, response_headers);
   if(http_status == -1)
   {
      Print("Trading Worker request failed. Check MT5 URL allowlist and network. Error=", GetLastError());
      return false;
   }
   uchar response_bytes[];
   ArrayResize(response_bytes, ArraySize(response_data));
   for(int i = 0; i < ArraySize(response_data); i++) response_bytes[i] = (uchar)response_data[i];
   response_text = CharArrayToString(response_bytes, 0, -1, CP_UTF8);
   return true;
}

string TerminalFingerprint()
{
   string identity = IntegerToString((long)AccountInfoInteger(ACCOUNT_LOGIN)) + "|" +
                     AccountInfoString(ACCOUNT_SERVER) + "|" +
                     TerminalInfoString(TERMINAL_DATA_PATH);
   uchar bytes[], digest[];
   if(!Utf8Bytes(identity, bytes) || !Sha256(bytes, digest)) return "";
   return BytesToHex(digest);
}

bool SaveDevice()
{
   int handle = FileOpen(DEVICE_FILE, FILE_WRITE | FILE_TXT | FILE_ANSI);
   if(handle == INVALID_HANDLE) return false;
   FileWriteString(handle, g_device_token + "\r\n");
   FileWriteString(handle, g_signing_secret + "\r\n");
   FileWriteString(handle, IntegerToString(g_sequence) + "\r\n");
   FileFlush(handle);
   FileClose(handle);
   return true;
}

bool LoadDevice()
{
   int handle = FileOpen(DEVICE_FILE, FILE_READ | FILE_TXT | FILE_ANSI);
   if(handle == INVALID_HANDLE) return false;
   g_device_token = FileReadString(handle);
   g_signing_secret = FileReadString(handle);
   string seq = FileReadString(handle);
   FileClose(handle);
   if(StringLen(g_device_token) != 64 || StringLen(g_signing_secret) != 64) return false;
   uchar token_bytes[], secret_bytes[];
   if(!HexToBytes(g_device_token, token_bytes) || !HexToBytes(g_signing_secret, secret_bytes)) return false;
   g_sequence = (long)StringToInteger(seq);
   if(g_sequence < 0) g_sequence = 0;
   return true;
}

bool PairTerminal()
{
   if(StringLen(InpOneTimePairingCode) != 32)
   {
      Print("No saved device pairing found. Enter a fresh one-time pairing code in EA inputs.");
      return false;
   }
   string fingerprint = TerminalFingerprint();
   if(StringLen(fingerprint) != 64) return false;
   string body = "{\"pairingCode\":\"" + InpOneTimePairingCode +
                 "\",\"fingerprint\":\"" + fingerprint + "\"}";
   string response = "";
   int status = 0;
   if(!PostJson(PAIR_PATH, body, "", response, status)) return false;
   if(status != 201)
   {
      Print("MT5 device pairing rejected. HTTP status=", status);
      return false;
   }
   g_device_token = JsonStringField(response, "deviceToken");
   g_signing_secret = JsonStringField(response, "signingSecret");
   if(StringLen(g_device_token) != 64 || StringLen(g_signing_secret) != 64) return false;
   g_sequence = 0;
   if(!SaveDevice())
   {
      Print("Could not save device credentials in this terminal's private Files folder. Revoke this device pairing in the app.");
      g_device_token = "";
      g_signing_secret = "";
      return false;
   }
   Print("MT5 demo monitor paired. Device secrets were not printed.");
   return true;
}

bool SendHeartbeat()
{
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
   {
      Print("Safety stop: this EA supports DEMO accounts only. No heartbeat sent.");
      return false;
   }

   g_sequence++;
   if(!SaveDevice())
   {
      Print("Could not persist heartbeat sequence. Heartbeat skipped.");
      return false;
   }

   string symbol = Symbol();
   string currency = AccountInfoString(ACCOUNT_CURRENCY);
   string body = StringFormat(
      "{\"sequence\":%I64d,\"accountMode\":\"demo\",\"symbol\":\"%s\",\"currency\":\"%s\",\"balance\":%.2f,\"equity\":%.2f,\"margin\":%.2f,\"freeMargin\":%.2f}",
      g_sequence, symbol, currency,
      AccountInfoDouble(ACCOUNT_BALANCE),
      AccountInfoDouble(ACCOUNT_EQUITY),
      AccountInfoDouble(ACCOUNT_MARGIN),
      AccountInfoDouble(ACCOUNT_MARGIN_FREE)
   );

   datetime now = TimeGMT();
   string timestamp = IntegerToString((long)now);
   uchar body_bytes[], body_hash[];
   if(!Utf8Bytes(body, body_bytes) || !Sha256(body_bytes, body_hash)) return false;
   string canonical = "POST\n" + HEARTBEAT_PATH + "\n" + timestamp + "\n" +
                      IntegerToString(g_sequence) + "\n" + BytesToHex(body_hash);
   string signature = "";
   if(!HmacSha256(g_signing_secret, canonical, signature)) return false;

   string headers = "Authorization: Bearer " + g_device_token + "\r\n" +
                    "x-device-timestamp: " + timestamp + "\r\n" +
                    "x-device-signature: " + signature + "\r\n";
   string response = "";
   int status = 0;
   if(!PostJson(HEARTBEAT_PATH, body, headers, response, status)) return false;
   if(status != 200)
   {
      Print("Trading Worker heartbeat rejected. HTTP status=", status);
      return false;
   }
   Print("Demo account heartbeat accepted. Sequence=", g_sequence);
   return true;
}

int OnInit()
{
   g_worker_base_url = InpTradingWorkerUrl;
   while(StringLen(g_worker_base_url) > 0 &&
         StringSubstr(g_worker_base_url, StringLen(g_worker_base_url) - 1, 1) == "/")
      g_worker_base_url = StringSubstr(g_worker_base_url, 0, StringLen(g_worker_base_url) - 1);
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
   {
      Print("Safety stop: attach this monitor only to a broker DEMO account. No pairing or network request was made.");
      return INIT_FAILED;
   }
   if(StringFind(g_worker_base_url, "https://") != 0 ||
      StringFind(g_worker_base_url, "YOUR-TRADING-WORKER") >= 0)
   {
      Print("Set the isolated Trading Worker HTTPS base URL in EA inputs.");
      return INIT_PARAMETERS_INCORRECT;
   }
   // The HMAC known-answer test is mandatory and cannot be disabled.
   if(!HmacSelfTest())
   {
      Print("HMAC-SHA256 self-test failed. EA stopped.");
      return INIT_FAILED;
   }
   if(!LoadDevice() && !PairTerminal()) return INIT_FAILED;
   g_timer_seconds = InpHeartbeatSeconds;
   if(g_timer_seconds < 30) g_timer_seconds = 30;
   EventSetTimer(g_timer_seconds);
   g_ready = true;
   Print("Demo-only Trading monitor started. It cannot place, modify, or close trades.");
   SendHeartbeat();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   g_ready = false;
}

void OnTimer()
{
   if(g_ready) SendHeartbeat();
}

void OnTick()
{
   // Monitoring is timer-driven; no trading or order-management code exists here.
}
