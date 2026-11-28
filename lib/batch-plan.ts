import Decimal from "decimal.js"
import type { Candle } from "./market.ts"

export type PlanPosition = { symbol: string; entry: number; size: number; leverage: number; decimals: number }
export type BatchPlan = PlanPosition & {
  previousStop?: number; version: 1; mark: number; atr: number; maxLoss: number; stop: number
  targets: number[]; quantities: number[]; candleEnd: number; step: number
}
const positive = (n: number) => Number.isFinite(n) && n > 0
export function buildPlan(position: PlanPosition, mark: number, atr: number, maxLoss: number, candleEnd: number, step: number, previousStop?: number): BatchPlan {
  const {entry,size,leverage,decimals} = position
  if (![entry,Math.abs(size),mark,atr,leverage,maxLoss,step,candleEnd].every(positive) || maxLoss > 100 ||
      !Number.isInteger(decimals) || decimals < 0 || decimals > 12) throw Error("Invalid position or loss limit.")
  const sign = Math.sign(size)
  const anchor = sign > 0 ? Math.max(entry,mark) : Math.min(entry,mark)
  const targets = [1,2,3].map(n => anchor + sign * n * atr)
  const stopDistance = Math.min(atr * 1.5,entry * maxLoss / (100 * leverage))
  const riskStop = entry - sign * stopDistance
  if (previousStop !== undefined && !positive(previousStop)) throw Error("Invalid position or loss limit.")
  const stop = previousStop === undefined ? riskStop : sign > 0 ? Math.max(previousStop,riskStop) : Math.min(previousStop,riskStop)
  if (targets.some((t,i) => !positive(t) || (t - (i ? targets[i-1] : anchor))*sign <= 0) || !positive(stop) || (mark-stop)*sign <= 0) throw Error("Position is already outside the plan’s risk boundary.")
  const original = new Decimal(Math.abs(size))
  const first = original.div(2).toDecimalPlaces(decimals,Decimal.ROUND_DOWN)
  const second = original.minus(first).div(2).toDecimalPlaces(decimals,Decimal.ROUND_DOWN)
  if (!original.eq(original.toDecimalPlaces(decimals)) || first.isZero() || second.isZero()) throw Error("Position is too small for three batches.")
  return {...position,previousStop,version:1,mark,atr,maxLoss,stop,targets,quantities:[first.toNumber(),second.toNumber(),original.minus(first).minus(second).toNumber()],candleEnd,step}
}

export function generatePlan(position: PlanPosition, mark: number, candles: Candle[], step: number, maxLoss: number, now = Date.now(), previousStop?: number) {
  const end = Math.floor(now / (step*1000))*step
  const closed = candles.filter(c => c.time + step <= end).slice(-15)
  if (closed.at(-1)?.time !== end - step || closed.some((c,i) => i > 0 && c.time !== closed[i-1].time + step)) {
    throw Error("Fresh continuous candles are required.")
  }
  return buildPlanFromCandles(position, mark, closed, maxLoss, end, step, previousStop)
}

export function buildPlanFromCandles(position: PlanPosition, mark: number, closed: Candle[], maxLoss: number, end: number, step: number, previousStop?: number) {
  if (closed.length !== 15 || closed.some(c => ![c.high,c.low,c.close].every(positive) ||
      c.high < c.low || c.close > c.high || c.close < c.low)) throw Error("Fresh continuous candles are required.")
  const atr = closed.slice(1).reduce((sum,c,i) => sum+Math.max(c.high-c.low,Math.abs(c.high-closed[i].close),Math.abs(c.low-closed[i].close)),0)/14
  return buildPlan(position,mark,atr,maxLoss,end,step,previousStop)
}

export function validPlan(input: unknown): input is BatchPlan {
  if (!input || typeof input !== "object") return false
  const p = input as BatchPlan
  try {
    const expected = buildPlan(p,p.mark,p.atr,p.maxLoss,p.candleEnd,p.step,p.previousStop)
    return typeof p.symbol === "string" && p.version === 1 && p.stop === expected.stop &&
      Array.isArray(p.targets) && Array.isArray(p.quantities) && p.targets.length === 3 && p.quantities.length === 3 &&
      expected.targets.every((v,i) => v === p.targets[i] && expected.quantities[i] === p.quantities[i])
  } catch { return false }
}
