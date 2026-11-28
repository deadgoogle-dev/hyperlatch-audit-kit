import { EMA, RSI, MACD, ATR, BollingerBands } from "technicalindicators"

export const intervals = {
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "8h": 28800,
  "12h": 43200,
  "1d": 86400,
  "3d": 259200,
  "1w": 604800,
  "1M": 2592000,
} as const
export const quickIntervals = ["1m", "5m", "15m", "1h", "4h", "1d", "1w"] as const
export type Interval = keyof typeof intervals
export function candleCloseTime(candle: Candle, interval: Interval) {
  return candle.endTime ?? candle.time + intervals[interval]
}
export type Candle = { time: number; endTime?: number; open: number; high: number; low: number; close: number; volume: number }

export function indicators(candles: Candle[]) {
  const values = candles.map(candle => candle.close)
  const last = candles.at(-1)?.close
  const ema = (period: number) => EMA.calculate({ period, values })
  const ema9 = ema(9)
  const ema21 = ema(21)
  const ema50 = ema(50)
  const fast = ema9.at(-1)
  const slow = ema21.at(-1)
  const trend = fast === undefined || slow === undefined ? "Unavailable" : fast > slow * 1.001 ? "Bullish" : fast < slow * 0.999 ? "Bearish" : "Neutral"
  const rsi = RSI.calculate({ period: 14, values }).at(-1)
  const macd = MACD.calculate({ values, fastPeriod: 12, slowPeriod: 26, signalPeriod: 9, SimpleMAOscillator: false, SimpleMASignal: false })
  const histogram = macd.at(-1)?.histogram
  const atr = ATR.calculate({ period: 14, high: candles.map(c => c.high), low: candles.map(c => c.low), close: values }).at(-1)
  const bands = BollingerBands.calculate({ period: 20, stdDev: 2, values }).at(-1)
  const volume = candles.reduce((total, c) => total + c.volume, 0)
  const vwap = volume ? candles.reduce((total, c) => total + ((c.high + c.low + c.close) / 3) * c.volume, 0) / volume : undefined
  return { trend, rsi, ema9, ema21, ema50, histogram, atr, atrPercent: atr && last ? atr / last * 100 : undefined, bands, vwap }
}


export function confirmedMomentumWeakening(candles: Candle[], side: number, confirmations: number) {
  const histograms = Array.from({ length: confirmations + 1 }, (_, i) =>
    indicators(candles.slice(0, candles.length - confirmations + i)).histogram)
  return histograms.every((value, i) => i === 0 || (
    value !== undefined && histograms[i - 1] !== undefined && side * (value - histograms[i - 1]!) < 0
  ))
}

export function trendConfirmsWeakening(trend: ReturnType<typeof indicators>["trend"], side: number) {
  return trend === "Neutral" || trend === (side > 0 ? "Bearish" : "Bullish")
}
