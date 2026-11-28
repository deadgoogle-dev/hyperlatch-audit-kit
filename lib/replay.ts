import { buildPlanFromCandles } from "./batch-plan.ts"
import { matchesRule, type DeveloperProgram } from "./developer.ts"
import { stages, evaluateDefaults, holdingStyles, type RuleMemory, type TradeDefaults } from "./trade-defaults.ts"
import { candleCloseTime, indicators, confirmedMomentumWeakening, trendConfirmsWeakening, intervals, type Candle, type Interval } from "./market.ts"

export type Settings = {
  preset: "profit" | "recovery" | "target" | "stop"; metric: "roe" | "pnl" | "net"; side: "long" | "short";
  lower: number; upper: number; reduce: number; wait: number; leverage: number; notional: number;
  loss: number; slippage: number; onDrop: "rearm" | "reduce"; signal: "adaptive" | "boundary";
}
export type Replay = { time: number; state: string; detail: string; value: number; price?: number; side?: "buy" | "sell" | "entry" | "exit"; pnl?: number; label?: string }
export const profit: Settings = { preset: "profit", metric: "roe", side: "long", lower: 12, upper: 25, reduce: 50, wait: 360, leverage: 5, notional: 1000, loss: 15, slippage: 10, onDrop: "rearm", signal: "adaptive" }
export const recovery: Settings = { ...profit, preset: "recovery", lower: -3, upper: 4, reduce: 100, onDrop: "reduce" }
export const target: Settings = { ...profit, preset: "target" }
export const stop: Settings = { ...profit, preset: "stop", reduce: 100 }

export function replayCandles(candles: Candle[], interval: Interval, now: number) {
  const closed = candles.filter(candle => candleCloseTime(candle, interval) <= now / 1000)
  const latestStart = Math.max(0, closed.findLastIndex((candle, index) => index > 0 && candle.time !== candleCloseTime(closed[index - 1], interval)))
  return latestStart > 0 && closed.length - latestStart >= 52 ? closed.slice(latestStart) : closed
}

export function runReplay(candles: Candle[], settings: Settings, interval: Interval, now = Date.now(), rule?: DeveloperProgram["when"]) {
  candles = replayCandles(candles, interval, now)
  const entryIndex = 50
  const entry = candles[entryIndex]
  if (!entry || candles.length <= entryIndex + 1) throw new Error("At least 52 candles are required for this replay.")
  const { lower, upper, reduce, wait, loss, leverage, notional, slippage } = settings
  if (![lower, upper, reduce, wait, loss, leverage, notional, slippage].every(Number.isFinite) ||
      ((settings.preset === "profit" || settings.preset === "recovery") && lower >= upper) || reduce <= 0 || reduce > 100 || wait <= 0 || leverage < 1 || leverage > 100 ||
      notional <= 0 || loss <= 0 || slippage < 0 || slippage > 1000) {
    throw new Error("Enter valid parameters and set the upper bound above the lower bound.")
  }

  const direction = settings.side === "long" ? 1 : -1
  const entryPrice = entry.close
  const events: Replay[] = [{ time: entry.time, state: "Armed", detail: "Hypothetical position at the entry candle’s close.", value: 0 }]
  const margin = notional / leverage
  const quantity = notional / entryPrice
  let observedAt: number | null = null
  let recoveryEligible = settings.preset === "profit"
  let order: { reason: string; share: number; value: number } | null = null

  for (let index = entryIndex + 1; index < candles.length; index++) {
    const candle = candles[index]
    if (candle.time !== candleCloseTime(candles[index - 1], interval)) {
      events.push({ time: candle.time, state: "Halted", detail: "A candle is missing from the replay window.", value: 0 })
      return events
    }
    if (order) {
      const fill = candle.open * (1 - direction * slippage / 10000)
      const net = ((fill - entryPrice) * direction - fill * 0.00045) * quantity * order.share
      events.push({ time: candle.time, state: "Simulated fill", detail: `${order.reason} ⋅ ${Math.round(order.share * 100)}% of position ⋅ Est. exit PnL ${net.toFixed(2)} USD`, value: order.value })
      return events
    }

    const pnl = (candle.close - entryPrice) * direction * quantity
    const roe = pnl / margin * 100
    const estFill = candle.close * (1 - direction * slippage / 10000)
    const estNet = ((estFill - entryPrice) * direction - estFill * 0.00045) * quantity * reduce / 100
    const value = settings.metric === "roe" ? roe : settings.metric === "pnl" ? pnl : estNet
    if (value < lower) recoveryEligible = true
    let reason = ""
    if (roe <= -loss) reason = "Maximum loss threshold"
    else if (settings.preset === "stop") continue
    else if (settings.preset === "target") {
      if (value < upper) continue
      reason = "Take-profit target reached"
    }
    else if (!recoveryEligible) continue
    else if (value >= upper) reason = "Upper boundary reached"
    else if (observedAt !== null && candle.time - observedAt >= wait * 60) reason = "Observation time elapsed"
    else if (observedAt !== null && value < lower) {
      if (settings.onDrop === "reduce") reason = "Lower boundary crossed"
      else {
        observedAt = null
        events.push({ time: candle.time, state: "Rearmed", detail: "Value fell below the observation window.", value })
      }
    } else if (value >= lower) {
      if (observedAt === null) {
        observedAt = candle.time
        events.push({ time: candle.time, state: "Observing", detail: "Value entered the configured exit window.", value })
      }
      if (settings.signal === "adaptive" && candle.time > observedAt) {
        const previous = indicators(candles.slice(Math.max(0, index - 79), index)).histogram
        const current = indicators(candles.slice(Math.max(0, index - 79), index + 1)).histogram
        if (current !== undefined && previous !== undefined && direction * (current - previous) < 0) reason = "Momentum weakened for this position"
      }
      if (rule && candle.time > observedAt && matchesRule(rule, { roe, pnl, priceMovePct: (candle.close / entryPrice - 1) * direction * 100,
        minutesInWindow: (candle.time - observedAt) / 60 })) reason = "Developer conditions matched"
    }
    if (reason) {
      order = { reason, share: roe <= -loss ? 1 : reduce / 100, value }
      events.push({ time: candle.time, state: "Triggered", detail: reason + ". Fill modeled at the next candle open.", value })
    }
  }
  events.push({ time: candles.at(-1)!.time, state: "Replay ended", detail: order ? "No next candle was available to model the fill." : "No exit condition was reached before the end of the replay.", value: events.at(-1)!.value })
  return events
}

export function replayProgram(candles: Candle[], program: DeveloperProgram, interval: Interval,
  side: Settings["side"], leverage: number, notional: number, now = Date.now()) {
  return runReplay(candles, { ...profit, side, leverage, notional, metric: program.window.metric, lower: program.window.lower,
    upper: program.window.upper, reduce: program.window.closePercent, wait: program.window.maxMinutes, loss: program.risk.maxRoeLoss,
    slippage: program.risk.maxSlippageBps, signal: "boundary" }, interval, now, program.when)
}


export function findReplayEntry(candles: Candle[], interval: Interval, side: Settings["side"]) {
  if (candles.length < 52) throw new Error("At least 52 closed candles are required.")
  const trend = side === "long" ? "Bullish" : "Bearish"
  for (let i = 50; i < candles.length - 1; i++) {
    if (candles[i + 1].time !== candleCloseTime(candles[i], interval)) break
    const signal = indicators(candles.slice(Math.max(0, i - 79), i + 1))
    if (signal.trend === trend && signal.histogram !== undefined && signal.histogram * (side === "long" ? 1 : -1) > 0) return i + 1
  }
  throw new Error("No confirmed entry for the selected direction in this replay window.")
}

export const replayTakerFee = 0.00045

export function replayDefaults(candles: Candle[], p: TradeDefaults, interval: Interval, side: Settings["side"], leverage: number, notional: number, now = Date.now(), options?: { entryTime?: number; trendCandles?: Candle[] }) {
  const signal = p.holdingStyle ? holdingStyles[p.holdingStyle].signal : undefined
  if (signal && signal.interval !== interval) throw new Error("Replay candles must use the holding style signal interval.")
  candles = replayCandles(candles, interval, now)
  if (candles.length < 52) throw new Error("At least 52 closed candles are required.")
  const direction = side === "long" ? 1 : -1
  const warmup = candles.slice(0, 51)
  if (warmup.some((c, i) => i > 0 && c.time !== candleCloseTime(warmup[i - 1], interval))) {
    throw new Error("Replay requires continuous candles.")
  }
  const manual = options?.entryTime !== undefined
  const entryIndex = manual ? candles.findIndex(candle => candle.time === options?.entryTime) : findReplayEntry(candles, interval, side)
  if (entryIndex < 51 || (manual && entryIndex >= candles.length - 1)) throw new Error("Select an entry with enough candles before and after it.")
  const trendBars = options?.trendCandles ?? []
  let trendIndex = 0
  let trend: ReturnType<typeof indicators>["trend"] = "Unavailable"
  const entry = candles[entryIndex]
  const entryPrice = entry.open * (1 + direction * p.slippage / 10000)
  const entryEnd = entry.time
  const plan = p.staged ? buildPlanFromCandles({symbol:"replay",entry:entryPrice,size:Number((direction*notional/entryPrice).toFixed(12)),leverage,decimals:12},
    entryPrice,candles.slice(entryIndex-15,entryIndex),p.loss,entryEnd,entryEnd-candles[entryIndex-1].time) : undefined
  const events: Replay[] = [{ time: entry.time, state: "Armed", detail: manual ? "Manual entry at the selected candle open." : direction > 0 ? "Long entry after bullish EMA and MACD confirmation." : "Short entry after bearish EMA and MACD confirmation.", value: 0, price: entryPrice, side: "entry", label: "Entry" }]
  let memory: RuleMemory = {}
  let remaining = 1
  let pending: ReturnType<typeof evaluateDefaults> | undefined
  let previous = indicators(candles.slice(Math.max(0, entryIndex-80), entryIndex)).histogram
  for (let i = entryIndex; i < candles.length; i++) {
    const c = candles[i]
    const roe = (c.close / entryPrice - 1) * direction * leverage * 100
    if (c.time !== candleCloseTime(candles[i - 1], interval)) {
      events.push({ time: c.time, state: "Halted", detail: "A candle is missing.", value: roe })
      return events
    }
    if (pending) {
      const fill = c.open * (1 - direction * p.slippage / 10000)
      const net = ((fill-entryPrice) * direction - (fill + entryPrice) * replayTakerFee) * notional / entryPrice * remaining * pending.reduce / 100
      const tag = pending.reason.includes("lock") ? "Lock" : pending.reduce < 100 ? `Trim ${pending.reduce}%` : "Exit"
      events.push({ time: c.time, state: "Simulated fill", detail: pending.reason + " · " + pending.reduce + "% closed · Estimated exit PnL $" + net.toFixed(2), value: (fill / entryPrice - 1) * direction * leverage * 100, price: fill, side: "exit", pnl: net, label: tag })
      remaining *= 1 - pending.reduce / 100
      if (remaining <= 0) return events
      if (p.dynamic) memory = { ...memory, reduced:true }
      else {
        if (pending.batch === undefined || pending.batch >= stages.length - 1) return events
        memory = { ...memory, nextStage: pending.batch + 1 }
      }
      pending = undefined
    }
    const histogram = indicators(candles.slice(Math.max(0,i-79), i+1)).histogram
    if (signal) {
      const start = trendIndex
      while (trendIndex < trendBars.length && candleCloseTime(trendBars[trendIndex], signal.trendInterval) <= candleCloseTime(c, interval)) trendIndex++
      if (trendIndex > start) {
        const window = trendBars.slice(Math.max(0, trendIndex - 60), trendIndex)
        const contiguous = window.every((bar, index) => index === 0 || bar.time === candleCloseTime(window[index - 1], signal.trendInterval))
        trend = contiguous ? indicators(window).trend : "Unavailable"
      }
    }
    const weak = signal ? trendIndex > 0 && candleCloseTime(trendBars[trendIndex - 1], signal.trendInterval) > candleCloseTime(c, interval) - intervals[signal.trendInterval] && trendConfirmsWeakening(trend, direction) && confirmedMomentumWeakening(candles.slice(Math.max(0, i - 59), i + 1), direction, signal.confirmations)
      : previous !== undefined && histogram !== undefined && (histogram - previous) * direction < 0
    const result = evaluateDefaults(p, memory, roe, c.time * 1000, weak, false, plan, c.close)
    memory = result.memory
    previous = histogram
    if (result.reason) {
      pending = result
      events.push({ time: c.time, state: "Triggered", detail: result.reason, value: roe })
    }
  }
  events.push({ time: candles.at(-1)!.time, state: "Replay ended", detail: pending ? "No next candle for the fill." : memory.nextStage ? "Waiting for the next profit batch." : "No enabled rule triggered.", value: (candles.at(-1)!.close / entryPrice - 1) * direction * leverage * 100 })
  return events
}

