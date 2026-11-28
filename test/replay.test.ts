import assert from "node:assert/strict"
import { test } from "node:test"
import { compareReplayStyles } from "../lib/replay-styles.ts"
import { replayDefaults } from "../lib/replay.ts"
import { initialDefaults, initialDynamic } from "../lib/trade-defaults.ts"

const monthStart = (index: number) => Date.UTC(2020, index, 1)
const monthly = Array.from({ length: 53 }, (_, i) => ({
  time: monthStart(i) / 1000, endTime: monthStart(i + 1) / 1000, open: 100, high: 101, low: 89, close: i > 50 ? 100 : 100 - (2500 - i * i) / 250, volume: 1,
}))

test("manual entry uses the selected candle open without requiring a directional entry signal", () => {
  const entryTime = monthly[51].time
  const events = replayDefaults(monthly, { ...initialDynamic, slippage: 50 }, "1M", "short", 1, 1000, monthStart(53), { entryTime })
  assert.equal(events[0].time, entryTime)
  assert.equal(events[0].price, 99.5)
  assert.match(events[0].detail, /Manual entry/)
  assert.throws(() => replayDefaults(monthly, initialDynamic, "1M", "short", 1, 1000, monthStart(53), { entryTime: monthly[50].time }), /enough candles/)
})

test("monthly replay and staged planning use the supplied candle close times", () => {
  for (const profile of [initialDynamic, { ...initialDefaults, staged: true }]) {
    const events = replayDefaults(monthly, profile, "1M", "long", 5, 1000, monthStart(52))
    assert.equal(events[0].state, "Armed")
    assert.equal(events.at(-1)?.state, "Replay ended")
    assert.equal(events.at(-1)?.time, monthly[51].time)
  }
  const comparison = compareReplayStyles(monthly, "1M", {
    side: "long", leverage: 5, notional: 1000, slippage: 0, stopRoe: -15,
  }, monthStart(52))
  assert.equal(comparison.cutoffTime, monthStart(52) / 1000)
})

test("strategy replay rejects incomplete warmup and never counts an open candle toward its minimum", () => {
  assert.throws(() => replayDefaults(monthly, initialDynamic, "1M", "long", 5, 1000, monthStart(52) - 1), /52 closed/)
  const missing = monthly.filter((_, i) => i !== 20)
  assert.throws(() => replayDefaults(missing, initialDynamic, "1M", "long", 5, 1000, monthStart(53)), /continuous candles/)
})

test("an older gap is skipped when enough consecutive closed candles follow it", () => {
  const older = { ...monthly[0], time: monthStart(-2) / 1000, endTime: monthStart(-1) / 1000 }
  const events = replayDefaults([older, ...monthly], initialDynamic, "1M", "long", 5, 1000, monthStart(52))
  assert.equal(events[0].time, monthly[51].time)
  assert.equal(events.at(-1)?.state, "Replay ended")
})

test("entry uses a confirmed direction and adverse slippage, while leverage changes the exit trigger", () => {
  const bars = [...monthly.slice(0, 51), ...[102, 103, 104, 105].map((close, i) => ({
    time: monthStart(51+i) / 1000, endTime: monthStart(52+i) / 1000,
    open: i ? 102 + i : 100, high: close, low: 100, close, volume: 1,
  }))]
  assert.throws(() => replayDefaults(bars, initialDynamic, "1M", "short", 1, 1000), /No confirmed entry/)
  const small = replayDefaults(bars, { ...initialDynamic, slippage: 0 }, "1M", "long", 1, 1000)
  const large = replayDefaults(bars, { ...initialDynamic, slippage: 0 }, "1M", "long", 10, 1000)
  const slipped = replayDefaults(bars, { ...initialDynamic, slippage: 50 }, "1M", "long", 10, 1000)
  assert.equal(small[0].time, bars[51].time)
  assert.equal(small.some(event => event.side === "exit"), false)
  assert.equal(large[0].price, 100)
  assert.equal(slipped[0].price?.toFixed(2), "100.50")
  assert.ok(slipped.find(event => event.side === "exit")!.price! < large.find(event => event.side === "exit")!.price!)
})
