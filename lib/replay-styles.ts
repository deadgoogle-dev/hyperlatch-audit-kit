import { candleCloseTime, indicators, type Candle, type Interval } from "./market.ts"
import { findReplayEntry, replayCandles, replayTakerFee as takerFee } from "./replay.ts"
import { inspectDynamic, type RuleMemory } from "./trade-defaults.ts"

export const replayStyles = [
  { name: "Early profit lock", high: 20 },
  { name: "Trend following", high: 40 },
] as const

type Inputs = { side: "long" | "short"; leverage: number; notional: number; slippage: number; stopRoe: number }

export function compareReplayStyles(candles: Candle[], interval: Interval, inputs: Inputs, now = Date.now()) {
  const { side, leverage, notional, slippage, stopRoe } = inputs
  if (![leverage, notional, slippage, stopRoe].every(Number.isFinite) || leverage < 1 || leverage > 100 ||
      notional <= 0 || slippage < 0 || slippage > 100 || stopRoe > 0) throw new Error("Check the comparison inputs.")
  const bars = replayCandles(candles, interval, now)
  if (bars.length < 52) throw new Error("At least 52 closed candles are required.")
  for (const [i, bar] of bars.entries()) {
    if (![bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(Number.isFinite) ||
        bar.low <= 0 || bar.low > Math.min(bar.open, bar.close) || bar.high < Math.max(bar.open, bar.close) ||
        bar.volume < 0 || (i > 0 && candleCloseTime(bars[i - 1], interval) !== bar.time)) {
      throw new Error("Comparison requires a continuous series of valid candles.")
    }
  }

  const entryIndex = findReplayEntry(bars, interval, side)
  const entry = bars[entryIndex]
  const last = bars[bars.length - 1]
  const direction = side === "long" ? 1 : -1
  const entryPrice = entry.open * (1 + direction * slippage / 10000)
  const quantity = notional / entryPrice
  let previous = indicators(bars.slice(Math.max(0, entryIndex - 80), entryIndex)).histogram
  const steps = bars.slice(entryIndex).map((bar, offset) => {
    const i = offset + entryIndex
    const histogram = indicators(bars.slice(Math.max(0, i - 79), i + 1)).histogram
    const weak = histogram !== undefined && previous !== undefined && direction * (histogram - previous) < 0
    previous = histogram
    return { bar, weak }
  })
  function netExit(mark: number, size: number) {
    const fill = mark * (1 - direction * slippage / 10000)
    return size * ((fill - entryPrice) * direction - fill * takerFee)
  }

  const results = replayStyles.map(style => {
    let remaining = quantity
    let realized = -notional * takerFee
    let peak = 0
    let maxGiveback = 0
    let exits = 0
    let pending = 0
    let memory: RuleMemory = {}
    for (const { bar, weak } of steps) {
      if (pending > 0) {
        const size = pending === 100 ? remaining : remaining * pending / 100
        realized += netExit(bar.open, size)
        remaining -= size
        exits++
        pending = 0
      }
      const equity = realized + netExit(bar.close, remaining)
      peak = Math.max(peak, equity)
      maxGiveback = Math.max(maxGiveback, peak - Math.max(0, equity))
      if (remaining === 0) break
      const roe = direction * (bar.close / entryPrice - 1) * leverage * 100
      const decision = inspectDynamic({ low: stopRoe, high: style.high }, memory, roe, weak)
      memory = decision.memory
      if (decision.reason) pending = decision.reduce
    }
    return { name: style.name, finalNet: realized + netExit(last.close, remaining), maxGiveback, exits,
      cutoffShare: remaining / quantity }
  })
  return { entryPrice: entryPrice, entryTime: entry.time, cutoffPrice: last.close,
    cutoffTime: candleCloseTime(last, interval), results }
}
