import assert from "node:assert/strict"
import { test } from "node:test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { approvalTypedData, builderFeeTypedData, recoverApproval, recoverBuilderFeeApproval } from "../lib/approval-signing.ts"
import { signBuilderApproval } from "../lib/execution-network.ts"
import { quote, samePosition, stopPrices, tightensStop } from "../lib/reduce-only.ts"

test("wallet signatures bind the signer to the original approval challenge", async () => {
  const owner = privateKeyToAccount(generatePrivateKey())
  const recipient = privateKeyToAccount(generatePrivateKey()).address
  const common = { hyperliquidChain: "Testnet", signatureChainId: "0x66eee", nonce: Date.now() } as const
  const agent = { ...common, type: "approveAgent", agentAddress: recipient, agentName: "Audit fixture" } as const
  const agentSignature = await owner.signTypedData(approvalTypedData(agent))
  assert.equal(await recoverApproval(agent, agentSignature), owner.address)
  assert.notEqual(await recoverApproval({ ...agent, nonce: agent.nonce + 1 }, agentSignature), owner.address)

  const builder = { ...common, type: "approveBuilderFee", maxFeeRate: "0.035%", builder: recipient } as const
  const typedData = builderFeeTypedData(builder)
  const builderSignature = await owner.signTypedData(typedData)
  assert.equal(await recoverBuilderFeeApproval(builder, builderSignature), owner.address)
  assert.notEqual(await recoverBuilderFeeApproval({ ...builder, maxFeeRate: "0.1%" }, builderSignature), owner.address)
  const wallet = { request: async () => assert.fail("An inconsistent approval must never reach the wallet") }
  await assert.rejects(signBuilderApproval(wallet, "testnet", owner.address, { chainId: 421614, typedData }, {
    address: recipient,
    maxFeeRate: "0.1%",
  }), /does not match/)
})

const position = { size: "2.345", entry: "100", mark: "100", leverage: 5, marginMode: "cross", decimals: 3 }

test("reduce-only sizing rounds down and obeys order-book depth and slippage", () => {
  const book = { time: Date.now(), levels: [[{ px: "99.9", sz: "2.345" }], [{ px: "100.1", sz: "2.345" }]] }
  const sell = quote(position, book, 50, 10)
  assert.deepEqual([sell?.size, sell?.price, sell?.buy], ["1.172", "99.9", false])
  const buy = quote({ ...position, size: "-2.345" }, book, 100, 10)
  assert.deepEqual([buy?.size, buy?.price, buy?.buy], ["2.345", "100.1", true])
  assert.equal(quote(position, book, 100, 9), null)
  assert.equal(quote(position, { ...book, time: book.time - 11_000 }, 100, 10), null)
  assert.equal(quote(position, { ...book, levels: [[{ px: "100", sz: "2" }]] }, 100, 10), null)
  assert.equal(samePosition(position, { ...position, size: "2.344" }), false)
})

test("long protective stops reject wrong-side prices and looser replacements", () => {
  assert.equal(stopPrices({ trigger: "101", limit: "100" }, position), null)
  const next = stopPrices({ trigger: "98", limit: "97" }, position)
  assert.ok(next)
  assert.equal(tightensStop(next, { trigger: "97", limit: "96" }), true)
  assert.equal(tightensStop(next, { trigger: "97", limit: "97.5" }), false)
})
