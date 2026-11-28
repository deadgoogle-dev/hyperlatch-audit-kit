import { ApproveAgentTypes, ApproveBuilderFeeTypes } from "@nktkas/hyperliquid/api/exchange"
import { recoverTypedDataAddress, type Address, type Hex } from "viem"

import { executionNetworks } from "./execution-network.ts"

const signatureChain = executionNetworks.testnet.chainId

export type Approval = {
  type: "approveAgent"
  signatureChainId: Hex
  hyperliquidChain: "Testnet" | "Mainnet"
  agentAddress: Address
  agentName: string
  nonce: number
}

export type BuilderFeeApproval = {
  type: "approveBuilderFee"
  hyperliquidChain: "Testnet" | "Mainnet"
  signatureChainId: Hex
  maxFeeRate: `${string}%`
  builder: Address
  nonce: number
}

export function approvalTypedData(action: Approval, chainId: number = signatureChain) {
  return {
    domain: {
      name: "HyperliquidSignTransaction",
      version: "1",
      chainId: Number(action.signatureChainId) || chainId,
      verifyingContract: "0x0000000000000000000000000000000000000000",
    } as const,
    primaryType: "HyperliquidTransaction:ApproveAgent" as const,
    types: ApproveAgentTypes,
    message: {
      hyperliquidChain: action.hyperliquidChain,
      agentAddress: action.agentAddress,
      agentName: action.agentName,
      nonce: action.nonce,
    },
  }
}

export function recoverApproval(action: Approval, signature: Hex) {
  // The data is built from the stored challenge, never from client-controlled action fields.
  return recoverTypedDataAddress({ ...approvalTypedData(action), signature })
}

export function builderFeeTypedData(action: BuilderFeeApproval) {
  return {
    domain: {
      name: "HyperliquidSignTransaction",
      version: "1",
      chainId: Number(action.signatureChainId) || signatureChain,
      verifyingContract: "0x0000000000000000000000000000000000000000",
    } as const,
    primaryType: "HyperliquidTransaction:ApproveBuilderFee" as const,
    types: ApproveBuilderFeeTypes,
    message: {
      hyperliquidChain: action.hyperliquidChain,
      maxFeeRate: action.maxFeeRate,
      builder: action.builder,
      nonce: action.nonce,
    },
  }
}

export function recoverBuilderFeeApproval(action: BuilderFeeApproval, signature: Hex) {
  return recoverTypedDataAddress({ ...builderFeeTypedData(action), signature })
}
