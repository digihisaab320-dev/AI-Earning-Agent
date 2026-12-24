#property strict
#property version   "1.000"
#property description "Demo-only Exness MT5 account monitor. No order execution."

input string InpTradingWorkerUrl = "https://myearning-trading-staging.digitalhisaab-app.workers.dev";
input string InpOneTimePairingCode = "";
input int    InpHeartbeatSeconds = 30;
input int    InpWebRequestTimeoutMs = 10000;

#define TRUSTED_STAGING_WORKER_BASE_URL "https://myearning-trading-staging.digitalhisaab-app.workers.dev"
#define TRUSTED_PRODUCTION_WORKER_BASE_URL "https://myearning-trading-backend.digitalhisaab-app.workers.dev"
#define HEARTBEAT_V1_PATH "/v1/device/heartbeat"
#define HEARTBEAT_PATH "/v2/device/heartbeat"
#define PAIR_PATH "/v1/device/pair"

bool IsTrustedWorkerUrl(const string url)
{
   // Exact host allowlist only. No wildcard, custom host, HTTP, or URL path is accepted.
   return (url == TRUSTED_STAGING_WORKER_BASE_URL || url == TRUSTED_PRODUCTION_WORKER_BASE_URL);
}

bool IsXauUsdSymbol(const string symbol)
{
   string normalized = symbol;
   StringToUpper(normalized);
   return (StringFind(normalized, "XAUUSD") == 0);
}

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
   string vector_body = "{\"sequence\":7,\"accountMode\":\"demo\",\"symbol\":\"XAUUSDc\",\"currency\":\"USC\",\"balance\":500.00,\"equity\":501.25,\"margin\":12.50,\"freeMargin\":488.75}";
   uchar body_bytes[], body_hash[];
   if(!Utf8Bytes(vector_body, body_bytes) || !Sha256(body_bytes, body_hash)) return false;
   string canonical = "POST\n" + HEARTBEAT_V1_PATH + "\n1797960000\n7\n" + BytesToHex(body_hash);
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
   // Credentials remain memory-only. A terminal restart requires a fresh pairing code.
   Print("MT5 demo monitor paired for this terminal session. Secrets remain memory-only and were not printed.");
   return true;
}

bool BuildTelemetryV2Body(string &body)
{
   string symbol = Symbol();
   if(!IsXauUsdSymbol(symbol)) return false;
   double tick_size = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_SIZE);
   double tick_value = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_VALUE_LOSS);
   if(tick_value <= 0) tick_value = SymbolInfoDouble(symbol, SYMBOL_TRADE_TICK_VALUE);
   double volume_min = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MIN);
   double volume_step = SymbolInfoDouble(symbol, SYMBOL_VOLUME_STEP);
   double volume_max = SymbolInfoDouble(symbol, SYMBOL_VOLUME_MAX);
   double bid = SymbolInfoDouble(symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(symbol, SYMBOL_ASK);
   int digits = (int)SymbolInfoInteger(symbol, SYMBOL_DIGITS);
   if(tick_size <= 0 || tick_value <= 0 || volume_min <= 0 || volume_step <= 0 ||
      volume_max <= 0 || bid <= 0 || ask < bid || digits < 0 || digits > 8)
   {
      Print("Safety stop: broker XAUUSD contract metadata is incomplete. No heartbeat sent.");
      return false;
   }

   int total = PositionsTotal();
   if(total > 50)
   {
      Print("Safety stop: more than 50 open positions; complete snapshot limit exceeded.");
      return false;
   }

   string positions_json = "[";
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) return false;
      string position_symbol = PositionGetString(POSITION_SYMBOL);
      if(position_symbol != symbol)
      {
         Print("Safety stop: another symbol has an open position; exposure cannot be evaluated safely.");
         return false;
      }
      ENUM_POSITION_TYPE position_type = (ENUM_POSITION_TYPE)PositionGetInteger(POSITION_TYPE);
      string side = "";
      if(position_type == POSITION_TYPE_BUY) side = "buy";
      else if(position_type == POSITION_TYPE_SELL) side = "sell";
      else return false;

      ulong identifier = (ulong)PositionGetInteger(POSITION_IDENTIFIER);
      double volume = PositionGetDouble(POSITION_VOLUME);
      double open_price = PositionGetDouble(POSITION_PRICE_OPEN);
      double stop_loss = PositionGetDouble(POSITION_SL);
      double current_price = PositionGetDouble(POSITION_PRICE_CURRENT);
      long opened_at = (long)PositionGetInteger(POSITION_TIME);
      if(identifier == 0 || volume <= 0 || open_price <= 0 || stop_loss < 0 ||
         current_price <= 0 || opened_at <= 0)
      {
         Print("Safety stop: open position lacks required volume, price, stop-loss or timestamp.");
         return false;
      }
      if(stop_loss > 0 && ((side == "buy" && stop_loss >= open_price) ||
         (side == "sell" && stop_loss <= open_price)))
      {
         Print("Safety stop: an open position has an invalid stop-loss direction.");
         return false;
      }

      if(i > 0) positions_json += ",";
      positions_json += "{";
      positions_json += "\"positionId\":\"" + IntegerToString((long)identifier) + "\",";
      positions_json += "\"symbol\":\"" + position_symbol + "\",";
      positions_json += "\"side\":\"" + side + "\",";
      positions_json += "\"volume\":" + DoubleToString(volume, 8) + ",";
      positions_json += "\"openPrice\":" + DoubleToString(open_price, 8) + ",";
      positions_json += "\"stopLoss\":" + DoubleToString(stop_loss, 8) + ",";
      positions_json += "\"currentPrice\":" + DoubleToString(current_price, 8) + ",";
      positions_json += "\"openedAt\":\"" + IntegerToString(opened_at) + "\"";
      positions_json += "}";
   }
   positions_json += "]";

   string currency = AccountInfoString(ACCOUNT_CURRENCY);
   body = "{";
   body += "\"telemetryVersion\":2,";
   body += "\"sequence\":" + IntegerToString(g_sequence) + ",";
   body += "\"accountMode\":\"demo\",";
   body += "\"symbol\":\"" + symbol + "\",";
   body += "\"currency\":\"" + currency + "\",";
   body += "\"balance\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 8) + ",";
   body += "\"equity\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 8) + ",";
   body += "\"margin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN), 8) + ",";
   body += "\"freeMargin\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 8) + ",";
   body += "\"positionsComplete\":true,";
   body += "\"symbolMetadata\":{";
   body += "\"symbol\":\"" + symbol + "\",";
   body += "\"digits\":" + IntegerToString(digits) + ",";
   body += "\"tickSize\":" + DoubleToString(tick_size, 8) + ",";
   body += "\"tickValuePerLot\":" + DoubleToString(tick_value, 8) + ",";
   body += "\"volumeMin\":" + DoubleToString(volume_min, 8) + ",";
   body += "\"volumeStep\":" + DoubleToString(volume_step, 8) + ",";
   body += "\"volumeMax\":" + DoubleToString(volume_max, 8) + ",";
   body += "\"bid\":" + DoubleToString(bid, 8) + ",";
   body += "\"ask\":" + DoubleToString(ask, 8);
   body += "},";
   body += "\"positions\":" + positions_json;
   body += "}";
   return (StringLen(body) > 0 && StringLen(body) <= 32768);
}

bool SendHeartbeat()
{
   if(!IsXauUsdSymbol(Symbol()))
   {
      Print("Safety stop: attach this monitor to the broker's XAUUSD chart symbol only.");
      return false;
   }
   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO)
   {
      Print("Safety stop: this EA supports DEMO accounts only. No heartbeat sent.");
      return false;
   }

   g_sequence++;
   string body = "";
   if(!BuildTelemetryV2Body(body))
   {
      Print("Safety stop: complete v2 telemetry could not be built. No heartbeat sent.");
      return false;
   }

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
      Print("Trading Worker v2 heartbeat rejected. HTTP status=", status);
      return false;
   }
   Print("Complete demo telemetry heartbeat accepted. Sequence=", g_sequence);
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
   if(!IsXauUsdSymbol(Symbol()))
   {
      Print("Safety stop: attach this monitor to the broker's XAUUSD chart symbol only.");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(!IsTrustedWorkerUrl(g_worker_base_url))
   {
      Print("Safety stop: use only an exact allowlisted isolated Trading Worker HTTPS host.");
      return INIT_PARAMETERS_INCORRECT;
   }
   // The HMAC known-answer test is mandatory and cannot be disabled.
   if(!HmacSelfTest())
   {
      Print("HMAC-SHA256 self-test failed. EA stopped.");
      return INIT_FAILED;
   }
   // Never persist the bearer token or HMAC secret in terminal Files/Global Variables.
   // Each MT5 process start must claim a fresh, one-time pairing code.
   if(!PairTerminal()) return INIT_FAILED;
   g_timer_seconds = InpHeartbeatSeconds;
   // The server enforces a 30-second minimum; use a 5-second margin for network and scheduling jitter.
   if(g_timer_seconds < 35) g_timer_seconds = 35;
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