export const executionNetworks = {
  mainnet: { label: "Mainnet", chainId: 42161, walletChain: "Arbitrum One", appUrl: "https://app.hyperliquid.xyz" },
  testnet: { label: "Testnet", chainId: 421614, walletChain: "Arbitrum Sepolia", appUrl: "https://app.hyperliquid-testnet.xyz" },
} as const
export type NetworkMode = keyof typeof executionNetworks

export function parseExecutionHealth(value: unknown) {
  const data = value as { mode?: NetworkMode; network?: string; chainId?: number; readOnly?: boolean; cancellationEnabled?: boolean; builder?: { maxFeeBps?: unknown } } | null
  if (!data || (data.mode !== "mainnet" && data.mode !== "testnet")) return null
  const expected = executionNetworks[data.mode]
  if (data.chainId !== expected.chainId || data.network !== "Hyperliquid " + expected.label || typeof data.readOnly !== "boolean") return null
  const builderFeeBps = data.builder?.maxFeeBps
  return {
    mode: data.mode,
    readOnly: data.readOnly,
    ...(data.cancellationEnabled === true ? { cancellationEnabled: true } : {}),
    ...(typeof builderFeeBps === "number" && builderFeeBps >= 1 && builderFeeBps <= 10 ? { builderFeeBps } : {}),
  }
}

export function matchesApproval(mode: NetworkMode, challenge: { chainId?: number; typedData?: { primaryType?: string; domain?: { chainId?: number }; message?: { hyperliquidChain?: string; builder?: string; maxFeeRate?: string } } }) {
  const network = executionNetworks[mode]
  return challenge.typedData?.primaryType === "HyperliquidTransaction:ApproveAgent" && challenge.chainId === network.chainId && challenge.typedData?.domain?.chainId === network.chainId &&
    challenge.typedData?.message?.hyperliquidChain === network.label
}

export async function signAgentApproval(
  wallet: { request(args: { method: string; params?: unknown[] }): Promise<unknown> },
  mode: NetworkMode, owner: string, challenge: Parameters<typeof matchesApproval>[1],
) {
  if (!matchesApproval(mode, challenge)) throw new Error("Approval network or signature type does not match the workspace.")
  return signExecutionApproval(wallet, mode, owner, challenge)
}

export async function signBuilderApproval(
  wallet: Parameters<typeof signAgentApproval>[0], mode: NetworkMode, owner: string,
  challenge: Parameters<typeof matchesApproval>[1], builder: { address: string; maxFeeRate: string },
) {
  const network = executionNetworks[mode]
  const { typedData } = challenge
  if (typedData?.primaryType !== "HyperliquidTransaction:ApproveBuilderFee" || challenge.chainId !== network.chainId ||
      typedData.domain?.chainId !== network.chainId || typedData.message?.hyperliquidChain !== network.label ||
      typedData.message.builder?.toLowerCase() !== builder.address.toLowerCase() || typedData.message.maxFeeRate !== builder.maxFeeRate) {
    throw new Error("Builder Fee approval does not match the displayed network, recipient, or rate.")
  }
  return signExecutionApproval(wallet, mode, owner, challenge)
}

async function signExecutionApproval(
  wallet: Parameters<typeof signAgentApproval>[0], mode: NetworkMode, owner: string, challenge: Parameters<typeof matchesApproval>[1],
) {
  const { chainId, walletChain } = executionNetworks[mode]
  if (Number(await wallet.request({ method: "eth_chainId" })) !== chainId) {
    await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x" + chainId.toString(16) }] })
  }
  if (Number(await wallet.request({ method: "eth_chainId" })) !== chainId) throw new Error("Switch to " + walletChain + " before signing.")
  const accounts = await wallet.request({ method: "eth_accounts" })
  if (!Array.isArray(accounts) || typeof accounts[0] !== "string" || accounts[0].toLowerCase() !== owner.toLowerCase()) {
    throw new Error("The wallet account changed. Sign in again.")
  }
  return wallet.request({ method: "eth_signTypedData_v4", params: [owner, JSON.stringify(challenge.typedData)] })
}
