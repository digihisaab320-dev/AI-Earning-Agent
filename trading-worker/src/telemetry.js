const NO_TRADE = (reason) => ({ ok: false, decision: "NO_TRADE", reason });
const MAX_POSITIONS = 50;

function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
function alignedToTick(value, tickSize) {
  const ticks = value / tickSize;
  if (!Number.isFinite(ticks)) return false;
  const tolerance = Math.max(1e-6, Number.EPSILON * Math.max(1, Math.abs(ticks)) * 8);
  return Math.abs(ticks - Math.round(ticks)) <= tolerance;
}
function xauUsdSymbol(value) {
  return typeof value === "string" && /^XAUUSD[A-Za-z0-9._-]{0,8}$/i.test(value);
}

/**
 * Validate the proposed v2 signed-heartbeat telemetry payload.
 * The caller must verify the HMAC, sequence, paired device and account first.
 * This function is pure: it does not trust client owner/account identifiers,
 * persist records, or authorize a trade.
 */
export function validateTelemetryV2(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return NO_TRADE("TELEMETRY_INVALID");
  if (body.telemetryVersion !== 2) return NO_TRADE("TELEMETRY_VERSION_UNSUPPORTED");
  if (body.accountMode !== "demo") return NO_TRADE("DEMO_ONLY");
  if (!xauUsdSymbol(body.symbol)) return NO_TRADE("SYMBOL_NOT_SUPPORTED");
  if (body.positionsComplete !== true) return NO_TRADE("POSITIONS_SNAPSHOT_INCOMPLETE");
  if (!Array.isArray(body.positions) || body.positions.length > MAX_POSITIONS) {
    return NO_TRADE("POSITIONS_LIST_INVALID");
  }

  const meta = body.symbolMetadata;
  if (!meta || typeof meta !== "object" || Array.isArray(meta) || meta.symbol !== body.symbol) {
    return NO_TRADE("SYMBOL_METADATA_MISSING_OR_MISMATCHED");
  }
  for (const field of ["tickSize", "tickValuePerLot", "volumeMin", "volumeStep", "volumeMax", "bid", "ask"]) {
    if (!positive(meta[field])) return NO_TRADE("INVALID_SYMBOL_" + field.replace(/[A-Z]/g, x => "_" + x).toUpperCase());
  }
  if (!Number.isSafeInteger(meta.digits) || meta.digits < 0 || meta.digits > 8) {
    return NO_TRADE("INVALID_SYMBOL_DIGITS");
  }
  if (meta.volumeMin > meta.volumeMax || meta.volumeStep > meta.volumeMax || meta.ask < meta.bid) return NO_TRADE("INVALID_SYMBOL_RANGE");
  if (![meta.bid, meta.ask].every(price => alignedToTick(price, meta.tickSize))) {
    return NO_TRADE("SYMBOL_PRICE_OFF_TICK");
  }
  const rawSpreadTicks = (meta.ask - meta.bid) / meta.tickSize;
  const spreadTicks = Math.round(rawSpreadTicks);
  if (!Number.isSafeInteger(spreadTicks) || spreadTicks < 0 ||
      Math.abs(rawSpreadTicks - spreadTicks) > 1e-6) return NO_TRADE("INVALID_SPREAD_METADATA");

  const seen = new Set();
  const positions = [];
  for (const p of body.positions) {
    if (!p || typeof p !== "object" || Array.isArray(p)) return NO_TRADE("POSITION_INVALID");
    if (typeof p.positionId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(p.positionId) || seen.has(p.positionId)) {
      return NO_TRADE("POSITION_ID_INVALID_OR_DUPLICATE");
    }
    seen.add(p.positionId);
    if (!xauUsdSymbol(p.symbol) || p.symbol !== body.symbol) return NO_TRADE("POSITION_SYMBOL_MISMATCH");
    if (p.side !== "buy" && p.side !== "sell") return NO_TRADE("POSITION_SIDE_INVALID");
    for (const field of ["volume", "openPrice", "currentPrice"]) {
      if (!positive(p[field])) return NO_TRADE("POSITION_" + field.replace(/[A-Z]/g, x => "_" + x).toUpperCase() + "_INVALID");
    }
    if (![p.openPrice, p.currentPrice].every(price => alignedToTick(price, meta.tickSize))) {
      return NO_TRADE("POSITION_PRICE_OFF_TICK");
    }
    const hasStopLoss = typeof p.stopLoss === "number" && Number.isFinite(p.stopLoss) && p.stopLoss > 0;
    if (p.stopLoss !== null && p.stopLoss !== undefined &&
        (typeof p.stopLoss !== "number" || !Number.isFinite(p.stopLoss) || p.stopLoss < 0)) return NO_TRADE("POSITION_STOP_LOSS_INVALID");
    if (hasStopLoss && !alignedToTick(p.stopLoss, meta.tickSize)) return NO_TRADE("POSITION_STOP_LOSS_OFF_TICK");
    if (hasStopLoss && ((p.side === "buy" && p.stopLoss >= p.openPrice) ||
        (p.side === "sell" && p.stopLoss <= p.openPrice))) return NO_TRADE("POSITION_STOP_LOSS_INVALID");
    const volumeSteps = (p.volume - meta.volumeMin) / meta.volumeStep;
    if (p.volume < meta.volumeMin || p.volume > meta.volumeMax ||
        Math.abs(volumeSteps - Math.round(volumeSteps)) > 1e-6) return NO_TRADE("POSITION_VOLUME_OFF_BROKER_STEP");
    if (p.side === "buy" && p.currentPrice <= 0) return NO_TRADE("POSITION_PRICE_INVALID");
    const isoOpenedAt = typeof p.openedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(p.openedAt) && Number.isFinite(Date.parse(p.openedAt));
    const terminalOpenedAt = typeof p.openedAt === "string" && /^\d{10}$/.test(p.openedAt);
    if (!isoOpenedAt && !terminalOpenedAt) return NO_TRADE("POSITION_OPEN_TIME_INVALID");
    const openedAtMs = isoOpenedAt ? Date.parse(p.openedAt) : Number(p.openedAt) * 1000;
    if (!Number.isSafeInteger(openedAtMs) || openedAtMs > Date.now() + 60000) {
      return NO_TRADE("POSITION_OPEN_TIME_IN_FUTURE");
    }
    positions.push(Object.freeze({
      positionId: p.positionId, symbol: p.symbol, side: p.side,
      volume: p.volume, openPrice: p.openPrice, stopLoss: hasStopLoss ? p.stopLoss : null,
      currentPrice: p.currentPrice, openedAt: p.openedAt
    }));
  }

  return {
    ok: true,
    decision: "TELEMETRY_VALIDATED",
    recommendationOnly: true,
    riskEvaluable: positions.every(position => position.stopLoss !== null),
    symbolMetadata: Object.freeze({
      symbol: meta.symbol, digits: meta.digits, tickSize: meta.tickSize,
      tickValuePerLot: meta.tickValuePerLot, volumeMin: meta.volumeMin,
      volumeStep: meta.volumeStep, volumeMax: meta.volumeMax,
      bid: meta.bid, ask: meta.ask, spreadTicks
    }),
    positions: Object.freeze(positions)
  };
}
