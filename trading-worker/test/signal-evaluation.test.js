import { calculatePositionSize, evaluateDailyLossLimit } from "./risk.js";

const NO_TRADE = (reason, details = {}) => ({ decision: "NO_TRADE", reason, ...details });

/**
 * Pure, read-only DEMO signal evaluator.
 *
 * This function creates a recommendation only. It has no network, database,
 * broker, MT5 command, or order-execution capability. Callers must obtain every
 * input from authenticated, owner-scoped server records and verified DEMO data.
 */
export function evaluateDemoSignal(input = {}) {
  const {
    accountMode, symbol, heartbeatFresh, signalFresh,
    riskProfileOwnerConfirmed, riskProfileEnabled,
    dailyRiskBaselineVerified, dailyRiskFresh,
    dailyLossPercent, dailyLossLimitPercent,
    equity, riskPercent, entryPrice, stopLossPrice, side,
    tickSize, tickValuePerLot, minVolume, volumeStep, maxVolume,
    existingOpenRiskMoney, currentSpreadTicks, maxSpreadTicks,
    openPositionCount, maxOpenPositions,
    maxAggregateRiskPercent = 5
  } = input;

  if (accountMode !== "demo") return NO_TRADE("DEMO_ONLY");
  if (typeof symbol !== "string" || !/^XAUUSD[A-Za-z0-9._-]*$/i.test(symbol)) {
    return NO_TRADE("SYMBOL_NOT_SUPPORTED");
  }
  if (heartbeatFresh !== true) return NO_TRADE("HEARTBEAT_STALE_OR_MISSING");
  if (signalFresh !== true) return NO_TRADE("SIGNAL_STALE_OR_MISSING");
  if (riskProfileOwnerConfirmed !== true) return NO_TRADE("RISK_PROFILE_NOT_OWNER_CONFIRMED");
  if (riskProfileEnabled !== true) return NO_TRADE("RISK_PROFILE_DISABLED");
  if (dailyRiskBaselineVerified !== true) return NO_TRADE("DAILY_RISK_BASELINE_UNVERIFIED");
  if (dailyRiskFresh !== true) return NO_TRADE("DAILY_RISK_DATA_STALE");

  const dailyGate = evaluateDailyLossLimit({ dailyLossPercent, dailyLossLimitPercent });
  if (dailyGate.decision !== "RISK_WITHIN_LIMITS") {
    return NO_TRADE(dailyGate.reason, { dailyRisk: dailyGate });
  }

  const sizing = calculatePositionSize({
    equity, riskPercent, entryPrice, stopLossPrice, side,
    tickSize, tickValuePerLot, minVolume, volumeStep, maxVolume,
    existingOpenRiskMoney, currentSpreadTicks, maxSpreadTicks,
    openPositionCount, maxOpenPositions, maxAggregateRiskPercent
  });
  if (sizing.decision !== "TRADE") return NO_TRADE(sizing.reason, { sizing });

  // TRADE here means recommendation only. This module cannot submit an order.
  return {
    decision: "TRADE",
    reason: "DEMO_SIGNAL_WITHIN_RISK_LIMITS",
    recommendationOnly: true,
    dailyRisk: dailyGate,
    sizing
  };
}
