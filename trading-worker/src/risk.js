const NO_TRADE = (reason, details = {}) => ({ decision: "NO_TRADE", reason, ...details });
const TRADE = (details) => ({ decision: "TRADE", reason: "RISK_WITHIN_LIMITS", ...details });

function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function decimalPlaces(value) {
  const text = String(value);
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return (text.split(".")[1] || "").length;
}

/**
 * Deterministic position sizing. tickValuePerLot must be supplied by the
 * connected broker/terminal in the account's deposit currency, per 1.0 lot.
 * This function never guesses contract specifications or forces min volume.
 */
export function calculatePositionSize(input = {}) {
  const {
    equity, riskPercent, entryPrice, stopLossPrice, side, tickSize, tickValuePerLot,
    minVolume, volumeStep, maxVolume, existingOpenRiskMoney,
    maxAggregateRiskPercent = Math.min(riskPercent || 0, 5), currentSpreadTicks, maxSpreadTicks,
    openPositionCount = 0, maxOpenPositions = 1
  } = input;

  const positiveFields = { equity, riskPercent, entryPrice, stopLossPrice, tickSize, tickValuePerLot, minVolume, volumeStep, maxVolume };
  if (!["buy", "sell"].includes(side)) return NO_TRADE("INVALID_SIDE");
  if (stopLossPrice === entryPrice) return NO_TRADE("INVALID_STOP_DISTANCE");
  if ((side === "buy" && stopLossPrice > entryPrice) ||
      (side === "sell" && stopLossPrice < entryPrice)) return NO_TRADE("INVALID_STOP_DIRECTION");
  for (const [field, value] of Object.entries(positiveFields)) {
    if (!finitePositive(value)) return NO_TRADE("INVALID_" + field.replace(/[A-Z]/g, letter => "_" + letter).toUpperCase());
  }
  if (riskPercent < 0.01 || riskPercent > 100 || !finitePositive(maxAggregateRiskPercent) || maxAggregateRiskPercent > 5) {
    return NO_TRADE("RISK_LIMIT_OUT_OF_RANGE");
  }
  if (!Number.isSafeInteger(openPositionCount) || openPositionCount < 0 ||
      !Number.isSafeInteger(maxOpenPositions) || maxOpenPositions < 1 || maxOpenPositions > 3) {
    return NO_TRADE("INVALID_POSITION_COUNT_LIMIT");
  }
  if (openPositionCount >= maxOpenPositions) {
    return NO_TRADE("MAX_OPEN_POSITIONS_REACHED", { openPositionCount, maxOpenPositions });
  }
  if (!Number.isFinite(existingOpenRiskMoney) || existingOpenRiskMoney < 0) return NO_TRADE("INVALID_EXISTING_RISK");
  if (!Number.isFinite(currentSpreadTicks) || currentSpreadTicks < 0 || !finitePositive(maxSpreadTicks)) {
    return NO_TRADE("INVALID_SPREAD_INPUT");
  }
  if (currentSpreadTicks > maxSpreadTicks) return NO_TRADE("SPREAD_LIMIT_EXCEEDED");

  const rawStopTicks = Math.abs(entryPrice - stopLossPrice) / tickSize;
  if (!Number.isFinite(rawStopTicks) || rawStopTicks <= 0) return NO_TRADE("INVALID_STOP_DISTANCE");
  // Round stop distance UP to a whole broker tick so floating-point or off-grid
  // prices can never understate the cash risk used for position sizing.
  const stopTicks = Math.ceil(rawStopTicks);

  const riskBudgetMoney = equity * riskPercent / 100;
  const aggregateRiskCapMoney = equity * maxAggregateRiskPercent / 100;
  if (existingOpenRiskMoney >= aggregateRiskCapMoney) return NO_TRADE("AGGREGATE_RISK_CAP_REACHED");

  const riskPerLot = stopTicks * tickValuePerLot;
  if (!finitePositive(riskPerLot)) return NO_TRADE("INVALID_RISK_PER_LOT");

  const remainingAggregateRisk = aggregateRiskCapMoney - existingOpenRiskMoney;
  const allowedRiskMoney = Math.min(riskBudgetMoney, remainingAggregateRisk);
  const rawVolume = allowedRiskMoney / riskPerLot;
  const stepCount = Math.floor(rawVolume / volumeStep);
  const volume = Number((stepCount * volumeStep).toFixed(Math.min(10, decimalPlaces(volumeStep) + 2)));

  if (volume < minVolume) {
    return NO_TRADE("MIN_VOLUME_EXCEEDS_RISK", { riskBudgetMoney, minimumVolumeRiskMoney: minVolume * riskPerLot });
  }
  if (volume > maxVolume) return NO_TRADE("VOLUME_ABOVE_BROKER_MAXIMUM");

  const estimatedRiskMoney = volume * riskPerLot;
  if (estimatedRiskMoney > allowedRiskMoney) return NO_TRADE("ROUNDING_WOULD_EXCEED_RISK");

  return TRADE({
    volume,
    stopTicks,
    riskBudgetMoney,
    estimatedRiskMoney,
    existingOpenRiskMoney,
    aggregateRiskAfterTradeMoney: existingOpenRiskMoney + estimatedRiskMoney,
    aggregateRiskCapMoney,
    openPositionCount,
    maxOpenPositions
  });
}

/**
 * Daily-loss gate for any future trade-decision path. dailyLossPercent must be
 * calculated server-side from the account's daily starting equity/balance and
 * realized plus floating loss; caller-supplied client values are not trusted.
 * Equality with the configured limit blocks additional trades.
 */
export function evaluateDailyLossLimit(input = {}) {
  const { dailyLossPercent, dailyLossLimitPercent } = input;
  if (typeof dailyLossLimitPercent !== "number" || !Number.isFinite(dailyLossLimitPercent) ||
      dailyLossLimitPercent < 0.01 || dailyLossLimitPercent > 100) {
    return NO_TRADE("INVALID_DAILY_LOSS_LIMIT");
  }
  if (typeof dailyLossPercent !== "number" || !Number.isFinite(dailyLossPercent) || dailyLossPercent < 0) {
    return NO_TRADE("INVALID_DAILY_LOSS");
  }
  if (dailyLossPercent >= dailyLossLimitPercent) {
    return NO_TRADE("DAILY_LOSS_LIMIT_REACHED", { dailyLossPercent, dailyLossLimitPercent });
  }
  return { decision: "RISK_WITHIN_LIMITS", reason: "DAILY_LOSS_WITHIN_LIMITS", dailyLossPercent, dailyLossLimitPercent };
}
