import Decimal from "decimal.js"
import { formatPrice } from "@nktkas/hyperliquid/utils"

type Position = { size: string; entry: string; leverage: number; marginMode: string }
type OpenPosition = Position & { mark: string; decimals: number }
type Book = { time: number; levels: readonly (readonly { px: string; sz: string }[])[] }
type StopPrices = { trigger: string; limit: string }

export const freshSnapshot = (time: number) => Number.isFinite(time) && Math.abs(Date.now() - time) <= 10_000

export function samePosition(previous: Position, current: Position) {
  return new Decimal(current.size).eq(previous.size) && new Decimal(current.entry).eq(previous.entry)
    && current.leverage === previous.leverage && current.marginMode === previous.marginMode
}

export function quote(position: OpenPosition, book: Book | null, percent: number, bps: number) {
  if (!book || !freshSnapshot(book.time)) return null
  const long = new Decimal(position.size).gt(0)
  const mark = new Decimal(position.mark)
  if (!mark.isFinite() || mark.lte(0)) return null
  const target = new Decimal(position.size).abs().mul(percent).div(100).toDecimalPlaces(position.decimals, Decimal.ROUND_DOWN)
  const bound = mark.mul(new Decimal(1).add(new Decimal(bps).div(10_000).mul(long ? -1 : 1)))
  let cost = new Decimal(0)
  let remaining = target
  let limit = ""
  for (const level of book.levels[long ? 0 : 1] ?? []) {
    if (remaining.isZero()) break
    const price = new Decimal(level.px)
    if (!price.isFinite() || price.lte(0) || (long ? price.lt(bound) : price.gt(bound))) break
    const size = Decimal.min(remaining, new Decimal(level.sz).toDecimalPlaces(position.decimals, Decimal.ROUND_DOWN))
    if (!size.isFinite() || size.lte(0)) continue
    cost = cost.add(price.mul(size))
    remaining = remaining.sub(size)
    limit = price.toFixed()
  }
  if (!limit || !remaining.isZero()) return null
  const entry = new Decimal(position.entry).mul(target)
  return { size: target.toFixed(), price: limit, buy: !long, net: cost.sub(entry).mul(long ? 1 : -1).sub(cost.mul("0.00045")) }
}

export function stopPrices(stop: StopPrices, position: OpenPosition) {
  let trigger: string
  let limit: string
  try {
    trigger = formatPrice(stop.trigger, position.decimals)
    limit = formatPrice(stop.limit, position.decimals)
    if (!new Decimal(trigger).eq(stop.trigger) || !new Decimal(limit).eq(stop.limit)) return null
  } catch {
    return null
  }
  const buy = new Decimal(position.size).lt(0)
  const mark = new Decimal(position.mark)
  if (!mark.isFinite() || mark.lte(0)) return null
  if (buy ? !mark.lt(trigger) || new Decimal(limit).lt(trigger) : !mark.gt(trigger) || new Decimal(limit).gt(trigger)) return null
  return { trigger, limit, buy }
}

export function tightensStop(updated: { trigger: string; limit: string; buy: boolean }, previous?: StopPrices) {
  if (!previous) return true
  const comparison = (next: string, old: string) => new Decimal(next).cmp(old) * (updated.buy ? -1 : 1)
  return comparison(updated.trigger, previous.trigger) >= 0 && comparison(updated.limit, previous.limit) >= 0
}
