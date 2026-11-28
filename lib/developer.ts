export const metrics = ["roe", "pnl", "priceMovePct", "minutesInWindow"] as const
export type Rule =
  | { all: Rule[] }
  | { any: Rule[] }
  | { metric: typeof metrics[number]; op: ">=" | "<="; value: number }

export type DeveloperProgram = {
  version: 1
  name: string
  description: string
  window: { metric: "roe" | "pnl"; lower: number; upper: number; closePercent: number; maxMinutes: number }
  risk: { maxRoeLoss: number; maxSlippageBps: number }
  when: Rule
}

export type ExecutionFill = { tid?: number; builderFee?: string; time: number; size: string; price: string; fee: string; feeToken: string; hash: string }
export type ExecutionEvidence = {
  source: "mainnet" | "testnet" | "fixture"
  orderId: number; clientOrderId: string; symbol: string; side: "buy" | "sell"
  requested: string; filled: string; averagePrice: string; mark: string; limit: string
  fillRatio: number; slippageBps: number; submittedAt: number; filledAt: number; fillCount: number; fills: ExecutionFill[]
}
export type DeveloperRun = {
  id: string; program: DeveloperProgram; symbol: string; state: string; reason: string
  receipt?: ExecutionEvidence; published: boolean; updatedAt: number
}
export type PublishedStrategy = {
  id: string; program: DeveloperProgram; author: string; publishedAt: number; receipt: ExecutionEvidence
  events: { state: string; detail: string; time: number }[]
}

export const sampleProgram: DeveloperProgram = {
  version: 1,
  name: "Profit window with two checks",
  description: "Reduce when both the position return and unrealized profit pass their thresholds.",
  window: { metric: "roe", lower: 3, upper: 18, closePercent: 50, maxMinutes: 5 },
  risk: { maxRoeLoss: 15, maxSlippageBps: 25 },
  when: { all: [{ metric: "roe", op: ">=", value: 8 }, { metric: "pnl", op: ">=", value: 5 }] },
}

const asObject = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null

export function parseProgram(value: unknown): DeveloperProgram {
  const root = asObject(value)
  const window = asObject(root?.window)
  const risk = asObject(root?.risk)
  if (root?.version !== 1) throw new Error("Set version to 1.")
  if (Object.keys(root).some(key => !["version", "name", "description", "window", "risk", "when"].includes(key)) ||
    !window || !risk || Object.keys(window).some(key => !["metric", "lower", "upper", "closePercent", "maxMinutes"].includes(key)) ||
    Object.keys(risk).some(key => !["maxRoeLoss", "maxSlippageBps"].includes(key))) {
    throw new Error("Use only the version 1 strategy fields shown in Docs.")
  }
  if (typeof root.name !== "string" || !root.name.trim() || root.name.length > 72) throw new Error("Use a strategy name with 1–72 characters.")
  if (typeof root.description !== "string" || !root.description.trim() || root.description.length > 420) throw new Error("Enter a description up to 420 characters.")
  const number = (value: unknown, min: number, max: number, label: string) => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) throw new Error(label + " must be between " + min + " and " + max + ".")
    return value
  }
  if (window?.metric !== "roe" && window?.metric !== "pnl") throw new Error("Choose roe or pnl for the exit window.")
  const lower = number(window.lower, -1e9, 1e9, "Window lower")
  const upper = number(window.upper, -1e9, 1e9, "Window upper")
  if (lower >= upper) throw new Error("The upper bound must be greater than the lower bound.")
  let nodes = 0
  function rule(value: unknown, depth = 1): Rule {
    const node = asObject(value)
    if (!node || ++nodes > 32 || depth > 5) throw new Error("Rules allow up to 32 nodes and 5 levels.")
    if ("all" in node || "any" in node) {
      const key = "all" in node ? "all" : "any"
      const items = node[key]
      if (Object.keys(node).length !== 1 || !Array.isArray(items) || items.length < 1 || items.length > 8) throw new Error("Each all/any group requires 1–8 child rules.")
      const rules = items.map(item => rule(item, depth + 1))
      return key === "all" ? { all: rules } : { any: rules }
    }
    if (Object.keys(node).length !== 3 || !metrics.includes(node.metric as typeof metrics[number]) || (node.op !== ">=" && node.op !== "<=")) {
      throw new Error("A comparison must include a supported metric, >= or <=, and a number.")
    }
    return { metric: node.metric as typeof metrics[number], op: node.op, value: number(node.value, -1e9, 1e9, "Comparison value") }
  }
  return {
    version: 1, name: root.name.trim(), description: root.description.trim(),
    window: { metric: window.metric, lower, upper, closePercent: number(window.closePercent, 0.01, 100, "Close percent"), maxMinutes: number(window.maxMinutes, 1, 1440, "Max minutes") },
    risk: { maxRoeLoss: number(risk?.maxRoeLoss, 0.01, 100, "Max ROE loss"), maxSlippageBps: number(risk?.maxSlippageBps, 0, 100, "Max slippage") },
    when: rule(root.when),
  }
}

export function matchesRule(rule: Rule, values: Record<typeof metrics[number], number>): boolean {
  if ("all" in rule) return rule.all.every(item => matchesRule(item, values))
  if ("any" in rule) return rule.any.some(item => matchesRule(item, values))
  const value = values[rule.metric]
  return Number.isFinite(value) && (rule.op === ">=" ? value >= rule.value : value <= rule.value)
}

