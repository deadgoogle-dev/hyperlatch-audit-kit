import assert from "node:assert/strict"
import { test } from "node:test"
import { compareReplayStyles } from "../lib/replay-styles.ts"
import type { Candle } from "../lib/market.ts"

const inputs = { side: "long", leverage: 1, notional: 1000, slippage: 0, stopRoe: -15 } as const
function bars(prices: [number, number][], side = "long"): Candle[] {
  const warmup: [number, number][] = Array.from({ length: 51 }, (_, i) => {
    const price = 100 + (side === "long" ? -1 : 1) * (2500 - i * i) / 250
    return [price, price]
  })
  return [...warmup, ...prices].map(([open, close], index) => ({
    time: index * 60, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 1,
  }))
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`)
}
test("both styles enter together, fill at next open and settle the remainder at the common cutoff", () => {
  const result = compareReplayStyles(bars([[100,112],[113,106]]), "1m", inputs)
  const [early, trend] = result.results
  assert.equal(result.entryPrice, 100)
  assert.equal(result.cutoffPrice, 106)
  assert.deepEqual([early.exits, trend.exits], [1, 0])
  near(early.cutoffShare, .7)
  near(trend.cutoffShare, 1)
  const entryFee = .45
  const peak = 120 - entryFee - 1120 * .00045
  near(early.finalNet, 39 + 42 - entryFee - (339 + 742) * .00045)
  near(trend.finalNet, 60 - entryFee - 1060 * .00045)
  near(early.maxGiveback, peak - early.finalNet)
  near(trend.maxGiveback, peak - trend.finalNet)
})
test("short cutoff applies adverse slippage and charges both sides, with no synthetic exit counted", () => {
  const r = compareReplayStyles(bars([[100,80]], "short"), "1m", { ...inputs, side:"short", slippage:10 })
  for (const row of r.results) {
    near(row.finalNet, (99.9 - 80.08) * (1000 / 99.9) - .45 - 80.08 * (1000 / 99.9) * .00045)
    near(row.maxGiveback, 0)
    assert.equal(row.exits, 0)
  }
})
test("a shared stop flattens once and does not settle the position again", () => {
  const r = compareReplayStyles(bars([[100,83],[80,97],[97,105]]), "1m", inputs)
  for (const row of r.results) {
    assert.equal(row.exits, 1)
    assert.equal(row.cutoffShare, 0)
    near(row.finalNet, -200 - .45 - .36)
    near(row.maxGiveback, 0)
  }
})
test("only closed bars count and a gap or invalid price cannot produce results", () => {
  const data = bars([[100,105],[105,150]])
  assert.equal(compareReplayStyles(data, "1m", inputs, 52 * 60_000).cutoffPrice,105)
  assert.throws(() => compareReplayStyles(data, "1m", inputs, 51 * 60_000), /52 closed/)
  assert.throws(() => compareReplayStyles(data.filter((_,i) => i !== 20), "1m", inputs), /continuous/)
  data[51].close = NaN
  assert.throws(() => compareReplayStyles(data, "1m", inputs), /valid candles/)
})
