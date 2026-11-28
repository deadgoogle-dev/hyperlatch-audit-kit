import { intervals, type Interval } from "./market.ts"
import type { BatchPlan } from "./batch-plan.ts"
export const ruleNames = {
  profit: "Adaptive profit lock",
  target: "Fixed take-profit",
  recovery: "Recovery exit",
  stop: "Stop-loss",
}
export type Rule = keyof typeof ruleNames
export const ruleIds = Object.keys(ruleNames) as Rule[]
export const holdingStyles = {
  scalping: { name: "Scalping", holding: "Seconds to minutes", frequency: "Tens to hundreds of trades per day", signal: { interval: "1m", trendInterval: "5m", confirmations: 1 } },
  shortTerm: { name: "Short-term trading", holding: "Minutes to hours", frequency: "A few to dozens of trades per day", signal: { interval: "5m", trendInterval: "15m", confirmations: 1 } },
  intraday: { name: "Intraday", holding: "Tens of minutes to same-day", frequency: "About 1–10 trades per day", signal: { interval: "15m", trendInterval: "1h", confirmations: 2 } },
  swing: { name: "Swing trading", holding: "Hours to weeks", frequency: "A few trades per week", signal: { interval: "4h", trendInterval: "1d", confirmations: 2 } },
  position: { name: "Position trading", holding: "Weeks to months", frequency: "A few trades per month or fewer", signal: { interval: "1d", trendInterval: "1w", confirmations: 3 } },
} satisfies Record<string, { name: string; holding: string; frequency: string; signal: { interval: Interval; trendInterval: Interval; confirmations: number } }>

export type HoldingStyle = keyof typeof holdingStyles
export const defaultHoldingStyle: HoldingStyle = "scalping"

export type TradeDefaults = {
  dynamic?: { low: number; high: number; recovery?: boolean }
  holdingStyle?: HoldingStyle
  momentumInterval?: Interval
  staged?: boolean
  enabled: Record<Rule, boolean>
  lower: number
  upper: number
  reduce: number
  target: number
  targetReduce: number
  recoveryLower: number
  recoveryUpper: number
  recoveryReduce: number
  loss: number
  wait: number
  slippage: number
}
export const initialDefaults: TradeDefaults = {
  enabled: { profit: true, target: true, recovery: true, stop: true },
  lower: 12, upper: 25, reduce: 50, target: 35, targetReduce: 50,
  recoveryLower: -3, recoveryUpper: 4, recoveryReduce: 100, loss: 15, wait: 360, slippage: 10,
}
export const initialDynamic: TradeDefaults = { ...initialDefaults, dynamic: { low: -15, high: 25 } }
export function validWindow(low: number, high: number) {
  return Number.isFinite(low) && Number.isFinite(high) && low < high && high > 0 && Number.isFinite(high - low)
}
export function validDefaults(value: unknown): value is TradeDefaults {
  if (!value || typeof value !== "object") return false
  const p = value as TradeDefaults
  if (p.holdingStyle !== undefined && (!Object.hasOwn(holdingStyles, p.holdingStyle))) return false
  if (p.momentumInterval !== undefined && !Object.hasOwn(intervals, p.momentumInterval)) return false
  if (p.dynamic !== undefined && (!p.dynamic || !validWindow(p.dynamic.low,p.dynamic.high) || (p.dynamic.recovery !== undefined && typeof p.dynamic.recovery !== "boolean") || p.staged)) return false
  const within = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max
  return (p.staged === undefined || typeof p.staged === "boolean") && !!p.enabled && ruleIds.every(id => typeof p.enabled[id] === "boolean")
    && within(p.lower, 0, 199) && within(p.upper, p.lower + 1, 200)
    && within(p.recoveryLower, -100, 99) && within(p.recoveryUpper, p.recoveryLower + 1, 100)
    && within(p.reduce, 1, 100) && within(p.targetReduce, 1, 100) && within(p.recoveryReduce, 1, 100)
    && within(p.target, 1, 200) && within(p.loss, 1, 100) && within(p.wait, 1, 1440) && within(p.slippage, 0, 100)
}

// Each percentage is applied to the confirmed remaining position.
export const stages = [
  { roe: 12, reduce: 50, name: "First profit batch" },
  { roe: 25, reduce: 50, name: "Second profit batch" },
  { roe: 35, reduce: 100, name: "Final profit batch" },
] as const
export type RuleMemory = { nextStage?: number; profitable?: boolean; underwater?: boolean; profitSince?: number; recoverySince?: number; peak?: number; reduced?: boolean; trimLevel?: number; lockFloor?: number }

export function inspectDynamic(window: NonNullable<TradeDefaults["dynamic"]>, previous: RuleMemory, roe: number, weak: boolean) {
  const { low, high, recovery } = window
  const base = Math.max(0, low)
  const span = Math.max(1, high - base)
  const memory: RuleMemory = { ...previous }
  const peak = Math.max(memory.peak ?? roe, roe)
  memory.peak = peak
  if (roe < 0) memory.underwater = true
  const trimLevel = memory.trimLevel ?? (memory.reduced ? 1 : 0)
  const stopFloor = low <= 0 || peak >= low ? low : -(high - low)

  let lockFloor = memory.lockFloor
  const excess = peak - base
  if (excess >= span * 0.4 || trimLevel > 0) {
    let allowance: number
    if (excess < span) {
      allowance = (weak ? 0.2 : 0.3) * span
    } else {
      const ratio = Math.max(0.08, (weak ? 0.18 : 0.24) / (1 + Math.log1p(excess / span - 1)))
      allowance = Math.max(span * 0.12, excess * ratio)
    }
    const candidate = Math.max(base, peak - allowance)
    lockFloor = lockFloor === undefined ? candidate : Math.max(lockFloor, candidate)
    memory.lockFloor = lockFloor
  }

  const nextTrim = trimLevel === 0
    ? { roe: base + span * (weak ? 0.35 : 0.5), reduce: 30 }
    : trimLevel === 1
      ? { roe: base + span * (weak ? 0.85 : 1), reduce: 35 }
      : trimLevel < 5
        ? { roe: high + span * (trimLevel - 1), reduce: 25 }
        : undefined

  let reason = ""
  let reduce = 100
  if (roe < stopFloor || (stopFloor <= 0 && roe === stopFloor)) {
    reason = "Dynamic loss limit"
  } else if (recovery && memory.underwater && roe >= 0) {
    reason = "Recovery exit"
  } else if (lockFloor !== undefined && roe <= lockFloor) {
    reason = "Dynamic profit lock"
  } else if (nextTrim && roe >= nextTrim.roe) {
    reason = trimLevel === 0 ? "Dynamic reduction" : "Dynamic scale-out"
    reduce = nextTrim.reduce
    const reached = roe >= high ? Math.min(5, 2 + Math.floor((roe - high) / span)) : 1
    memory.trimLevel = Math.max(trimLevel + 1, reached)
    memory.reduced = true
  }
  return { memory, reason, reduce, stopFloor, lockFloor, nextTrim }
}

export function evaluateDefaults(p: TradeDefaults, previous: RuleMemory, roe: number, time: number, weak: boolean, breakEvenStop = false, plan?: BatchPlan, mark?: number) {
  const memory = { ...previous }
  if (p.dynamic) {
    const { memory: nextMemory, reason, reduce } = inspectDynamic(p.dynamic, previous, roe, weak)
    return { memory: nextMemory, reason, reduce, batch: undefined }
  }
  let reason = ""
  let reduce = 100
  if (roe > 0) memory.profitable = true
  if (roe < p.recoveryLower) memory.underwater = true
  let batch: number | undefined
  const planStop = plan && mark !== undefined && (mark-plan.stop)*Math.sign(plan.size) <= 0
  if (planStop || ((p.staged || p.enabled.stop) && roe <= -Math.min(p.loss,plan?.maxLoss ?? p.loss))) reason = "Stop-loss"
  else if (breakEvenStop && memory.profitable && roe <= 0) reason = "Break-even stop"
  else if (p.staged) {
    const index = previous.nextStage ?? 0
    const stage = stages[index]
    if (stage && (plan ? mark !== undefined && (mark-plan.targets[index])*Math.sign(plan.size) >= 0 : roe >= stage.roe)) {
      batch = index
      reason = stage.name
      reduce = stage.reduce
    }
  }
  else if (p.enabled.target && roe >= p.target) { reason = "Fixed take-profit"; reduce = p.targetReduce }
  else {
    for (const id of ["profit", "recovery"] as const) {
      if (!p.enabled[id] || (id === "recovery" && !memory.underwater)) continue
      const key = id === "profit" ? "profitSince" : "recoverySince"
      const lower = id === "profit" ? p.lower : p.recoveryLower
      const upper = id === "profit" ? p.upper : p.recoveryUpper
      const since = memory[key]
      if (roe >= upper || (since !== undefined && (time - since >= p.wait * 60_000 ||
          (roe >= lower && weak) || (id === "recovery" && roe < lower)))) {
        reason = ruleNames[id]
        reduce = id === "profit" ? p.reduce : p.recoveryReduce
        break
      }
      if (roe >= lower) memory[key] ??= time
      else delete memory[key]
    }
  }
  return { memory, reason, reduce, batch }
}
